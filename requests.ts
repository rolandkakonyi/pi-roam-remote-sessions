import {
	checkValue, type Ctx, epochNow, epochPlus, isChordError, obj, type PiRoamPrincipal, Question, Request,
	type RequestId, RequestInbox, type RequestView, type SessionId, type Static, str,
} from "@earendil-works/pi-roam/v1";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type Command, durations, type InboxAccess, type InboxItem, type Line, type Reply } from "./protocol.ts";

type Context = Ctx<PiRoamPrincipal>;
type Response = Extract<Command, { op: "answer" | "decline" | "elevation" }>;

// The built-in type's public name; its declaration is only exported to workers.
const ELEVATION = "pi.things.elevation";
const Reference = obj({ request: str<RequestId>({ min: 1, max: 200 }), toolCall: str({ min: 1, max: 400 }) });

function pending(view: RequestView) {
	return view.canAnswer && !view.outcome && !view.youAnswered && !view.youDeclined;
}

function project(view: RequestView, access: InboxAccess): InboxItem {
	const { request, type, asker, place, raisedAt, expiresAt, input, why, workspace, conversation } = view;
	const item = { request, type, asker, place, raisedAt, expiresAt };
	if (type === Question.name && checkValue(Question.input, input) === undefined) {
		return { ...item, question: input as Static<typeof Question.input>, why };
	}
	if (type === ELEVATION && access === "elevations" && conversation) {
		const renewal = !!input && typeof input === "object" && "renewal" in input;
		return { ...item, why, elevation: { workspace, session: conversation.session, renewal } };
	}
	// Never forward another form's prefill, description, reason or saved answers.
	return item;
}

export async function inboxPage(ctx: Context, access: InboxAccess, after?: string): Promise<Reply> {
	const inbox = await ctx.get(RequestInbox, {});
	const { rows, next } = await inbox.actionablePage({ limit: 25, after: after as RequestId | undefined }, ctx);
	return { kind: "inbox", next, rows: rows.map((view) => project(view, access)) };
}

export async function inlineRequest(
	ctx: Context, access: InboxAccess, session: SessionId, conversation: string, entry: EntryRecord,
): Promise<Line | undefined> {
	if (checkValue(Reference, entry.data) !== undefined) return;
	const { request } = entry.data as Static<typeof Reference>;
	// A stored entry is untrusted. Pi verifies this exact address, membership and transcript access.
	try {
		const ref = await ctx.get(Request, { request });
		try {
			const view = await ref.read?.({ at: { session, conversation, entry: String(entry.id) } }, ctx);
			if (!view) return;
			const line = { id: entry.id, role: "system" as const };
			if (pending(view)) return { ...line, text: "Pending request", request: project(view, access) };
			if (view.outcome) return { ...line, text: `Request ${view.outcome.kind}` };
		} finally {
			ref.release();
		}
	} catch (error) {
		if (!isChordError(error, "forbidden") && !isChordError(error, "gone")) throw error;
	}
}

export async function respond(ctx: Context, access: InboxAccess, command: Response) {
	const ref = await ctx.get(Request, { request: command.request as RequestId });
	const view = await ref.read?.({}, ctx);
	if (!view || !pending(view)) throw new Error("Request unavailable.");
	const item = project(view, access);
	if (command.op === "elevation") {
		const { decision } = command;
		const target = item.elevation;
		if (!target) throw new Error("Admin decisions unavailable.");
		if (decision !== "decline") {
			const { workspace, duration } = decision;
			if (!ref.answer || (workspace !== target.workspace && workspace !== target.session)) {
				throw new Error("Invalid Admin scope.");
			}
			// Compute expiry here, not on the connecting Pi. Native settlement rechecks Share and the live path.
			const until = epochPlus(epochNow(), durations[duration] * 60_000);
			await ref.answer({ answer: { workspace, until } }, ctx);
			return;
		}
	} else {
		if (!item.question) throw new Error("Question unavailable.");
		if (command.op === "answer") {
			if (!ref.answer || !command.answer.text.trim()) throw new Error("Cannot answer this question.");
			await ref.answer({ answer: command.answer }, ctx);
			return;
		}
	}
	if (!ref.decline) throw new Error("Cannot decline this request.");
	await ref.decline({}, ctx);
}
