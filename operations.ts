import {
	type Ctx,
	idOf,
	isChordError,
	mayMake,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	type Reference,
	RequestInbox,
	type SessionId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { listOffers } from "@earendil-works/pi-roam/v1/server/providers";
import {
	AgentConversation, ROOT_MAIN, SAID_MAX, SessionControl, SessionDefaultsKind, SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { handleChanges } from "./changes.ts";
import { handleFiles } from "./files.ts";
import { imageParts } from "./image.ts";
import { preview } from "./previews.ts";
import { inboxPage, respond } from "./requests.ts";
import type { Command, InboxAccess, Reply } from "./protocol.ts";
import { getAgent, readView } from "./read-view.ts";
import { sessionIndex, setPinned } from "./session-index.ts";
import type { Shells } from "./terminal.ts";

type Context = Ctx<PiRoamPrincipal>;
type Agent = { name: string; session: string };

// Like Coding's start composer, read only the nearest visible defaults as the person, not as the server.
async function readableDefaults(ctx: Context, workspace: WorkspaceId) {
	try {
		const things = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "" });
		const listed = await things.list.watch(ctx);
		const nearest = listed.value.rows.findLast((row) => !row.hidden);
		await listed.stop();
		const thing = nearest && idOf(SessionDefaultsKind, nearest);
		if (thing) return (await ctx.get(SessionDefaultsKind.contract, { workspace, thing })).defaults?.value;
	} catch (error) {
		if (!isChordError(error, "forbidden")) throw error;
	}
}

function sessionMaker(place: Reference<typeof Workspace>) {
	if (!place.makeWorkspace || !place.makes || !mayMake(place.makes.value, SessionWorkspace)) {
		throw new Error("Cannot create a session here.");
	}
	return place.makeWorkspace;
}

async function models(ctx: Context, server: Context, id: string): Promise<Reply> {
	const place = await ctx.get(Workspace, { workspace: id as WorkspaceId });
	const { workspace, present, kind } = place.info.value;
	if (!present) throw new Error("Workspace unavailable.");
	const agents = kind === SessionWorkspace.name ? "own" : "new";
	if (agents === "own") (await getAgent(ctx, workspace)).release();
	else sessionMaker(place);
	// Only the server and worker may call list. It returns what these agents can use, not all providers.
	const offered = await server.get(SessionModels, { workspace, agents });
	await until(offered.complete, (complete) => complete, server);
	const models = await offered.list!({}, server);
	if (agents === "own") return { kind: "models", models };
	const preset = (await readableDefaults(ctx, workspace))?.model;
	const provider = models.find((row) => row.provider === preset?.provider);
	if (preset && provider?.models.some((m) => m.model === preset.model)) {
		return { kind: "models", models, defaultModel: preset };
	}
	// Coding's firstOffered: providers are nearest last.
	const first = models.findLast((row) => row.models.length > 0);
	if (!first) return { kind: "models", models };
	return {
		kind: "models", models,
		defaultModel: { provider: first.provider, model: first.models[0]!.model, thinking: "medium" },
	};
}

function messageParts({ text, images = [] }: Extract<Command, { op: "send" | "start" }>) {
	const parts = [text, ...imageParts(images).flatMap((image) => ["\n", image])];
	// Native submit counts each mention as @label. Reject invalid drafts before making a session.
	const length = parts.reduce((n, part) => n + (typeof part === "string" ? part.length : 1 + part.label.length), 0);
	if (length > SAID_MAX || (!text.trim() && !images.length)) throw new Error("Invalid message length.");
	return parts;
}

async function start(ctx: Context, command: Extract<Command, { op: "start" }>, server: Context): Promise<Reply> {
	const parts = messageParts(command);
	const place = await ctx.get(Workspace, { workspace: command.workspace as WorkspaceId });
	const make = sessionMaker(place);
	const { workspace } = place.info.value;
	const offered = await server.get(SessionModels, { workspace, agents: "new" });
	if (!(await listOffers(offered, command.model, server))) throw new Error("Model unavailable.");
	const defaults = await readableDefaults(ctx, workspace);
	// Leave the location and any stricter privacy to the originating Pi's make-time defaults.
	const { workspace: session } = await make({
		kind: SessionWorkspace.name, name: "Session",
		input: { model: command.model, nameFromFirstMessage: true, ...(defaults?.shared === false && { shared: false }) },
	}, ctx);
	try {
		const chat = await ctx.get(AgentConversation, { session: session as SessionId, conversation: ROOT_MAIN });
		if (!chat.submit) throw new Error("Cannot send to this session.");
		await chat.submit({ parts, requestId: command.requestId, whenBusy: "followUp" }, ctx);
		return { kind: "created", session };
	} catch {
		// The make committed. Keep the draft in this session rather than inviting a second make.
		return { kind: "created", session, unsent: true };
	}
}

async function conversationCommand(
	ctx: Context,
	command: Extract<Command, { op: "send" | "stop" | "model" }>,
	server: Context,
	author?: Agent,
): Promise<void> {
	const session = command.session as SessionId;
	const agent = await getAgent(ctx, session);
	try {
		const conversation = (await until(agent.main, (key) => key !== null, ctx))!;
		if (command.op === "model") {
			if (!agent.setModel) throw new Error("Cannot configure this session.");
			await agent.setModel({ conversation, model: command.model }, ctx);
			return;
		}
		const chat = await ctx.get(AgentConversation, { session, conversation });
		if (command.op === "stop") {
			if (!chat.abort) throw new Error("Cannot stop this session.");
			await chat.abort(ctx);
			return;
		}
		if (!chat.submit) throw new Error("Cannot send to this session.");
		const { requestId, whenBusy = "followUp", text, images = [] } = command;
		if (author) {
			if (images.length) throw new Error("Agents can only send text.");
			// Check the person's Send above, but never submit the other Pi's agent's words as that person.
			const control = await server.get(SessionControl, { session });
			await control.send({
				conversation, text, requestId, whenBusy,
				author: { kind: "agent", session: `remote:${author.session}` as SessionId, name: `Remote agent: ${author.name}` },
			}, server);
			return;
		}
		await chat.submit({ parts: messageParts(command), requestId, whenBusy }, ctx);
	} finally {
		agent.release();
	}
}

export async function execute(
	ctx: Context, command: Command, server: Context, agent?: Agent, inbox?: InboxAccess,
	resources?: { machines: MachineKeep; shells: Shells; grant: { id: string; files: boolean; terminal: boolean } },
): Promise<Reply> {
	const access = agent ? undefined : inbox;
	const available = agent ? undefined : resources;
	switch (command.op) {
		case "index": {
			const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			const groups = await sessionIndex(ctx, root.info.value.workspace);
			if (!access) return { kind: "index", groups };
			const waiting = await (await ctx.get(RequestInbox, {})).count({}, ctx);
			return { kind: "index", groups, waiting };
		}
		case "pin":
			if (agent) throw new Error("Only people can pin sessions.");
			await setPinned(ctx, command.session, command.pinned);
			break;
		case "files":
		case "changes": {
			if (!available?.grant.files) throw new Error("Files and Changes are disabled.");
			const session = command.session as SessionId;
			return command.op === "files"
				? { kind: "files", result: await handleFiles(ctx, server, available.machines, session, command.action) }
				: { kind: "changes", result: await handleChanges(ctx, server, available.machines, session, command.action) };
		}
		case "terminal": {
			if (!available?.grant.terminal) throw new Error("Terminal is disabled.");
			const { grant, shells, machines } = available;
			const result = await shells.handle(ctx, server, machines, grant.id, command.session as SessionId, command.action);
			return { kind: "terminal", result };
		}
		case "preview":
			if (!available) throw new Error("Image previews unavailable.");
			return preview(ctx, server, available.machines, command);
		case "inbox":
			if (!access) throw new Error("Inbox access is disabled.");
			return inboxPage(ctx, access, command.after);
		case "answer":
		case "decline":
		case "elevation":
			if (!access) throw new Error("Inbox access is disabled.");
			await respond(ctx, access, command);
			break;
		case "models":
			if (agent || ctx.principal?.kind !== "person") throw new Error("Only people can list models.");
			return models(ctx, server, command.workspace);
		case "start":
			if (agent || ctx.principal?.kind !== "person") throw new Error("Only people can start sessions.");
			return start(ctx, command, server);
		case "create": {
			const place = await ctx.get(Workspace, { workspace: command.workspace as WorkspaceId });
			if (!place.makeWorkspace) throw new Error("Cannot create a session here.");
			const input = command.model ? { model: command.model } : {};
			const { workspace } = await place.makeWorkspace({ kind: SessionWorkspace.name, name: command.name, input }, ctx);
			return { kind: "created", session: workspace };
		}
		case "view": {
			const view = await readView(ctx, command.session, command.before, access);
			if (available) {
				const { files, terminal } = available.grant;
				view.panes = { files, terminal };
			}
			return view;
		}
		case "send":
		case "stop":
		case "model":
			await conversationCommand(ctx, command, server, agent);
			break;
		case "rename":
		case "archive": {
			const place = await ctx.get(Workspace, { workspace: command.session as WorkspaceId });
			const { workspace, parent, kind, present } = place.info.value;
			if (!present || kind !== SessionWorkspace.name || !parent) throw new Error("Session unavailable.");
			if (command.op === "rename") {
				if (!place.setName) throw new Error("Cannot rename this session.");
				await place.setName({ name: command.name }, ctx);
			} else {
				const above = await ctx.get(Workspace, { workspace: parent });
				if (!above.archiveWorkspace) throw new Error("Cannot archive this session.");
				await above.archiveWorkspace({ workspace, archived: true }, ctx);
				available?.shells.archive(workspace);
			}
			break;
		}
	}
	return { kind: "ok" };
}
