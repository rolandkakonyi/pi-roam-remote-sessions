import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, truncate, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { BACKGROUND_CONTEXT as context, PI_WORKSPACE, Question, Request, type RequestId, type SessionId, SIGN_IN_STORAGE, until, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP, Browser, callAnswer, callsAnswer, DESKTOP, owner, person, TEST_MODEL_PROVIDER, testModelProvider, type TestServer, thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { Pairing } from "../contract.ts";
import { Delegation } from "../delegation-contract.ts";
import type { Command } from "../protocol.ts";
import { execute } from "../operations.ts";
import { references } from "../previews.ts";
import { inlineRequest } from "../requests.ts";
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

function requests(workspace: string) {
	return callAnswer("codemode", { code: `
		await tools.pi__things__workspace__ask({ question: "Which label?", choices: ["A", "B"] });
		await tools.pi__things__workspace__ask_elevation({ workspace: ${JSON.stringify(workspace)}, why: "Review settings" });
	` });
}

async function reviewFixture(t: TestContext) {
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
	const share = (enabled: boolean, elevations?: boolean) =>
		granting.shareInbox({ id: grant.id, enabled, elevations }, context);
	const { pi: workspace } = await thingsStore(remote.pi.host, context);
	const by = await owner(remote.pi, context);
	const provider = await testModelProvider(remote.pi, { workspace, by, script: [
		requests(workspace), "Waiting",
	] }, context);
	const made = await call({ op: "create", workspace, name: "Review",
		model: { provider, model: "faux-1" as ModelId, thinking: "off" } });
	assert.equal(made.kind, "created");
	const { session } = made;
	const view = async () => {
		const result = await call({ op: "view", session });
		assert.equal(result.kind, "view");
		return result.entries;
	};
	assert.equal((await call({ op: "send", session, text: "Ask", requestId: "one" })).kind, "ok");
	return { local, remote, target, share, call, view, session, workspace };
}

it("binds inline requests to their conversation and gates temporary Admin separately", async (t) => {
	const { remote, target, share, call, view, session, workspace } = await reviewFixture(t);
	const deadline = Date.now() + 12_000;
	while (!(await view()).some((line) => line.text === "Waiting")) {
		if (Date.now() > deadline) assert.fail("Asking did not finish");
		await delay(100);
	}
	assert.ok((await view()).every((line) => !line.request));
	await share(true);
	const page = await call({ op: "inbox" });
	assert.equal(page.kind, "inbox");
	assert.deepEqual(page.rows.map((item) => item.type).sort(), ["pi.things.elevation", Question.name]);
	const ask = page.rows.find((row) => row.question)!;
	const request = page.rows.find((row) => !row.question)!.request;
	const approve = { op: "elevation", request, decision: { workspace: session, duration: "quarter" } } as const;
	assert.equal((await call(approve)).kind, "error");
	assert.equal((await call({ op: "elevation", request, decision: "decline" })).kind, "error");
	assert.ok(!JSON.stringify(page).includes("Review settings"));
	// Native delivery commits and acknowledges the two cards independently of the model finishing.
	let inline = await view();
	while (inline.filter((line) => line.request).length < 2 && Date.now() < deadline) {
		await delay(100);
		inline = await view();
	}
	for (const row of page.rows) {
		assert.deepEqual(inline.find((line) => line.request?.request === row.request)?.request, row);
	}
	await share(true, true);
	const entries = await view();
	const item = entries.find((line) => line.request?.elevation)?.request;
	assert.deepEqual(item?.elevation, { workspace, session, renewal: false });
	assert.equal(item?.why, "Review settings");
	await remote.pi.host.root(async (ctx) => {
		const fake: EntryRecord = {
			kind: "pi.things.request", id: 1 as EntryRecord["id"], conversationId: 999 as EntryRecord["conversationId"],
			data: { request, toolCall: "other" },
		};
		assert.equal(await inlineRequest(ctx, "elevations", session as SessionId, "999", fake), undefined);
		const delegated = await execute(ctx, { op: "view", session }, ctx, { session: "caller", name: "Reader" }, "elevations");
		assert.equal(delegated.kind, "view");
		assert.equal(delegated.inbox, undefined);
		assert.ok(delegated.entries.every((line) => !line.request));
	}, context, { principal: await owner(remote.pi, context) });
	const inbox = await call({ op: "inbox" });
	assert.equal(inbox.kind, "inbox");
	assert.deepEqual(inbox.rows.find((row) => row.request === request), item);
	assert.equal((await call({ ...approve, request: ask.request })).kind, "error");
	assert.equal((await call({ op: "decline", request })).kind, "error");
	assert.equal((await call({ ...approve, decision: { ...approve.decision, workspace: "different" } })).kind, "error");
	await share(false);
	await share(true);
	assert.equal((await call(approve)).kind, "error");
	await share(true, true);
	const start = Date.now();
	assert.equal((await call(approve)).kind, "ok");
	assert.equal((await call(approve)).kind, "error");
	const original = await target.get(Request, { request: request as RequestId }, context);
	const answer = (await original.read!({}, context)).yourAnswer as { workspace: string; until: number };
	assert.equal(answer.workspace, session);
	assert.ok(answer.until >= start + 900_000 && answer.until <= Date.now() + 900_000);
	assert.equal((await call({ op: "answer", request: ask.request, answer: { text: "B" } })).kind, "ok");
	assert.ok((await view()).every((line) => !line.request));
});

async function signedInBrowser(t: TestContext, local: TestServer) {
	const principal = await owner(local, context);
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
	return { browser, origin };
}

async function panelFixture(t: TestContext) {
	const remote = await destination(t);
	const local = await isolatedPi(t);
	const granting = await (await asOwner(remote.pi)).get(Pairing, {}, context);
	const pairing = await (await asOwner(local)).get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	await pairing.connect({ origin: remote.origin, code, name: "Studio", label: "Desk" }, context);
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const grant = (await granting.peers({}, context)).incoming[0]!;
	const call = (command: Command) => pairing.call({ id, command }, context);
	const share = (pane: "terminal" | "files", enabled: boolean) =>
		granting.sharePane({ id: grant.id, pane, enabled }, context);
	const store = await thingsStore(remote.pi.host, context);
	const by = await owner(remote.pi, context);
	const folder = await realpath(await mkdtemp(join(tmpdir(), "remote-panel-")));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const machine = await remote.pi.host.root(async (ctx) =>
		until((await ctx.get(OneThing, { kind: ThisDevice.name })).thing, (value) => value !== "", ctx), context);
	const session = await store.makeWorkspace({
		kind: SessionWorkspace.name, workspace: store.pi, name: "Workbench", by: { kind: "person", person: by.person },
		input: { model: null, location: { kind: "folder", location: { machine, folder } } },
	}, context);
	return { local, remote, folder, session, share, call };
}

it("gates remote panes independently and reconnects only to the same live shell", async (t) => {
	const { call, session, remote, share, folder } = await panelFixture(t);
	const files = () => call({ op: "files", session, action: { path: "" } });
	const changes = () => call({ op: "changes", session, action: { kind: "list" } });
	const attach = () => call({ op: "terminal", session, action: { kind: "attach" } });
	assert.equal((await files()).kind, "error");
	assert.equal((await changes()).kind, "error");
	assert.equal((await attach()).kind, "error");
	await share("files", true);
	assert.equal((await files()).kind, "files");
	assert.equal((await changes()).kind, "changes");
	assert.equal((await attach()).kind, "error");
	await share("terminal", true);
	await share("files", false);
	assert.equal((await files()).kind, "error");
	assert.equal((await changes()).kind, "error");
	assert.deepEqual(await attach(), { kind: "terminal", result: { kind: "empty" } });
	const start = () => call({ op: "terminal", session, action: { kind: "start", size: { rows: 24, cols: 120 } } });
	const first = await start();
	assert.equal(first.kind, "terminal");
	assert.equal(first.result.kind, "screen");
	const { id } = first.result;
	const send = (input: string) => call({ op: "terminal", session, action: { kind: "sync", id, offset: 0, input } });
	await call({ op: "terminal", session, action: { kind: "sync", id, offset: 0, size: { rows: 29, cols: 97 } } });
	await send("printf 'SESSION-%s\\n' 842; stty size; pwd\r");
	remote.offline(true);
	assert.equal((await attach()).kind, "offline");
	remote.offline(false);
	const deadline = Date.now() + 10_000;
	for (;;) {
		const reply = await attach();
		assert.equal(reply.kind, "terminal");
		assert.equal(reply.result.kind, "screen");
		assert.equal(reply.result.id, id);
		const text = Buffer.from(reply.result.data, "base64").toString();
		if (text.includes("SESSION-842") && text.includes("29 97") && text.includes(folder)) break;
		if (Date.now() > deadline) assert.fail("No shell response in the session directory");
		await delay(80);
	}
	await share("terminal", false);
	assert.equal((await send("pwd\r")).kind, "error");
	await share("terminal", true);
	assert.deepEqual(await attach(), { kind: "terminal", result: { kind: "empty" } });
	const second = await start();
	assert.equal(second.kind, "terminal");
	assert.equal(second.result.kind, "screen");
	assert.notEqual(second.result.id, id);
	assert.deepEqual(await send("pwd\r"), { kind: "terminal", result: { kind: "empty" } });
	assert.equal((await call({ op: "archive", session })).kind, "ok");
	assert.equal((await attach()).kind, "error");
});

it("browses remote files, saves a draft and reattaches to an interactive terminal", { skip: BROWSER_SKIP }, async (t) => {
	const { local, remote, folder, share } = await panelFixture(t);
	const git = (...args: string[]) => execFileSync("git", args, {
		cwd: folder, env: { PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1" },
	});
	git("init", "-q", "-b", "main");
	const file = join(folder, "settings.ts");
	await writeFile(file, "const retries = 1;\n");
	git("add", "settings.ts");
	git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "Initial");
	await writeFile(file, "const retries = 3;\n");
	const source = await signedInBrowser(t, remote.pi);
	await source.browser.open(source.origin + "/?app=pi.coding.app");
	await source.browser.click('[aria-label="Remote session settings"]');
	for (const pane of ["files", "terminal"]) {
		const selector = `[data-share-pane="${pane}"]`;
		await source.browser.click(selector);
		await source.browser.wait(`document.querySelector('${selector}')?.getAttribute("aria-checked") === "true"`);
	}
	const { browser, origin } = await signedInBrowser(t, local);
	await browser.open(origin + "/?app=pi.coding.app");
	await browser.click('aside button[title^="Workbench · "]');
	const press = async (label: string) => {
		const find = `[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '${label}' && !b.disabled)`;
		await browser.wait(find);
		await browser.evaluate(find + ".click()");
	};
	await press("Files");
	await browser.click('[data-remote-files] button[aria-label="settings.ts"]');
	await browser.wait('document.querySelector("[data-remote-file-preview]")?.textContent.includes("retries = 3")');
	await press("Open diff");
	await browser.click('[aria-label="Comment on new line 1"]');
	await browser.type('textarea[aria-label="Review comment"]', "Check the upper bound");
	await press("Save draft");
	await browser.wait('document.body.innerText.includes("Draft saved on Studio")');
	await press("All changes");
	await browser.click('[aria-label="Remote Changes"] [aria-label="settings.ts"]');
	await browser.wait('document.body.innerText.includes("Review comments (1)")');
	await press("Terminal");
	await browser.evaluate('window.violations = []; document.addEventListener("securitypolicyviolation", e => window.violations.push(e.violatedDirective))');
	await press("Start terminal");
	const shell = "[data-remote-terminal]";
	const output = `document.querySelector('${shell} .xterm-rows')?.textContent`;
	await browser.wait(`document.querySelector('${shell} textarea') && document.body.innerText.includes("End terminal")`);
	await browser.wait(`document.activeElement === document.querySelector('${shell} textarea')`);
	await browser.wait(`getComputedStyle(document.querySelector('${shell} .xterm-rows')).fontFamily.includes("monospace")`);
	await browser.call("Input.insertText", { text: "printf 'WORKBENCH-%s\\n' 591" });
	await browser.enter();
	await browser.wait(`${output}?.includes("WORKBENCH-591")`);
	assert.deepEqual(await browser.evaluate("window.violations"), []);
	await browser.reload();
	await press("Terminal");
	await browser.wait(`${output}?.includes("WORKBENCH-591")`);
	await press("End terminal");
	await press("End shell");
	await browser.wait('document.body.innerText.includes("Start terminal")');
	await share("files", false);
	await press("Files");
	await browser.wait('document.body.innerText.includes("Turn on Share Files and Changes")');
	assert.equal(await browser.evaluate('document.querySelector("[data-remote-files]") === null'), true);
	assert.deepEqual(browser.errors, []);
	assert.deepEqual(source.browser.errors, []);
});

it("opens the remote row menu by mouse and keyboard and manages the selected session", { skip: BROWSER_SKIP }, async (t) => {
	const { local, remote, call, session } = await panelFixture(t);
	const { browser, origin } = await signedInBrowser(t, local);
	await browser.open(origin + "/?app=pi.coding.app");
	const row = 'aside button[title^="Workbench · "]';
	await browser.click(row);
	await browser.wait(`document.querySelector('${row}').getAttribute("aria-current") === "page"`);
	const menu = "[data-remote-session-menu]";
	async function item(label: string) {
		const find = `[...document.querySelectorAll('${menu} [role="menuitem"]')].find(e=>e.innerText.trim()==='${label}')`;
		await browser.wait(find);
		await browser.evaluate(find + ".click()");
		await browser.wait(`!document.querySelector('${menu}')`);
	}
	await browser.click('button[aria-label="Actions for Workbench"]');
	await browser.wait(`document.querySelectorAll('${menu} a').length === 3`);
	const links = await browser.evaluate(`Array.from(document.querySelectorAll('${menu} a'), a => a.pathname + a.search)`) as string[];
	const source = await signedInBrowser(t, remote.pi);
	await source.browser.open(source.origin + links[1]);
	await source.browser.wait('document.querySelector("[data-coding-session-settings]")');
	await source.browser.open(source.origin + links[2]);
	await source.browser.wait('document.body.innerText.includes("Manage")');
	assert.deepEqual(source.browser.errors, []);
	await item("Pin");
	await browser.wait(`document.querySelector('${row} svg')`);
	const result = await call({ op: "index" });
	assert.equal(result.kind, "index");
	assert.equal(result.groups[0]!.sessions[0]!.pinned, true);
	await browser.evaluate(`document.querySelector('${row}').dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }))`);
	await item("Unpin");
	await browser.wait(`!document.querySelector('${row} svg')`);
	await browser.evaluate(`document.querySelector('${row}').focus()`);
	await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "F10", code: "F10", modifiers: 8 });
	await item("Rename");
	const input = 'input[aria-label="Session name"]';
	await browser.wait(`document.querySelector('${input}')`);
	await browser.evaluate(`document.querySelector('${input}').select()`);
	await browser.call("Input.insertText", { text: "Renamed" });
	await browser.enter();
	await browser.click('button[aria-label="Actions for Renamed"]');
	await item("Archive");
	const confirm = `[...document.querySelectorAll('form button[type="submit"]')].find(b => b.innerText === 'Archive')`;
	await browser.wait(confirm);
	const before = await call({ op: "index" });
	assert.ok(before.kind === "index" && before.groups[0]!.sessions[0]!.id === session);
	await browser.evaluate(confirm + ".click()");
	await browser.wait('!document.querySelector(\'aside button[title^="Renamed · "]\') && !document.querySelector(\'section[aria-label="Remote session"]\')');
	assert.deepEqual(browser.errors, []);
});

it("selects only local raster references and preserves Markdown order", () => {
	assert.deepEqual(references([
		"`plot.png` ![Next](chart%20two.jpeg) ![Plot](plot.png)",
		"![bad](%zz.png) ![web](https%3A//example.test/a.gif) ![shared](%2f%2fhost/share.png)",
		"`file:///photo.jpg` `open photo.jpg` [link](other.bmp) ![](vector.svg)",
		"\n\n```\n`ignored.png`\n```",
	].join("\n")), [["plot.png", "Plot"], ["chart two.jpeg", "Next"]]);
});

it("previews remote answer files in place without exposing general file reads", { skip: BROWSER_SKIP }, async (t) => {
	const remote = await destination(t);
	const local = await isolatedPi(t);
	const granting = await (await asOwner(remote.pi)).get(Pairing, {}, context);
	const pairing = await (await asOwner(local)).get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	await pairing.connect({ origin: remote.origin, code, name: "Studio", label: "Desk" }, context);
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const call = (command: Command) => pairing.call({ id, command }, context);
	const store = await thingsStore(remote.pi.host, context);
	const by = await owner(remote.pi, context);
	const folder = await mkdtemp(join(tmpdir(), "answer-gallery-"));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
	await writeFile(join(folder, "chart one.gif"), pixel);
	await writeFile(join(folder, "two.gif"), pixel);
	await writeFile(join(folder, "invalid.png"), "plain text");
	await writeFile(join(folder, "oversize.gif"), pixel);
	await truncate(join(folder, "oversize.gif"), 6 * 1024 * 1024 + 1);
	const machine = await remote.pi.host.root(async (ctx) =>
		until((await ctx.get(OneThing, { kind: ThisDevice.name })).thing, (value) => value !== "", ctx), context);
	const provider = await testModelProvider(remote.pi, { workspace: store.pi, by, script: [
		`![Chart](chart%20one.gif) ![](gone.png) ![](invalid.png) ![](oversize.gif) \`${join(folder, "two.gif")}\``,
	] }, context);
	const session = await store.makeWorkspace({
		kind: SessionWorkspace.name, workspace: store.pi, name: "Figures", by: { kind: "person", person: by.person },
		input: { model: { provider, model: "faux-1", thinking: "off" }, location: { kind: "folder", location: { machine, folder } } },
	}, context);
	assert.equal((await call({ op: "send", session, text: "![User](two.gif)", requestId: "charts" })).kind, "ok");
	let view = await call({ op: "view", session });
	const deadline = Date.now() + 12_000;
	while (view.kind === "view" && !view.entries.some((line) => line.id > 0 && line.role === "assistant")) {
		if (Date.now() > deadline) assert.fail("Missing assistant reply");
		await delay(100);
		view = await call({ op: "view", session });
	}
	assert.equal(view.kind, "view");
	const preview = (entry: number, index: number) => call({ op: "preview", session, entry, index });
	const user = view.entries.find((line) => line.role === "user")!;
	const answer = view.entries.find((line) => line.role === "assistant")!;
	assert.deepEqual(await preview(user.id, 0), { kind: "preview" });
	assert.deepEqual(await preview(answer.id + 100, 0), { kind: "preview" });
	assert.deepEqual(await preview(answer.id, 0), { kind: "preview", next: 1, picture: {
		filename: "chart one.gif", alt: "Chart", mimeType: "image/gif", data: pixel.toString("base64"),
	} });
	for (const index of [1, 2, 3]) assert.deepEqual(await preview(answer.id, index), { kind: "preview", next: index + 1 });
	const { browser, origin } = await signedInBrowser(t, local);
	await browser.open(origin + "/?app=pi.coding.app");
	await browser.click('aside button[title^="Figures · "]');
	const grid = "[data-remote-gallery]";
	await browser.wait(`document.querySelectorAll("${grid} img").length === 2`);
	assert.deepEqual(await browser.evaluate(`Array.from(document.querySelectorAll("${grid} img"), im => im.alt)`), ["Chart", "two.gif"]);
	const route = await browser.evaluate("location.href");
	await browser.click(grid + " button");
	await browser.wait('document.querySelector(\'[data-remote-viewer] img[alt="Chart"]\')');
	await browser.call("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight" });
	await browser.wait('document.querySelector(\'[data-remote-viewer] img[alt="two.gif"]\')');
	await browser.escape();
	await browser.wait('!document.querySelector("[data-remote-viewer]")');
	assert.equal(await browser.evaluate("location.href"), route);
	await writeFile(join(folder, "chart one.gif"), "no longer an image");
	await browser.reload();
	await browser.wait(`document.querySelector('${grid} img[alt="two.gif"]')`);
	assert.equal(await browser.evaluate(`document.querySelectorAll("${grid} img").length`), 1);
	await granting.remove({ id: (await granting.peers({}, context)).incoming[0]!.id }, context);
	assert.equal((await preview(answer.id, 4)).kind, "revoked");
	assert.deepEqual(browser.errors, []);
});

it("handles an inline question and confirms an Admin decision in the remote Inbox", { skip: BROWSER_SKIP }, async (t) => {
	const { local, remote, target, call, workspace } = await reviewFixture(t);
	const source = await signedInBrowser(t, remote.pi);
	await source.browser.open(source.origin + "/?app=pi.coding.app");
	await source.browser.click('[aria-label="Remote session settings"]');
	const share = '[data-share-inbox]';
	const admin = '[data-allow-elevations]';
	await source.browser.click(share);
	await source.browser.click(admin);
	await source.browser.wait(`document.querySelector('${admin}')?.getAttribute("aria-checked") === "true"`);
	assert.deepEqual(source.browser.errors, []);
	const { browser, origin } = await signedInBrowser(t, local);
	await browser.open(origin + "/?app=pi.coding.app");
	await browser.click('aside button[title^="Review · "]');
	const card = "[data-remote-request]";
	const inbox = 'section[aria-label="Remote Inbox"]';
	async function press(scope: string, label: string) {
		const find = `[...document.querySelectorAll('${scope} button')].find(b => b.innerText.trim() === '${label}' && !b.disabled)`;
		await browser.wait(find);
		await browser.evaluate(find + ".click()");
	}
	await browser.wait(`document.querySelectorAll('${card}').length === 2`);
	await press(card, "B");
	await press(card, "Answer");
	await browser.wait(`document.querySelectorAll('${card}').length === 1`);
	await press(card, "Approve Admin");
	await browser.wait(`document.body.innerText.includes("Grant Admin on Studio?")`);
	await browser.escape();
	const pending = await call({ op: "inbox" });
	assert.equal(pending.kind, "inbox");
	assert.equal(pending.rows.length, 1);
	assert.equal(pending.rows[0]!.elevation?.workspace, workspace);
	await browser.click('[aria-label="Inbox on Studio"]');
	await browser.click(inbox + " li button");
	await press(inbox, "Approve Admin");
	await press("body", "Grant Admin");
	await browser.wait(`document.querySelector('${inbox}')?.innerText.includes("No pending requests")`);
	const original = await target.get(Request, { request: pending.rows[0]!.request as RequestId }, context);
	assert.equal((await original.read!({}, context)).outcome?.kind, "resolved");
	await browser.back();
	await browser.wait(`document.querySelector('section[aria-label="Remote session"]')?.innerText.includes("Request resolved")`);
	assert.equal(await browser.evaluate(`document.querySelectorAll('${card}').length`), 0);
	assert.deepEqual(browser.errors, []);
});

it("switches the native start draft between Pis and starts in a picked remote project only on send", { skip: BROWSER_SKIP }, async (t) => {
	const remote = await destination(t);
	const local = await isolatedPi(t, [join(process.cwd(), "node_modules", "pi-roam-quick-session")]);
	const granting = await (await asOwner(remote.pi)).get(Pairing, {}, context);
	const pairing = await (await asOwner(local)).get(Pairing, {}, context);
	const { code } = await granting.invite({}, context);
	await pairing.connect({ origin: remote.origin, code, name: "Studio", label: "Desk" }, context);
	const { id } = (await pairing.peers({}, context)).outgoing[0]!;
	const by = await owner(remote.pi, context);
	const { pi } = await thingsStore(remote.pi.host, context);
	const provider = await testModelProvider(remote.pi, { workspace: pi, by, script: ["Remote response"] }, context);
	const model = { provider, model: "faux-thinking" as ModelId, thinking: "high" } as const;
	const project = await remote.pi.host.root(async (ctx) => (await makeWorkspace(await ctx.get(Things, {}), Project,
		{ workspace: pi, name: "Demo", by: { kind: "person", person: by.person }, input: { folder: remote.pi.home, model } }, ctx)).workspace, context);
	async function sessions() {
		const result = await pairing.call({ id, command: { op: "index" } }, context);
		assert.equal(result.kind, "index");
		return result.groups.flatMap((group) => group.sessions.map((session) => ({ project: group.id, name: session.name })));
	}
	const { browser, origin } = await signedInBrowser(t, local);
	await browser.open(origin + "/?app=pi.coding.app");
	const field = '[data-coding-start-composer] [contenteditable="true"]';
	const start = "[data-remote-start]";
	const remoteField = start + ' [contenteditable="true"]';
	const picker = '[aria-label="Session Pi"]';
	const choose = async (label: string, selector: string) => {
		const item = `[...document.querySelectorAll('${selector}')].find(e=>e.innerText.includes('${label}') && e.getAttribute("aria-disabled") !== "true")`;
		await browser.wait(item);
		await browser.evaluate(item + ".click()");
	};
	const switchTo = async (name: string) => {
		await browser.click(picker);
		await choose(name, '[data-session-pis] [role="menuitem"]');
	};
	const has = (selector: string, text: string) => browser.wait(`document.querySelector('${selector}')?.innerText.includes('${text}')`);
	const projects = async () => {
		await browser.click('[aria-label="Search Pi"]');
		await choose("New session in project", '[role="option"]');
	};
	await has(picker, "This Pi");
	await browser.type(field, "Transfer me");
	await switchTo("Studio");
	await has(remoteField, "Transfer me");
	await browser.click(start + ' [aria-label="Project"]');
	await choose("Demo", '[data-start-projects] [role="menuitem"]');
	await has(remoteField, "Transfer me");
	await has(start + " [data-providers-thinking]", "high");
	await switchTo("This Pi");
	await browser.wait(`document.querySelector('${field}')?.innerText.trim() === "Transfer me"`);
	await browser.click('[aria-label="New session in Demo on Studio"]');
	await has(start + ' [aria-label="Project"]', "Demo");
	await has(start + " [data-providers-thinking]", "high");
	await projects();
	await browser.type('[role="dialog"] input', "studio demo");
	await choose("Demo", '[role="option"]');
	await projects();
	await browser.wait(`[...document.querySelectorAll('[role="group"]')].some(e=>e.innerText.includes("Recent projects")
		&& e.innerText.includes("Demo") && e.innerText.includes("Studio"))`);
	await choose("Demo", '[role="option"]');
	await has(start + ' [aria-label="Project"]', "Demo");
	await has(start + " [data-providers-thinking]", "high");
	assert.deepEqual(await sessions(), []);
	await browser.type(remoteField, "Create from the picker");
	await browser.enter();
	await has('section[aria-label="Remote session"]', "Remote response");
	assert.deepEqual(await sessions(), [{ project, name: "Create from the picker" }]);
	await browser.click('button[aria-label="Actions for Create from the picker"]');
	await choose("New session here", '[data-remote-session-menu] [role="menuitem"]');
	await has(start + ' [aria-label="Project"]', "Demo");
	await browser.reload();
	await has(start + ' [aria-label="Project"]', "Demo");
	assert.equal((await sessions()).length, 1);
	remote.offline(true);
	await projects();
	await browser.wait(`[...document.querySelectorAll('[role="option"][aria-disabled="true"]')].some(e =>
		e.innerText.includes("Demo") && e.innerText.includes("Offline"))`);
	assert.deepEqual(browser.errors, []);
});

it("navigates between local and remote sessions in Coding history", { skip: BROWSER_SKIP, timeout: 45_000 }, async (t) => {
	const remote = await destination(t);
	// Stand in for Diff Support's visual footer without adding a test dependency on a second project.
	const diffs = await mkdtemp(join(tmpdir(), "diff-footer-"));
	t.after(() => rm(diffs, { recursive: true, force: true }));
	await writeFile(join(diffs, "plugin.json"), JSON.stringify({
		name: "rolandk.diffs", title: "Test footer", description: "Test footer.", version: "1.0.0", requires: ["pi.transcript"],
	}));
	await writeFile(join(diffs, "web.tsx"), `
		import { defineFacet } from "@earendil-works/pi-roam/v1";
		import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
		export default defineFacet((_, self) => {
			composerPart(self, { slot: "footer", part: "rolandk.diffs.diffs",
				component: ({ where }) => <span hidden data-test-diff={where.session ?? "outside"} /> });
			composerPart(self, { slot: "footer", part: "rolandk.diffs.other",
				component: () => <span hidden data-test-other="" /> });
		});
	`);
	const local = await isolatedPi(t, [TEST_MODEL_PROVIDER, diffs]);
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
	await testModelProvider(remote.pi, { workspace, by: await owner(remote.pi, context), script: [tools, "Acknowledged\n\n```diff\n- const retries = 1;\n+ const retries = 3;\n```\n\n```js\nconst retries = 3;\n```"] }, context);
	const offer = await pairing.call({ id, command: { op: "models", workspace } }, context);
	assert.equal(offer.kind, "models");
	const row = offer.models[0]!;
	const model = { provider: row.provider, model: row.models[1]!.model, thinking: "medium" } as const;
	for (const name of ["Alpha", "Beta"]) {
		const result = await pairing.call({ id, command: { op: "create", workspace, name, model } }, context);
		assert.equal(result.kind, "created");
	}
	const { browser, origin } = await signedInBrowser(t, local);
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
	const anchor = panel + ' [data-test-diff="outside"]';
	await visible(anchor);
	assert.equal(await browser.evaluate(`document.querySelector('${panel} [data-test-other]') === null`), true);
	const snippets = `document.querySelector('${anchor}').closest('[data-attach-drop]')
		.querySelectorAll('[data-transcript-markdown] [data-code-snippet] pre > code')`;
	await browser.wait(`${snippets}.length === 2`);
	assert.deepEqual(await browser.evaluate(`Array.from(${snippets}, code => code.textContent)`),
		["- const retries = 1;\n+ const retries = 3;", "const retries = 3;"]);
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
	const start = "[data-remote-start]";
	await browser.click(start + " [data-providers-model-trigger]");
	await browser.click('[data-providers-model="faux-thinking"]');
	await browser.type(start + ' [contenteditable="true"]', "Gamma");
	await browser.enter();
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
