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
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, Question, Request, type SessionId, SIGN_IN_STORAGE, Workspace } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP, Browser, callsAnswer, DESKTOP, owner, person, TEST_MODEL_PROVIDER, testModelProvider, type TestServer, thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { Pairing } from "../contract.ts";
import { Delegation } from "../delegation-contract.ts";
import type { Command } from "../protocol.ts";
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
		import { defineFacet, editor, plugin, Question } from "@earendil-works/pi-roam/v1";
		import { Http, serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
		const special = plugin("test.origin").request("special", {
			version: 1, input: Question.input, answer: Question.answer, answeredBy: { atLeast: editor },
			describe: ({ question }) => question,
		});
		export default defineFacet((_, self) => {
			self.contribute(Http, { hosts: ["peer.example.test"] });
			serveRequestTypes(self, [special]);
		});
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
	const offered = await pairing.call({ id, command: { op: "models", workspace } }, context);
	assert.equal(offered.kind, "models");
	const model = { provider, model: offered.models[0]!.models[0]!.model, thinking: "medium" } as const;
	const made = await pairing.call({
		id, command: { op: "create", workspace, name: "Remote only", model },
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
	assert.deepEqual(view.model, model);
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

async function ask(pi: TestServer, question: string, choices?: string[]) {
	const client = await asOwner(pi);
	const place = await client.get(Workspace, { workspace: PI_WORKSPACE }, context);
	const { request } = await place.raise!({
		type: Question.name, input: { question, ...(choices && { choices }) }, why: "Review",
	}, context);
	place.release();
	return request;
}

it("shares only the granting owner's actionable Inbox and settles each question once", async (t) => {
	const remote = await destination(t);
	const local = await isolatedPi(t);
	const target = await asOwner(remote.pi);
	const granting = await target.get(Pairing, {}, context);
	const pairing = await (await asOwner(local)).get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	await pairing.connect({ origin: remote.origin, code, name: "Studio", label: "Desk" }, context);
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const grant = (await granting.peers({}, context)).incoming[0]!;
	const call = (command: Command) => pairing.call({ id, command }, context);
	const share = (enabled: boolean) => granting.shareInbox({ id: grant.id, enabled }, context);
	const request = await ask(remote.pi, "Which?", ["First", "Second"]);
	const other = await ask(remote.pi, "Comment?");
	const reply = { op: "answer", request, answer: { text: "Second" } } as const;
	assert.equal(grant.inbox, false);
	assert.ok(!("waiting" in await call({ op: "index" })));
	assert.equal((await call({ op: "inbox" })).kind, "error");
	assert.equal((await call(reply)).kind, "error");
	await share(true);
	const index = await call({ op: "index" });
	assert.equal(index.kind, "index");
	assert.equal(index.waiting, 2);
	const page = await call({ op: "inbox" });
	assert.equal(page.kind, "inbox");
	assert.deepEqual(page.rows.map((row) => row.request), [other, request]);
	assert.deepEqual(page.rows[1]?.question?.choices, ["First", "Second"]);
	assert.ok(!JSON.stringify(await pairing.peers({}, context)).includes("Which?"));
	assert.equal((await call({ ...reply, answer: { text: "Third" } })).kind, "error");
	assert.equal((await call(reply)).kind, "ok");
	assert.equal((await call({ op: "decline", request })).kind, "error");
	const view = await (await target.get(Request, { request }, context)).read!({}, context);
	assert.deepEqual(view.yourAnswer, { text: "Second" });
	assert.equal(view.outcome?.kind, "resolved");
	await share(false);
	assert.equal((await call({ op: "decline", request: other })).kind, "error");
	assert.equal((await call({ op: "inbox" })).kind, "error");
	await share(true);
	assert.equal((await call({ op: "decline", request: other })).kind, "ok");
	const current = await call({ op: "index" });
	assert.equal(current.kind, "index");
	assert.equal(current.waiting, 0);
	const place = await target.get(Workspace, { workspace: PI_WORKSPACE }, context);
	const special = await place.raise!({
		type: "test.origin.special", input: { question: "Private prefill" }, why: "Private reason",
	}, context);
	const forms = await call({ op: "inbox" });
	assert.equal(forms.kind, "inbox");
	assert.equal(forms.rows[0]?.type, "test.origin.special");
	assert.ok(!JSON.stringify(forms).includes("Private"));
	assert.equal((await call({ ...reply, request: special.request })).kind, "error");
	assert.equal((await call({ op: "decline", request: special.request })).kind, "error");
	remote.offline(true);
	assert.equal((await call({ op: "inbox" })).kind, "offline");
	remote.offline(false);
	await granting.remove({ id: grant.id }, context);
	assert.equal((await call({ op: "inbox" })).kind, "revoked");
});

it("navigates between local and remote sessions in Coding history", { skip: BROWSER_SKIP, timeout: 45_000 }, async (t) => {
	const remote = await destination(t);
	const local = await isolatedPi(t, [TEST_MODEL_PROVIDER]);
	const principal = await owner(local, context);
	const { pi } = await thingsStore(local.host, context);
	const tools = callsAnswer([
		{ tool: "bash", args: { command: "echo hidden-command-output" } },
		{ tool: "bash", args: { command: "echo hidden-second-output" } },
	]);
	const provider = await testModelProvider(local, { workspace: pi, by: principal, script: [tools, "OK"] }, context);
	const localSession = await local.host.root(async (root) => {
		const { workspace } = await makeWorkspace(await root.get(Things, {}), SessionWorkspace, {
			workspace: pi, name: "Local review", by: { kind: "person", person: principal.person },
			input: { model: { provider, model: "faux-thinking" as ModelId, thinking: "medium" } },
		}, root);
		return workspace;
	}, context);
	const granting = await (await asOwner(remote.pi)).get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	const pairing = await (await asOwner(local)).get(Pairing, {}, context);
	await pairing.connect({ origin: remote.origin, code, name: "Studio", label: "Desk" }, context);
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const grant = (await granting.peers({}, context)).incoming[0]!;
	await granting.shareInbox({ id: grant.id, enabled: true }, context);
	const question = await ask(remote.pi, "What color?");
	const { pi: workspace } = await thingsStore(remote.pi.host, context);
	await testModelProvider(remote.pi, { workspace, by: await owner(remote.pi, context), script: [tools, "Acknowledged"] }, context);
	const offer = await pairing.call({ id, command: { op: "models", workspace } }, context);
	assert.equal(offer.kind, "models");
	const row = offer.models[0]!;
	const model = { provider: row.provider, model: row.models[1]!.model, thinking: "medium" } as const;
	for (const name of ["Alpha", "Beta"]) {
		const result = await pairing.call({ id, command: { op: "create", workspace, name, model } }, context);
		assert.equal(result.kind, "created");
	}
	const { token } = await local.host.root(async (root) => (await root.get(SignIns, {})).issue({
		person: principal.person, name: principal.name, provider: "test", subject: principal.person,
		label: "test", kind: "browser",
	}, root), context);
	const browser = await Browser.start();
	t.after(() => browser.close());
	await browser.size(DESKTOP);
	const origin = `http://127.0.0.1:${local.port}`;
	await browser.open(origin + "/_pi-roam/signed-in");
	await browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
	await browser.open(`${origin}/w/${pi}/${localSession}?app=pi.coding.app`);
	const localField = "[data-coding-session] [data-message]";
	const panel = 'section[aria-label="Remote session"]';
	const remoteRow = (name: string) => `aside button[title^="${name} · "]`;
	const visible = (selector: string) => browser.wait(`document.querySelector(${JSON.stringify(selector)})`);
	await visible(localField);
	const localBox = await browser.box(localField);
	await browser.type(localField, "Say OK");
	await browser.enter();
	const nativeActivity = "[data-coding-session] [data-transcript-activity]";
	await browser.wait(`document.querySelector('${nativeActivity}')?.innerText.includes("Ran 2 commands")`);
	const activityBox = await browser.box(nativeActivity);
	const initial = await browser.evaluate("location.href");
	await browser.click(remoteRow("Alpha"));
	await visible(panel + " [data-providers-model-trigger]");
	const remoteField = panel + ' [contenteditable="true"]';
	const remoteBox = await browser.box(remoteField);
	assert.equal(remoteBox.width, localBox.width);
	assert.equal(remoteBox.height, localBox.height);
	const first = await browser.evaluate("location.href");
	assert.notEqual(first, initial);
	await browser.click(remoteRow("Beta"));
	await visible(remoteRow("Beta") + '[aria-current="page"]');
	assert.notEqual(await browser.evaluate("location.href"), first);
	await browser.click(`aside [data-coding-row="${localSession}"]`);
	await visible(localField);
	await browser.wait(`!document.querySelector('${panel}')`);
	await browser.back();
	await visible(remoteRow("Beta") + '[aria-current="page"]');
	await browser.back();
	await visible(remoteRow("Alpha") + '[aria-current="page"]');
	await browser.forward();
	await visible(remoteRow("Beta") + '[aria-current="page"]');
	await browser.reload();
	await visible(panel + " [data-providers-model-trigger]");
	await visible(remoteRow("Beta") + '[aria-current="page"]');
	await browser.click(panel + " [data-providers-thinking]");
	await browser.click('[data-providers-level="high"]');
	await browser.wait(`document.querySelector('[data-providers-thinking]')?.innerText.includes("high")`);
	await browser.type(remoteField, "Say OK");
	await browser.enter();
	await browser.wait(`document.querySelector('${panel}')?.innerText.includes("Acknowledged")`);
	const activity = panel + " [data-remote-activity]";
	await browser.wait(`document.querySelector('${activity}')?.innerText.includes("Ran 2 commands")`);
	const remoteActivity = await browser.box(activity);
	await browser.wait(`/\\d+s/.test(document.querySelector('${activity}').innerText)`);
	assert.equal(remoteActivity.x, activityBox.x);
	assert.equal(remoteActivity.width, activityBox.width);
	assert.equal(remoteActivity.height, activityBox.height);
	await browser.click(activity);
	await visible(activity + '[aria-expanded="true"]');
	assert.equal(await browser.evaluate(`document.querySelector('${panel}').innerText.includes("hidden-command-output")`), false);
	await browser.click('[aria-label="New session on Studio"]');
	await browser.type('[aria-label="Session name"]', "Gamma");
	await browser.click(panel + " [data-providers-model-trigger]");
	await browser.click('[data-providers-model="faux-thinking"]');
	await browser.click(panel + ' button[type="submit"]');
	await visible(remoteRow("Gamma") + '[aria-current="page"]');
	await browser.click('[aria-label="Session actions on Studio"]');
	await browser.click('[role="menuitem"]');
	await visible(panel + ' [aria-label="Session name"]');
	assert.equal(await browser.evaluate(`document.querySelector('${panel} [aria-label="Session name"]').value`), "Gamma");
	await browser.click('[aria-label="Inbox on Studio"]');
	const inbox = 'section[aria-label="Remote Inbox"]';
	await visible(inbox + " li button");
	await browser.click(inbox + " li button");
	await browser.type(inbox + " textarea", "Blue");
	await browser.evaluate(`[...document.querySelectorAll('${inbox} button')].find(b => b.innerText === 'Answer').click()`);
	await browser.wait(`document.querySelector('${inbox}')?.innerText.includes("No pending requests")`);
	const original = await (await asOwner(remote.pi)).get(Request, { request: question }, context);
	assert.deepEqual((await original.read!({}, context)).yourAnswer, { text: "Blue" });
	await browser.back();
	await visible(remoteRow("Gamma") + '[aria-current="page"]');
	assert.deepEqual(browser.errors, []);
});
