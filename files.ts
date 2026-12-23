import {
	appendedPath, BACKGROUND_CONTEXT, type Ctx, isFullPath, pathBelow, type PiRoamPrincipal, type SessionId,
} from "@earendil-works/pi-roam/v1";
import { Files, FILES_PAGE, FILES_TEXT_MAX } from "@earendil-works/pi-roam/v1/files";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { type MachineKeep, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import type { FilesAction, FilesResult } from "./files-protocol.ts";
import { rasterType } from "./image.ts";
import { sessionLocation } from "./session-files.ts";

type Context = Ctx<PiRoamPrincipal>;
const unavailable = { kind: "unavailable" } as const;

function preview(path: string, bytes: Buffer): FilesResult {
	const size = bytes.length;
	const mimeType = rasterType(bytes);
	if (mimeType) return { kind: "image", path, size, mimeType, data: bytes.toString("base64") };
	if (size <= FILES_TEXT_MAX && !bytes.includes(0)) {
		try {
			return { kind: "text", path, size, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
		} catch {
			// Not UTF-8. Never substitute arbitrary binary data into a text preview.
		}
	}
	return { kind: "unsupported", path, size };
}

export async function handleFiles(
	ctx: Context, server: Context, machines: MachineKeep, session: SessionId, { path, offset = 0 }: FilesAction,
): Promise<FilesResult> {
	if (ctx.principal?.kind !== "person" || isFullPath(path) || /[\\\0]/.test(path)) return unavailable;
	if (path && path.split("/").some((name) => !name || name === "." || name === "..")) return unavailable;
	try {
		const { machine, folder } = await sessionLocation(ctx, server, session);
		const full = appendedPath(folder, path);
		if (!full) return unavailable;
		// Files checks the person's reach and resolves links. Even Use on the whole machine
		// must not extend this grant beyond the main conversation's placed folder.
		const files = await ctx.get(Files, { workspace: session, machine });
		const { path: real, kind, size } = await files.info({ path: full }, ctx);
		if (!pathBelow(folder, real)) return unavailable;
		const host = await reachMachine(await server.get(Things, {}), machines, session, machine, server);
		if (!host) return unavailable;
		if (kind === "directory") {
			const listed = await host.env.listDir(real, ctx);
			if (!listed.ok) return unavailable;
			const rows = listed.value.sort((a, b) =>
				Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
			const entries = rows.slice(offset, offset + FILES_PAGE).map(({ name, kind, size }) => ({ name, kind, size }));
			return { kind: "directory", path: real, entries, count: rows.length };
		}
		if (kind !== "file") return unavailable;
		if (size > 6 * 1024 * 1024) return { kind: "unsupported", path: real, size };
		const opened = await host.env.openBinaryReader(real, { noFollow: true }, ctx);
		if (!opened.ok) return unavailable;
		try {
			const read = await opened.value.read(0, size + 1, ctx);
			if (!read.ok || read.value.length !== size) return unavailable;
			return preview(real, Buffer.from(read.value));
		} finally {
			await opened.value.close(BACKGROUND_CONTEXT);
		}
	} catch {
		// A missing entry, a broken link and an inaccessible target all look the same.
		return unavailable;
	}
}
