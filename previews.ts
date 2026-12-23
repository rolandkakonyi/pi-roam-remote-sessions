import { type Ctx, type PiRoamPrincipal, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { Marked } from "@earendil-works/pi-roam/v1/server";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { rasterType } from "./image.ts";
import { type Command, type Reply, raster } from "./protocol.ts";
import { getAgent, words } from "./read-view.ts";
import { sessionFiles } from "./session-files.ts";

type Context = Ctx<PiRoamPrincipal>;
const markdown = new Marked();

export function references(text: string) {
	const paths = new Map<string, string>();
	markdown.walkTokens(markdown.lexer(text), (token) => {
		if (token.type !== "image" && token.type !== "codespan") return;
		const image = token.type === "image";
		let path: string;
		try {
			path = image ? decodeURIComponent(token.href) : token.text;
		} catch {
			return;
		}
		if (!raster.test(path) || /^(?:[a-z][\w+.-]*:|[/\\]{2})|[\x00-\x1f]/i.test(path)) return;
		if (!image && !path.startsWith("/") && /\s/.test(path)) return;
		if (image || !paths.has(path)) paths.set(path, image ? token.text : "");
	});
	return [...paths].slice(0, 8);
}

// The peer supplies only a committed entry and an ordinal, never a path, machine or URL.
export async function preview(
	ctx: Context, server: Context, machines: MachineKeep, command: Extract<Command, { op: "preview" }>,
): Promise<Reply> {
	const session = command.session as SessionId;
	const agent = await getAgent(ctx, session);
	const conversation = (await until(agent.main, (key) => key !== null, ctx))!;
	const chat = await ctx.get(AgentConversation, { session, conversation });
	if (!chat.entries) throw new Error("Session unavailable.");
	const id = command.entry as EntryRecord["id"];
	const { items } = await chat.entries({ minEntry: id, maxEntry: id, limit: 1 }, ctx);
	const entry = items[0] as EntryRecord | undefined;
	const message = entry?.model?.[0];
	if (entry?.id !== command.entry || entry.kind !== "pi.assistant" || message?.role !== "assistant") {
		return { kind: "preview" };
	}
	const paths = references(words(message.content));
	const ref = paths[command.index];
	if (!ref) return { kind: "preview" };
	const [path, alt] = ref;
	const result: Extract<Reply, { kind: "preview" }> = { kind: "preview" };
	if (command.index + 1 < paths.length) result.next = command.index + 1;
	try {
		const files = await sessionFiles(ctx, server, machines, session, agent, conversation);
		const file = await files?.read(path, 6 * 1024 * 1024);
		if (file && raster.test(file.real)) {
			const { filename, bytes } = file;
			const mimeType = rasterType(bytes);
			if (mimeType) result.picture = { filename, alt: alt || filename, data: bytes.toString("base64"), mimeType };
		}
	} catch {
		// Inaccessible or missing files must not hide later pictures or expose machine errors.
	}
	return result;
}
