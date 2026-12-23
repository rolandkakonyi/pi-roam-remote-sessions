import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	BACKGROUND_CONTEXT as context, checkValue, idOf, type SessionId, ThingsList, until, Workspace,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import {
	AgentConversation, ROOT_MAIN, SAID_MAX, SessionControl, SessionDefaultsKind,
} from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { owner, person, TEST_MODEL_PROVIDER, testModelProvider, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { imageParts } from "../image.ts";
import { execute } from "../operations.ts";
import { Command, Reply } from "../protocol.ts";
import { getAgent } from "../read-view.ts";
import { Shells } from "../terminal.ts";
import { isolatedPi } from "./pi.ts";

const png = {
	mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
};

it("rejects incorrectly labelled, malformed and oversized attachments before submission", () => {
	assert.throws(() => imageParts([{ ...png, mimeType: "image/jpeg" }]), /Invalid image/);
	assert.throws(() => imageParts([{ ...png, data: png.data + "!" }]), /Invalid image/);
	assert.throws(() => imageParts(Array(5).fill(png)), /four images/);
	const large = Buffer.alloc(3 * 1024 * 1024 + 1);
	Buffer.from(png.data, "base64").copy(large);
	const image = { ...png, data: large.toString("base64") };
	assert.throws(() => imageParts([image, image]), /6 MiB/);
});

async function withProvider(t: TestContext) {
	const server = await isolatedPi(t, [TEST_MODEL_PROVIDER]);
	const principal = await owner(server, context);
	const { pi: workspace } = await thingsStore(server.host, context);
	const provider = await testModelProvider(server, { workspace, by: principal, script: ["Received"] }, context);
	const call = (command: Command, agent?: { session: string; name: string }, by = principal) =>
		server.host.root((root) => server.host.root((ctx) => execute(ctx, command, root, agent), root, { principal: by }), context);
	return { server, principal, workspace, provider, call };
}

it("starts in the project's location with its defaults and a person's first message", async (t) => {
	const { server, principal, workspace, provider, call } = await withProvider(t);
	const offered = await call({ op: "models", workspace });
	assert.equal(offered.kind, "models");
	const model = { provider, model: offered.models[0]!.models[1]!.model, thinking: "high" } as const;
	const project = await server.host.root(async (ctx) => {
		const root = await ctx.get(Workspace, { workspace });
		const { workspace: project } = await root.makeWorkspace!({
			kind: Project.name, name: "Example", input: { folder: server.home, model },
		}, ctx);
		const list = await ctx.get(ThingsList, { workspace: project, kind: SessionDefaultsKind.name, from: "" });
		const { rows } = await until(list.list, (value) => value.rows.some((row) => row.from === null), ctx);
		const thing = idOf(SessionDefaultsKind, rows.find((row) => row.from === null)!)!;
		const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace: project, thing });
		await defaults.setFields!({ shared: false }, ctx);
		return project;
	}, context, { principal });
	const choices = await call({ op: "models", workspace: project });
	assert.equal(choices.kind, "models");
	assert.deepEqual(choices.defaultModel, model);
	const selected = { ...model, thinking: "low" } as const;
	const message: Command = {
		op: "start", workspace: project, model: selected, text: "Check this", requestId: "first", images: [png],
	};
	assert.equal(checkValue(Command, message), undefined);
	const made = await call(message);
	assert.equal(made.kind, "created");
	assert.equal(made.unsent, undefined);
	const session = made.session as SessionId;
	await server.host.root(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace: session });
		const info = await until(place.info, (value) => value.name !== "Session", ctx);
		assert.ok(info.present && info.private);
		assert.equal(info.parent, project);
		assert.equal(info.name, "Check this @image-1");
		const agent = await getAgent(ctx, session);
		assert.equal(agent.location.value?.folder, server.home);
	}, context, { principal });
	// Retrying as a send uses the same person's request id in the new conversation.
	await call({ op: "send", session, requestId: message.requestId, text: message.text, images: message.images });
	const view = await call({ op: "view", session });
	assert.equal(view.kind, "view");
	assert.deepEqual(view.model, selected);
	assert.deepEqual(view.entries.filter((line) => line.role === "user").map((line) => line.images), [[png]]);
});

it("rejects unusable starts before creation and keeps the new session on send failure", async (t) => {
	const { server, principal, workspace, call } = await withProvider(t);
	const offered = await call({ op: "models", workspace });
	assert.equal(offered.kind, "models");
	const model = offered.defaultModel!;
	const start = { op: "start", workspace, model, text: "Hello", requestId: "first" } as const;
	const agent = { session: "other", name: "Reader" };
	await assert.rejects(call(start, agent), /Only people/);
	await assert.rejects(call({ op: "models", workspace }, agent), /Only people/);
	const outsider = await person(server, { name: "Visitor", in: [] }, context);
	await assert.rejects(call(start, undefined, outsider), { code: "forbidden" });
	await assert.rejects(call({ op: "models", workspace }, undefined, outsider), { code: "forbidden" });
	await assert.rejects(call({ ...start, text: " \n" }), /message length/);
	await assert.rejects(call({ ...start, text: "x".repeat(SAID_MAX), images: [png] }), /message length/);
	await assert.rejects(call({ ...start, images: [{ ...png, data: "bad" }] }), /Invalid image/);
	await assert.rejects(call({ ...start, model: { ...model, model: "missing" as typeof model.model } }), /Model unavailable/);
	const before = await call({ op: "index" });
	assert.equal(before.kind, "index");
	assert.deepEqual(before.groups[0]!.sessions, []);
	const made = await server.host.root((root) => server.host.root(async (ctx) => {
		const get = ctx.get.bind(ctx);
		t.mock.method(ctx, "get", async (...args: Parameters<typeof get>) => {
			if (args[0] === AgentConversation) return { submit: async () => { throw new Error("Send failed"); } };
			return get(...args);
		});
		return execute(ctx, { ...start, text: "", images: [png] }, root);
	}, root, { principal }), context);
	assert.equal(made.kind, "created");
	assert.equal(made.unsent, true);
	assert.equal(checkValue(Reply, made), undefined);
	const after = await call({ op: "index" });
	assert.equal(after.kind, "index");
	assert.deepEqual(after.groups[0]!.sessions.map((row) => row.id), [made.session]);
});

it("manages a native session and keeps owner and agent submissions distinct", async (t) => {
	const { server, principal, workspace, provider, call } = await withProvider(t);
	const delegate = { name: "Reader", session: "caller" };
	await server.host.root(async (ctx) => {
		const machines = (await server.host.registry(MachineConnections, context)).value;
		const grant = { id: "pairing", files: true, terminal: true };
		const resources = { machines, shells: new Shells(), grant };
		const delegated = (command: Command) => execute(ctx, command, ctx, delegate, "elevations", resources);
		await assert.rejects(delegated({ op: "terminal", session: "s", action: { kind: "attach" } }), /disabled/);
		await assert.rejects(delegated({ op: "files", session: "s", action: { path: "" } }), /disabled/);
		await assert.rejects(delegated({ op: "changes", session: "s", action: { kind: "list" } }), /disabled/);
		await assert.rejects(delegated({ op: "pin", session: "s", pinned: true }), /Only people/);
		assert.ok(!("waiting" in await delegated({ op: "index" })));
		await assert.rejects(delegated({ op: "preview", session: "s", entry: 1, index: 0 }), /unavailable/);
		await assert.rejects(delegated({ op: "inbox" }), /disabled/);
		await assert.rejects(delegated({ op: "elevation", request: "one", decision: "decline" }), /disabled/);
		await assert.rejects(delegated({ op: "answer", request: "one", answer: { text: "OK" } }), /disabled/);
		await assert.rejects(delegated({ op: "decline", request: "one" }), /disabled/);
	}, context, { principal });
	const offered = await call({ op: "models", workspace });
	assert.equal(offered.kind, "models");
	const row = offered.models.find((m) => m.provider === provider)!;
	assert.deepEqual(row.models.map((m) => [m.model, m.reasoning]), [["faux-1", false], ["faux-thinking", true]]);
	const initial = { provider, model: row.models[1]!.model, thinking: "low" } as const;
	const created = await call({ op: "create", workspace, name: "Draft", model: initial });
	assert.equal(created.kind, "created");
	const { session } = created;
	await call({ op: "rename", session, name: "Review" });
	const index = await call({ op: "index" });
	assert.equal(index.kind, "index");
	assert.equal(index.groups[0].sessions.find((row) => row.id === session)?.name, "Review");
	await assert.rejects(call({ op: "archive", session: workspace }), /Session unavailable/);
	assert.deepEqual(offered.defaultModel, { provider, model: row.models[0]!.model, thinking: "medium" });
	assert.deepEqual(await call({ op: "models", workspace: session }), { kind: "models", models: offered.models });
	const before = await call({ op: "view", session });
	assert.equal(before.kind, "view");
	assert.deepEqual(before.model, initial);
	const model = { ...initial, thinking: "high" } as const;
	await call({ op: "model", session, model });

	const message: Command = { op: "send", session, text: "Review this", requestId: "one", images: [png] };
	const agent = { session: "origin", name: "Reviewer" };
	const delegated = { op: "send", session, requestId: "one", text: "Please check" } as const;
	const outsider = await person(server, { name: "Outsider", in: [] }, context);
	await assert.rejects(call(delegated, agent, outsider), { code: "forbidden" });
	await call(message);
	await call(message);
	await call(delegated, agent);
	const answers = await server.host.root(async (ctx) => {
		const control = await ctx.get(SessionControl, { session: session as SessionId });
		const deadline = Date.now() + 10_000;
		for (;;) {
			const result = await control.answer({ entries: 50 }, ctx);
			if (result.state === "idle" && result.answers.length >= 2) return result.answers;
			if (Date.now() >= deadline) assert.fail("Faux answers did not arrive");
			await delay(25);
		}
	}, context);
	assert.deepEqual(answers.map((answer) => answer.author), [
		{ kind: "person", person: principal.person, name: principal.name },
		{ kind: "agent", session: "remote:origin", name: "Remote agent: Reviewer" },
	]);
	// Seeing the original mention in the transcript alone doesn't prove the model received its image.
	await server.host.root(async (ctx) => {
		const chat = await ctx.get(AgentConversation, { session: session as SessionId, conversation: ROOT_MAIN });
		const { items } = await chat.entries!({ limit: 50 }, ctx);
		assert.deepEqual((items as EntryRecord[]).flatMap(inputMentions).map((m) => m.outcome), ["expanded"]);
	}, context, { principal });
	const view = await call({ op: "view", session });
	assert.equal(view.kind, "view");
	assert.deepEqual(view.model, model);
	assert.deepEqual(view.entries.filter((line) => line.role === "user").map((line) => line.images), [[png]]);
	await call({ op: "stop", session });
	await call({ op: "archive", session });
	await assert.rejects(call(delegated, agent), { code: "forbidden" });
});
