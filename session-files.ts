import {
	BACKGROUND_CONTEXT, type Ctx, lastName, type PiRoamPrincipal, resolvedPath, type SessionId, until,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeReachNow, reachablePath } from "@earendil-works/pi-roam/v1/server/files";
import type { getAgent } from "./read-view.ts";

type Context = Ctx<PiRoamPrincipal>;

// Resolve the main conversation's location and the granting person's current reach on the originating Pi.
export async function sessionFiles(
	ctx: Context, server: Context, machines: MachineKeep, session: SessionId,
	agent: Awaited<ReturnType<typeof getAgent>>, conversation: ConversationKey,
) {
	if (ctx.principal?.kind !== "person") return;
	const settings = await until(agent.settings, () => true, ctx);
	const override = settings.rows.find((row) => row.conversation === conversation)?.location;
	const chosen = override === undefined ? agent.location.value : override;
	const machine = chosen?.machine ?? (await server.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
	if (!machine) return;
	const things = await server.get(Things, {});
	const access = await placeReachNow(things, { workspace: session, machine }, callerOfPrincipal(ctx.principal), server);
	if (access.kind === "none") return;
	const host = await reachMachine(things, machines, session, machine, server);
	if (!host) return;
	const folder = chosen?.folder ?? host.home;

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
