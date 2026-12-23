import {
	BACKGROUND_CONTEXT, type Ctx, lastName, type PiRoamPrincipal, resolvedPath, type SessionId, until,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import { getAgent } from "./read-view.ts";

type Context = Ctx<PiRoamPrincipal>;

async function locationOf(
	ctx: Context, server: Context, agent: Awaited<ReturnType<typeof getAgent>>, conversation: ConversationKey,
) {
	const settings = await until(agent.settings, () => true, ctx);
	const override = settings.rows.find((row) => row.conversation === conversation)?.location;
	const chosen = override === undefined ? agent.location.value : override;
	const machine = chosen?.machine ?? (await server.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
	if (!machine) throw new Error("Machine unavailable.");
	return { machine, folder: chosen?.folder };
}

// Always use the current main conversation on the originating Pi, never a peer-provided machine or folder.
export async function sessionLocation(ctx: Context, server: Context, session: SessionId) {
	const agent = await getAgent(ctx, session);
	try {
		const conversation = (await until(agent.main, (key) => key !== null, ctx))!;
		const { machine, folder } = await locationOf(ctx, server, agent, conversation);
		if (folder) return { machine, folder };
		const files = await ctx.get(Files, { workspace: session, machine });
		const home = await until(files.home, () => true, ctx);
		if (home.kind !== "found") throw new Error("Home folder unavailable.");
		return { machine, folder: home.home };
	} finally {
		agent.release();
	}
}

export async function sessionFiles(
	ctx: Context, server: Context, machines: MachineKeep, session: SessionId,
	agent: Awaited<ReturnType<typeof getAgent>>, conversation: ConversationKey,
) {
	if (ctx.principal?.kind !== "person") return;
	const { machine, folder: chosen } = await locationOf(ctx, server, agent, conversation);
	const things = await server.get(Things, {});
	const access = await placeReachNow(things, { workspace: session, machine }, callerOfPrincipal(ctx.principal), server);
	if (access.kind === "none") return;
	const host = await reachMachine(things, machines, session, machine, server);
	if (!host) return;
	const folder = chosen ?? host.home;

	return {
		async read(path: string, maxBytes: number) {
			const full = resolvedPath(folder, path);
			if (!full) return;
			const real = await reachablePath(host, access, session, full, server);
			const opened = await host.env.openBinaryReader(real, { noFollow: true }, server);
			if (!opened.ok) return;
			const reader = opened.value;
			try {
				const info = await reader.info(server);
				if (!info.ok || info.value.size > maxBytes) return;
				const result = await reader.read(0, info.value.size, server);
				if (result.ok) return { filename: lastName(full), real, bytes: Buffer.from(result.value) };
			} finally {
				await reader.close(BACKGROUND_CONTEXT);
			}
		},
	};
}
