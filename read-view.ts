import {
	checkValue,
	type Ctx,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
	until,
	type WithTicks,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, ChatEntry, type ImageReference } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, EntryRecord, LiveState } from "@earendil-works/pi-roam/v1/web";
import { RemoteImage } from "./image.ts";
import type { InboxAccess, Line, Reply } from "./protocol.ts";
import { inlineRequest } from "./requests.ts";

type Context = Ctx<PiRoamPrincipal>;
type Feed = WithTicks<typeof AgentConversation, ["read"]>;
type Image = NonNullable<Line["images"]>[number];
type Content = string | readonly ({ type: "text"; text: string } | ImageReference)[];
type Input = { kind: string; data?: unknown };
type Queued = { id: number; mode: string; entry?: Input; content?: Content };
type Row = Omit<Line, "images"> & { pictures?: (Image | ImageReference)[] };
const PAGE_SIZE = 60;
const TEXT_BYTES = 1024 * 1024;
const IMAGE_BYTES = 6 * 1024 * 1024;

// The session's own agent thing, with the caller's effective ticks. The caller releases the hold.
export async function getAgent(ctx: Context, session: string) {
	if (ctx.principal?.kind !== "person") throw forbidden("A person is required");
	const access = await ctx.get(SessionAccess, { session: session as SessionId, callerKey: callerKey(ctx.principal) });
	try {
		const answer = access.answer.value;
		if (!answer) throw forbidden("Session unavailable");
		return await ctx.get(AgentKind.contract, { workspace: session as SessionId, thing: answer.agentThing });
	} finally {
		access.release();
	}
}

export function words(parts: readonly { type: string; text?: string }[]) {
	return parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
}

function input(id: number, entry: Input | undefined, content: Content, reader: string): Row | undefined {
	if (entry && entry.kind !== INPUT_ENTRY && entry.kind !== "pi.user") return;
	const author = inputAuthor(entry);
	if (author?.kind === "plugin") return { id, role: "system", text: `Input from ${author.name}` };
	const parts = typeof content === "string" ? [{ type: "text" as const, text: content }]
		: author ? saidParts(content, entry) : content;
	const text = words(parts);
	const pictures: Row["pictures"] = parts.filter((part) => part.type === "image");
	// The feed empties mention expansions. Only the validated image mention itself carries its picture.
	for (const { type, subject } of inputMentions(entry)) {
		if (type === RemoteImage.name && checkValue(RemoteImage.subject, subject) === undefined) pictures.push(subject as Image);
	}
	if (!author) return { id, role: "system", text: `Input: ${text}`, pictures };
	if (author.kind !== "person") {
		const label = author.name.startsWith("Remote agent: ") ? author.name : `Agent ${author.name}`;
		return { id, role: "assistant", text: `${label}: ${text}`, pictures };
	}
	if (author.person !== reader) return { id, role: "system", text: `${author.name}: ${text}`, pictures };
	return { id, role: "user", text, pictures };
}

function committed(entry: EntryRecord, reader: string, starts: Map<string, number>): Row | undefined {
	const { id, kind } = entry;
	const message = entry.model?.[0];
	if (ChatEntry.is(entry)) return { id, role: "system", text: `${entry.data.author.name} (chat): ${entry.data.said}` };
	if (kind === "pi.compaction") return { id, role: "system", text: "Context compacted" };
	if (kind === "pi.reset") return { id, role: "system", text: "New context" };
	if (message?.role === "user") return input(id, entry, message.content as Content, reader);
	if (kind === "pi.tool-result" && message?.role === "toolResult") {
		const start = starts.get(message.toolCallId);
		const parts = message.content as unknown as Exclude<Content, string>;
		return {
			id, role: "tool", text: `${message.toolName} ${message.isError ? "failed" : "finished"}`,
			steps: [{
				name: message.toolName, status: message.isError ? "error" : "done",
				...(start !== undefined && { start, end: message.timestamp }),
			}],
			pictures: parts.filter((part) => part.type === "image"),
		};
	}
	if (kind !== "pi.assistant" || message?.role !== "assistant") return;
	for (const part of message.content) {
		if (part.type === "toolCall") starts.set(part.id, message.timestamp);
	}
	const text = words(message.content);
	if (text) return { id, role: "assistant", text };
	if (message.stopReason === "aborted") return { id, role: "system", text: "Stopped" };
	if (message.stopReason === "error") return { id, role: "system", text: "Response failed" };
}

// Only the latest page carries transient rows. Durable entry IDs are positive; these never serve as cursors.
function tail(live: LiveState | undefined, inbox: readonly Queued[], reader: string): Row[] {
	const rows: Row[] = [];
	const draft = words(live?.generation?.message?.content ?? []);
	const tools = live?.tools?.filter((tool) => tool.status !== "done").map((tool) => tool.name);
	if (draft) rows.push({ id: 0, role: "assistant", text: draft, pending: true });
	else if (tools?.length) rows.push({
		id: 0, role: "tool", text: `Running ${tools.join(", ")}`, pending: true,
		steps: tools.map((name) => ({ name, status: "running" })),
	});
	else if (live?.runFailure && !live.run) {
		rows.push({ id: 0, role: "system", text: live.runFailure.reason === "aborted" ? "Stopped" : "Run failed" });
	}
	for (const { id, mode, entry, content } of inbox.slice(-10)) {
		if (mode === "write" || !content) continue;
		const row = input(-id, entry, content, reader);
		if (row) rows.push({ ...row, pending: true });
	}
	return rows;
}

async function pageRows(
	feed: Feed, view: ConversationView, before: number | undefined, reader: string, ctx: Context,
	at: { session: SessionId; conversation: string; access?: InboxAccess },
) {
	let items = view.entries;
	let more = view.before !== undefined;
	if (before !== undefined) {
		if (before <= 1) return { rows: [], more: false };
		// AgentConversation uses an inclusive upper bound and returns the newest entry last.
		const page = await feed.entries({ maxEntry: (before - 1) as EntryRecord["id"], limit: PAGE_SIZE }, ctx);
		items = page.items as EntryRecord[];
		more = page.more;
	}
	const rows: Row[] = [];
	const starts = new Map<string, number>();
	for (const item of items) {
		const row = at.access && item.kind === "pi.things.request"
			? await inlineRequest(ctx, at.access, at.session, at.conversation, item)
			: committed(item, reader, starts);
		if (row) rows.push(row);
	}
	// Even a page containing only hidden entries needs a cursor.
	if (more && items.length && !rows.length) rows.push({ id: items[0]!.id, role: "system", text: "Earlier activity" });
	return { rows, more };
}

async function boundedPage(rows: Row[], more: boolean, feed: Feed, ctx: Context) {
	const entries: Line[] = [];
	let textBytes = TEXT_BYTES;
	let imageBytes = IMAGE_BYTES;
	let imageCount = 0;
	for (const { pictures, ...fields } of rows.reverse()) {
		const line: Line = fields;
		const size = Buffer.byteLength(line.text);
		if (entries.length >= PAGE_SIZE || (size > textBytes && entries[0] && entries[0].id > 0)) {
			more = true;
			break;
		}
		// Leave room for a committed cursor even alongside a large live draft or queued message.
		const limit = line.id <= 0 ? textBytes / 2 : textBytes;
		if (size > limit) line.text = Buffer.from(line.text).subarray(0, limit - 6).toString() + "…";
		textBytes -= Buffer.byteLength(line.text);
		for (const picture of pictures ?? []) {
			if (imageBytes <= 0 || imageCount >= 8) break;
			const { mimeType } = picture;
			if (!/^image\/(png|jpeg|webp|gif)$/.test(mimeType)) continue;
			imageCount++;
			const data = "ref" in picture
				? Buffer.from(await feed.image(picture.ref, ctx)).toString("base64")
				: picture.data;
			const bytes = Buffer.byteLength(data, "base64");
			if (bytes > imageBytes) continue;
			imageBytes -= bytes;
			(line.images ??= []).push({ mimeType, data });
		}
		entries.unshift(line);
	}
	return { entries, more };
}

export async function readView(
	ctx: Context, session: string, before?: number, access?: InboxAccess,
): Promise<Extract<Reply, { kind: "view" }>> {
	if (ctx.principal?.kind !== "person") throw forbidden("A person is required");
	const agent = await getAgent(ctx, session);
	try {
		const conversation = (await until(agent.main, (key) => key !== null, ctx))!;
		const model = agent.model.value;
		const ref = await ctx.get(AgentConversation, { session: session as SessionId, conversation });
		try {
			const feed = withTicks(ref, "read");
			if (!feed) throw forbidden("Session unavailable");
			const view = await until(feed.view, (value) => value != null, ctx) as ConversationView;
			const live = view.docs["pi.live"] as LiveState | undefined;
			const { rows, more } = await pageRows(feed, view, before, ctx.principal.person, ctx, {
				session: session as SessionId, conversation, access,
			});
			if (before === undefined) {
				const inbox = view.docs["pi.inbox"] as { items: Queued[] } | undefined;
				rows.push(...tail(live, inbox?.items ?? [], ctx.principal.person));
			}
			return {
				kind: "view", working: live?.run !== undefined, ...(access && { inbox: access }),
				...await boundedPage(rows, more, feed, ctx),
				...(model && { model }),
			};
		} finally {
			ref.release();
		}
	} finally {
		agent.release();
	}
}
