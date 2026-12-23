import {
	type Ctx,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	RequestInbox,
	type SessionId,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { AgentConversation, SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { imageParts } from "./image.ts";
import { preview } from "./previews.ts";
import { inboxPage, respond } from "./requests.ts";
import type { Command, InboxAccess, Reply } from "./protocol.ts";
import { getAgent, readView } from "./read-view.ts";
import { sessionIndex } from "./session-index.ts";

type Context = Ctx<PiRoamPrincipal>;
type Agent = { name: string; session: string };

async function models(ctx: Context, server: Context, id: string): Promise<Reply> {
	const { workspace, present, kind } = (await ctx.get(Workspace, { workspace: id as WorkspaceId })).info.value;
	if (!present) throw new Error("Workspace unavailable.");
	const agents = kind === SessionWorkspace.name ? "own" : "new";
	if (agents === "own") (await getAgent(ctx, workspace)).release();
	// Only the server and worker may call list. It returns what these agents can use, not all providers.
	const offered = await server.get(SessionModels, { workspace, agents });
	await until(offered.complete, (complete) => complete, server);
	return { kind: "models", models: await offered.list!({}, server) };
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
		const parts = [text, ...imageParts(images).flatMap((image) => ["\n", image])];
		await chat.submit({ parts, requestId, whenBusy }, ctx);
	} finally {
		agent.release();
	}
}

export async function execute(
	ctx: Context, command: Command, server: Context, agent?: Agent, inbox?: InboxAccess, machines?: MachineKeep,
): Promise<Reply> {
	const access = agent ? undefined : inbox;
	switch (command.op) {
		case "index": {
			const root = await ctx.get(Workspace, { workspace: PI_WORKSPACE });
			const groups = await sessionIndex(ctx, root.info.value.workspace);
			if (!access) return { kind: "index", groups };
			const waiting = await (await ctx.get(RequestInbox, {})).count({}, ctx);
			return { kind: "index", groups, waiting };
		}
		case "preview":
			if (agent || !machines) throw new Error("Image previews unavailable.");
			return preview(ctx, server, machines, command);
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
			return models(ctx, server, command.workspace);
		case "create": {
			const place = await ctx.get(Workspace, { workspace: command.workspace as WorkspaceId });
			if (!place.makeWorkspace) throw new Error("Cannot create a session here.");
			const input = command.model ? { model: command.model } : {};
			const { workspace } = await place.makeWorkspace({ kind: SessionWorkspace.name, name: command.name, input }, ctx);
			return { kind: "created", session: workspace };
		}
		case "view":
			return readView(ctx, command.session, command.before, access);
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
			}
			break;
		}
	}
	return { kind: "ok" };
}
