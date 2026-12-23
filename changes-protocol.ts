import { arr, bool, FolderPath, int, lit, obj, oneOf, opt, type Static, str, TypedPath, union } from "@earendil-works/pi-roam/v1";
import { ChangedFile, ChangedFiles, CommentBody, CommentState, FilePatch, RepoPath, Side } from "@earendil-works/pi-roam/v1/vcs";

const Point = obj({ side: Side, line: int({ min: 1 }), quote: str({ max: 4000 }) });
export type Point = Static<typeof Point>;

export const ChangesAction = union([
	obj({ kind: lit("list"), folder: opt(RepoPath) }),
	obj({ kind: lit("patch"), path: TypedPath }),
	obj({ kind: lit("draft"), path: TypedPath, point: Point, body: CommentBody }),
]);
export type ChangesAction = Static<typeof ChangesAction>;

const Note = obj({ author: str(), body: CommentBody, state: CommentState, side: Side, line: int({ min: 1 }) });
export const ChangesResult = union([
	obj({ kind: lit("list"), root: FolderPath, branch: str(), changes: ChangedFiles }),
	obj({ kind: lit("patch"), file: ChangedFile, patch: FilePatch, notes: arr(Note, { max: 100 }), more: bool() }),
	obj({ kind: lit("saved"), note: Note }),
	obj({ kind: lit("error"), reason: oneOf("repository", "unavailable", "missing", "stale", "large") }),
]);
export type ChangesResult = Static<typeof ChangesResult>;

// Only hunk lines have anchors. Keep the diff marker out of the quote and leave CRs in the source text.
export function* patchLines(text: string) {
	let old = 0;
	let next = 0;
	for (const raw of text.split("\n")) {
		const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
		let point: Point | undefined;
		if (header) {
			old = Number(header[1]);
			next = Number(header[2]);
		} else if (raw.startsWith("diff --git ")) {
			old = next = 0;
		} else if (raw.startsWith("-") && old) {
			point = { side: "old", line: old++, quote: raw.slice(1) };
		} else if ((raw.startsWith("+") || raw.startsWith(" ")) && next) {
			point = { side: "new", line: next++, quote: raw.slice(1) };
			if (raw.startsWith(" ")) old++;
		}
		yield { raw, point };
	}
}
