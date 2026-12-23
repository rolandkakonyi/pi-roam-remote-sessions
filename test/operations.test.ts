import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentConversation, ROOT_MAIN, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { owner, person, TEST_MODEL_PROVIDER, testModelProvider, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { imageParts } from "../image.ts";
import { execute } from "../operations.ts";
import type { Command } from "../protocol.ts";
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

it("manages a native session and keeps owner and agent submissions distinct", async (t) => {
	const server = await isolatedPi(t, [TEST_MODEL_PROVIDER]);
	const principal = await owner(server, context);
	const { pi: workspace } = await thingsStore(server.host, context);
	const provider = await testModelProvider(server, { workspace, by: principal, script: ["Received"] }, context);
	const call = (command: Command, agent?: { session: string; name: string }, by = principal) =>
		server.host.root((root) => server.host.root((ctx) => execute(ctx, command, root, agent), root, { principal: by }), context);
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
	assert.deepEqual(await call({ op: "models", workspace: session }), offered);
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
