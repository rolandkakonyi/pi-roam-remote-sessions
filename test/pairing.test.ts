import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, TEST_MODEL_PROVIDER, testModelProvider, type TestServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Pairing } from "../contract.ts";
import { Delegation } from "../delegation-contract.ts";
import { httpsOrigin } from "../transport.ts";
import { isolatedPi } from "./pi.ts";

it("requires a bare HTTPS origin", () => {
	assert.equal(httpsOrigin("https://example.test:9443/"), "https://example.test:9443");
	for (const url of ["http://example.test", "https://user@example.test", "https://example.test/path",
		"https://example.test/?q", "https://example.test#fragment", "not a URL"]) {
		assert.throws(() => httpsOrigin(url));
	}
});

// Like a real HTTPS installation, the proxy forwards to Pi's loopback listener with an admitted Host.
async function destination(t: TestContext) {
	const folder = await mkdtemp(join(tmpdir(), "peer-test-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	await writeFile(join(folder, "plugin.json"), JSON.stringify({ name: "test.origin", title: "Test origin", description: "Admit the test proxy.", version: "1.0.0" }));
	await writeFile(join(folder, "server.ts"), `
		import { defineFacet } from "@earendil-works/pi-roam/v1";
		import { Http } from "@earendil-works/pi-roam/v1/server";
		export default defineFacet((_, self) => self.contribute(Http, { hosts: ["peer.example.test"] }));
	`);
	const pi = await isolatedPi(t, [folder, TEST_MODEL_PROVIDER]);
	const key = join(folder, "key.pem");
	const cert = join(folder, "cert.pem");
	execFileSync("openssl", [
		"req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
		"-subj", "/CN=peer.example.test", "-addext", "subjectAltName=IP:127.0.0.1",
		"-keyout", key, "-out", cert,
	], { stdio: "ignore" });
	const pem = await readFile(cert, "utf8");
	const previous = getCACertificates();
	setDefaultCACertificates([...previous, pem]);
	t.after(() => setDefaultCACertificates(previous));
	let online = true;
	const proxy = createServer({ cert: pem, key: await readFile(key) }, (input, output) => {
		if (!online) {
			output.writeHead(503).end();
			return;
		}
		input.pipe(request({
			hostname: "127.0.0.1", port: pi.port, path: input.url, method: input.method,
			headers: { host: "peer.example.test", "content-type": "application/json" },
		}, (reply) => {
			output.writeHead(reply.statusCode!);
			reply.pipe(output);
		}));
	});
	proxy.listen(0, "127.0.0.1");
	await once(proxy, "listening");
	t.after(() => { proxy.close(); proxy.closeAllConnections(); });
	const address = proxy.address();
	assert.ok(address && typeof address !== "string");
	return { pi, origin: `https://127.0.0.1:${address.port}`, offline(value: boolean) { online = !value; } };
}

async function asOwner(pi: TestServer) {
	const principal = await owner(pi, context);
	return pi.client(principal, context);
}

it("pairs real Pis one way, keeps metadata through a restart, reconnects and honors revocation", async (t) => {
	const remote = await destination(t);
	const local = await isolatedPi(t);
	const client = await asOwner(local);
	const target = await asOwner(remote.pi);
	const granting = await target.get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	const pairing = await client.get(Pairing, {}, context);
	const details = { origin: remote.origin, code, name: "Other", label: "Desk" };
	await pairing.connect(details, context);
	await assert.rejects(pairing.connect(details, context));
	const { incoming, outgoing } = await granting.peers({}, context);
	assert.equal(outgoing.length, 0);
	assert.equal(incoming.length, 1);
	assert.equal(incoming[0]!.name, "Desk");
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const index = await pairing.call({ id, command: { op: "index" } }, context);
	assert.equal(index.kind, "index");
	const workspace = index.groups[0]!.id;
	const provider = await testModelProvider(remote.pi, {
		workspace: (await thingsStore(remote.pi.host, context)).pi,
		by: await owner(remote.pi, context), script: ["Remote response"],
	}, context);
	const made = await pairing.call({
		id, command: { op: "create", workspace, name: "Remote only", model: { provider, model: "faux-1" } },
	}, context);
	assert.equal(made.kind, "created");
	const refreshed = await pairing.call({ id, command: { op: "index" } }, context);
	assert.equal(refreshed.kind, "index");
	assert.equal(refreshed.groups[0]!.sessions[0]!.name, "Remote only");
	const { pi } = await thingsStore(local.host, context);
	const by = await owner(local, context);
	const session = await local.host.root(async (root) => {
		const { workspace } = await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
			workspace: pi, name: "Caller", by: { kind: "person", person: by.person }, input: { model: null },
		}, root);
		return workspace as SessionId;
	}, context);
	const worker = await local.client({ kind: "worker", session }, context);
	const broker = await worker.get(Delegation, {}, context);
	const available = () => broker.available({ peer: id }, context);
	assert.deepEqual(await broker.peers({}, context), []);
	assert.equal(await available(), false);
	await pairing.delegate({ id, workspace: "", enabled: true }, context);
	assert.equal(await available(), true);
	assert.equal((await broker.peers({}, context))[0]!.id, id);
	assert.deepEqual(await broker.list({ peer: id }, context), refreshed.groups);
	assert.equal((await pairing.mentions({ session }, context))[0]!.id, id);
	const peerSession = { peer: id, session: made.session };
	await broker.send({ ...peerSession, text: "Check by agent", call: "first" }, context);
	const deadline = Date.now() + 10_000;
	for (;;) {
		const { entries } = await broker.read(peerSession, context);
		if (entries.some((line) => line.text === "Remote response")) {
			assert.ok(entries.some((line) => line.text === "Remote agent: Caller: Check by agent"));
			break;
		}
		if (Date.now() >= deadline) assert.fail("Delegated result not received");
		await delay(50);
	}
	const view = await pairing.call({ id, command: { op: "view", session: made.session } }, context);
	assert.equal(view.kind, "view");
	assert.ok(view.entries.some((line) => line.text === "Remote response"));
	await person(local, { name: "Reader", role: "viewer", in: [session] }, context);
	assert.equal(await available(), false);
	assert.deepEqual(await pairing.mentions({ session }, context), []);
	await assert.rejects(broker.send({ peer: id, session: made.session, text: "Denied", call: "example" }, context),
		{ code: "forbidden" });
	broker.release();
	pairing.release();
	remote.offline(true);
	const restarted = await local.restart(context);
	t.after(() => restarted.close(context));
	const resumed = await (await asOwner(restarted)).get(Pairing, {}, context);
	const list = () => resumed.call({ id, command: { op: "index" } }, context);
	assert.equal((await list()).kind, "offline");
	const cached = (await resumed.peers({}, context)).outgoing[0]!;
	assert.deepEqual(Object.keys(cached).sort(), ["delegation", "groups", "id", "name", "origin"]);
	assert.deepEqual(cached.groups, refreshed.groups);
	remote.offline(false);
	assert.equal((await list()).kind, "index");
	await granting.remove({ id: incoming[0]!.id }, context);
	assert.equal((await list()).kind, "revoked");
	assert.deepEqual((await resumed.peers({}, context)).outgoing, []);
	resumed.release();
	granting.release();
});
