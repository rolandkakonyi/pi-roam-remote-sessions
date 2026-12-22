import assert from "node:assert/strict";
import { it } from "node:test";
import {
	checkValue,
	constant,
	type Ctx,
	type JsonValue,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { RemoteImage } from "../image.ts";
import { Reply } from "../protocol.ts";
import { readView } from "../read-view.ts";

const person = { kind: "person", person: "reader" as PersonId, name: "Reader" } as const;
const image = { mimeType: "image/png", data: "iVBORw0KGgo=" };
const text = (text: string) => ({ type: "text", text });
const answer = (id: number, ...content: unknown[]) => ({ id, kind: "pi.assistant", model: [{ role: "assistant", content }] });

// Model the wire side of the three holds. Use the harness itself to build input messages.
function fixture(entries: unknown[], docs: Record<string, unknown> = {}, earlier: unknown[] = []) {
	const queries: unknown[] = [];
	const released: unknown[] = [];
	const ctx = {
		principal: person,
		async get(contract: unknown, params: unknown) {
			const release = () => released.push(contract);
			if (contract === SessionAccess) {
				assert.deepEqual(params, { session: "session", callerKey: "person:reader" });
				return { release, answer: constant({ agentThing: "agent", ticks: ["read"] }) };
			}
			if (contract === AgentKind.contract) {
				assert.deepEqual(params, { workspace: "session", thing: "agent" });
				return { release, main: constant("3"), model: constant({ provider: "example", model: "small", thinking: "off" }) };
			}
			assert.equal(contract, AgentConversation);
			assert.deepEqual(params, { session: "session", conversation: "3" });
			return {
				release, granted: new Set(["read"]),
				view: constant({ entries, docs, ...(earlier.length && { before: 7 }) } as JsonValue),
				entries: async (query: unknown) => {
					queries.push(query);
					return { items: earlier, more: false };
				},
				image: async (ref: unknown) => {
					assert.deepEqual(ref, { kind: "entry", entry: 9, message: 0, part: 1 });
					return Buffer.from(image.data, "base64");
				},
			};
		},
	} as unknown as Ctx<PiRoamPrincipal>;
	return { ctx, queries, released };
}

it("projects only visible words, names agent inputs, and follows a changing draft", async () => {
	const user = inputDraft(person, "See @image", [{
		mention: { type: RemoteImage.name, subject: image, label: "image", at: 4, end: 10, outcome: "expanded" },
		content: [{ type: "image", ...image }],
	}], undefined, { text: "chat digest", messages: 1 });
	const agent = inputDraft({ kind: "agent", session: "elsewhere" as SessionId, name: "Review" }, "Looks good", []);
	const queued = inputDraft(person, "Next", []);
	const thought = { type: "thinking", thinking: "not public" };
	const message = { role: "assistant", content: [thought, text("Draft")] };
	const { ctx, released } = fixture([
		{ id: 1, ...user.entry, model: [{ role: "user", content: user.content }] },
		{ id: 2, ...agent.entry, model: [{ role: "user", content: agent.content }] },
		{ id: 3, kind: "pi.system", model: [{ role: "user", content: "internal" }] },
		answer(4, thought),
		answer(5, thought, text("Answer"), { type: "toolCall", name: "read", arguments: { detail: "internal" } }),
	], {
		"pi.live": { run: { taskId: 1, inputs: [], turns: 1 }, generation: { attempt: 1, message } },
		"pi.inbox": { items: [{ id: 2, mode: "followUp", entry: queued.entry, content: queued.content }] },
	});
	const view = await readView(ctx, "session");
	assert.equal(checkValue(Reply, view), undefined);
	assert.deepEqual(view, {
		kind: "view", working: true, more: false, model: { provider: "example", model: "small", thinking: "off" },
		entries: [
			{ id: 1, role: "user", text: "See @image", images: [image] },
			{ id: 2, role: "assistant", text: "Agent Review: Looks good" },
			{ id: 5, role: "assistant", text: "Answer" },
			{ id: 0, role: "assistant", text: "Draft", pending: true },
			{ id: -2, role: "user", text: "Next", pending: true },
		],
	});
	assert.deepEqual(released, [SessionAccess, AgentConversation, AgentKind.contract]);
	message.content[1] = text("Draft continued");
	assert.equal((await readView(ctx, "session")).entries.at(-2)?.text, "Draft continued");
});

it("requests older IDs exclusively and omits the live tail and raw tool output from history", async () => {
	const picture = { type: "image", mimeType: image.mimeType, ref: { kind: "entry", entry: 9, message: 0, part: 1 } };
	const result = { role: "toolResult", toolName: "read", isError: false, content: [text("tool output"), picture] };
	const { ctx, queries } = fixture([{ id: 9, kind: "pi.tool-result", model: [result] }], {
		"pi.live": { run: {}, tools: [{ name: "write", status: "running", output: "partial output" }] },
	}, [answer(2, text("First")), answer(7, text("Second"))]);
	const latest = await readView(ctx, "session");
	assert.equal(latest.more, true);
	assert.deepEqual(latest.entries, [
		{ id: 9, role: "tool", text: "read finished", images: [image], steps: [{ name: "read", status: "done" }] },
		{ id: 0, role: "tool", text: "Running write", pending: true, steps: [{ name: "write", status: "running" }] },
	]);
	const older = await readView(ctx, "session", latest.entries[0]!.id);
	assert.deepEqual(queries, [{ maxEntry: 8, limit: 60 }]);
	assert.equal(older.more, false);
	assert.deepEqual(older.entries.map((line) => line.text), ["First", "Second"]);
});

it("matches timing to tool calls without transferring arguments, diagnostics or output", async () => {
	const { ctx } = fixture([
		{ id: 1, kind: "pi.assistant", model: [{ role: "assistant", timestamp: 1000, content: [
			{ type: "toolCall", id: "call", name: "bash", arguments: { command: "private" } },
		] }] },
		{ id: 2, kind: "pi.tool-result", data: { diagnostics: [{ message: "private" }] }, model: [{
			role: "toolResult", toolCallId: "call", toolName: "bash", isError: true, timestamp: 4200,
			content: [text("private")],
		}] },
	]);
	const view = await readView(ctx, "session");
	assert.equal(checkValue(Reply, view), undefined);
	assert.deepEqual(view.entries, [{
		id: 2, role: "tool", text: "bash failed", steps: [{ name: "bash", status: "error", start: 1000, end: 4200 }],
	}]);
});

it("keeps the newest rows within a page and leaves a cursor for everything older", async () => {
	const { ctx } = fixture(Array.from({ length: 75 }, (_, i) => answer(i + 1, text("Reply"))));
	const view = await readView(ctx, "session");
	assert.equal(view.more, true);
	assert.equal(view.entries.length, 60);
	assert.equal(view.entries[0]?.id, 16);
	const large = fixture([answer(1, text("First")), answer(2, text("é".repeat(600_000)))]);
	const limited = await readView(large.ctx, "session");
	assert.equal(limited.more, true);
	assert.equal(limited.entries[0]?.id, 2);
	assert.ok(Buffer.byteLength(limited.entries[0]!.text) <= 1024 * 1024);
});
