import { type Ctx, pathBelow, type PiRoamPrincipal, type SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineKeep } from "@earendil-works/pi-roam/v1/server/environments";
import { Vcs } from "@earendil-works/pi-roam/v1/vcs";
import { type ChangesAction, type ChangesResult, patchLines } from "./changes-protocol.ts";
import { sessionLocation } from "./session-files.ts";

type Context = Ctx<PiRoamPrincipal>;

export async function handleChanges(
	ctx: Context, server: Context, _machines: MachineKeep, session: SessionId, action: ChangesAction,
): Promise<ChangesResult> {
	try {
		const result = await review(ctx, server, session, action);
		// Native limits count files and raw patch bytes, not escaped JSON on the wire.
		if (Buffer.byteLength(JSON.stringify(result)) > 11 * 1024 * 1024) return { kind: "error", reason: "large" };
		return result;
	} catch {
		return { kind: "error", reason: "unavailable" };
	}
}

async function review(ctx: Context, server: Context, session: SessionId, action: ChangesAction): Promise<ChangesResult> {
	const person = ctx.principal;
	if (person?.kind !== "person") return { kind: "error", reason: "unavailable" };
	const at = await sessionLocation(ctx, server, session);
	const vcs = await ctx.get(Vcs, { session });
	try {
		const read = await vcs.stack({ at }, ctx);
		if (read.kind === "none") return { kind: "error", reason: "repository" };
		const { root, branch, revisions } = read.stack;
		const working = revisions.find((item) => item.kind === "working");
		const missing = { kind: "error", reason: "missing" } as const;
		if (!working) return action.kind === "list"
			? { kind: "list", root, branch, changes: { files: [], folders: [], cut: false } }
			: missing;
		const range = { from: working.revision, to: working.revision };
		const target = action.kind === "list" ? action.folder : pathBelow(root, action.path)?.join("/");
		if (action.kind !== "list" && !target) return missing;

		// Follow only folders offered by the backend. A peer can select a change, not supply a pathspec or range.
		let changes = await vcs.files({ at, range }, ctx);
		let folder: string | undefined;
		while (target && target !== folder) {
			const group = changes.folders.find(({ path }) => target === path || target.startsWith(`${path}/`));
			if (!group || group.path.length <= (folder?.length ?? 0)) break;
			folder = group.path;
			changes = await vcs.files({ at, range, folder }, ctx);
		}
		if (action.kind === "list") return target === folder ? { kind: "list", root, branch, changes } : missing;
		const file = changes.files.find(({ path }) => path === target);
		if (!file) return missing;
		const { path, previous } = file;
		const patch = await vcs.patch({ at, range, path, previous }, ctx);
		if (action.kind === "draft") {
			const { side, line, quote } = action.point;
			const body = action.body.trim();
			if (!body) return { kind: "error", reason: "unavailable" };
			for (const { point } of patchLines(patch.text)) {
				if (point?.side !== side || point.line !== line || point.quote !== quote) continue;
				await vcs.comment({ at, body, anchor: { path, side, line, endLine: line, quote: [quote], range } }, ctx);
				return { kind: "saved", note: { author: person.name, body, state: "draft", side, line } };
			}
			return { kind: "error", reason: "stale" };
		}
		const comments = (await vcs.list({}, ctx)).filter(({ anchor, state, author }) =>
			anchor.machine === at.machine && anchor.root === root && anchor.path === path &&
			(state !== "draft" || (author.kind === "person" && author.person === person.person)));
		const notes = comments.slice(-100).map(({ authorName, body, state, anchor }) => ({
			author: authorName || "Agent", body, state, side: anchor.side, line: anchor.line,
		}));
		return { kind: "patch", file, patch, notes, more: comments.length > notes.length };
	} finally {
		vcs.release();
	}
}
