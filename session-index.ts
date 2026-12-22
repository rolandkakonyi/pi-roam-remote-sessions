import {
	type Ctx,
	type PiRoamPrincipal,
	SelectionList,
	type SelectionRow,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { remoteSessions } from "./plugin.ts";
import type { SidebarGroups } from "./sidebar.ts";

export const SidebarRows = remoteSessions.selection("sidebar-rows", {
	kinds: [Project, SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

function statusOf({ attention, summary, marks }: SelectionRow) {
	if (attention !== "none") return attention;
	if (summary?.run === "stopped") return "stopped";
	const read = marks[ReadAt.name];
	const answered = summary?.answeredAt;
	return typeof read === "number" && typeof answered === "number" && read < answered ? "unread" : "idle";
}

// A project may follow its most recently touched session. Use IDs, not user-editable names.
function groupRows(rows: readonly SelectionRow[], root: WorkspaceId): SidebarGroups {
	const groups = new Map<string, SidebarGroups[number]>();
	groups.set(root, { id: root, name: "Global", sessions: [] });
	for (const { row, kind, name } of rows) {
		if (kind === Project.name) groups.set(row, { id: row, name, sessions: [] });
	}
	for (const row of rows) {
		if (row.kind !== SessionWorkspace.name) continue;
		const group = groups.get(row.parent) ?? groups.get(root)!;
		group.sessions.push({ id: row.row, name: row.name, status: statusOf(row) });
	}
	return [...groups.values()];
}

// Read as the paired person so visibility and unread marks match their native sidebar.
export async function sessionIndex(ctx: Ctx<PiRoamPrincipal>, root: WorkspaceId): Promise<SidebarGroups> {
	const list = await ctx.get(SelectionList, {
		workspace: root,
		screen: remoteSessions.id("sidebar"),
		selection: SidebarRows.name,
	});
	try {
		const watch = await list.list.watch(ctx);
		watch.start(async () => {});
		try {
			while (watch.value.moreAfter) await list.more(ctx);
			return groupRows(watch.value.rows, root);
		} finally {
			await watch.stop();
		}
	} finally {
		list.release();
	}
}
