import { Button, IconButton, TextArea } from "@earendil-works/elanor-react";
import { appendedPath } from "@earendil-works/pi-roam/v1";
import { type ChangedFile, COMMENT_MAX } from "@earendil-works/pi-roam/v1/vcs";
import { ErrorLine, RefreshIcon, RowNote } from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { type ChangesAction, type ChangesResult, patchLines, type Point } from "./changes-protocol.ts";
import type { PaneProps } from "./panes.tsx";

type Page = Exclude<ChangesAction, { kind: "draft" }>;
type List = Extract<ChangesResult, { kind: "list" }>;
type Patch = Extract<ChangesResult, { kind: "patch" }>;
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 8, minWidth: 0 };
const fill: CSSProperties = { flex: 1, minWidth: 0, minHeight: 0, overflow: "auto" };
const label: CSSProperties = { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "start" };
const muted: CSSProperties = { color: "var(--semantic-color-text-secondary)", font: "var(--semantic-typography-ui-secondary)" };
const errors = {
	repository: "This session’s folder is not in a repository.",
	unavailable: "Could not read changes. Check sharing, machine access and version control on the other Pi.",
	missing: "This path is not in the current working changes.",
	stale: "The selected line changed. Copy your comment and refresh the diff.",
	large: "These changes are too large to display remotely.",
};

export function ChangesPane(props: PaneProps) {
	return <Browser key={JSON.stringify([props.peer.id, props.session, props.path])} {...props} />;
}

function Browser({ session, call, path, peer }: PaneProps) {
	const [page, setPage] = useState<Page>(path ? { kind: "patch", path } : { kind: "list" });
	const [result, setResult] = useState<ChangesResult>();
	const [point, setPoint] = useState<Point>();
	const [saved, setSaved] = useState(false);
	function browse(next: Page) {
		setResult(undefined);
		setSaved(false);
		setPage(next);
	}
	useEffect(() => {
		let active = true;
		void call({ op: "changes", session, action: page }).catch(() => undefined).then((reply) => {
			if (active) setResult(reply?.kind === "changes" ? reply.result : { kind: "error", reason: "unavailable" });
		});
		return () => { active = false; };
	}, [page, session, call]);
	async function save(body: string) {
		if (page.kind !== "patch" || result?.kind !== "patch" || !point) return errors.stale;
		const action: ChangesAction = { kind: "draft", point, body, path: page.path };
		const reply = await call({ op: "changes", session, action }).catch(() => undefined);
		const answer = reply?.kind === "changes" ? reply.result : undefined;
		if (answer?.kind === "error" && answer.reason === "stale") return errors.stale;
		if (answer?.kind !== "saved") return "Draft not confirmed. Check the original review before retrying.";
		setResult({ ...result, notes: [...result.notes, answer.note] });
		setSaved(true);
		setPoint(undefined);
	}
	const top = page.kind === "list" && !page.folder;
	return (
		<div data-remote-changes="" style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8,
			height: "100%", minHeight: 0, overflowWrap: "anywhere", boxSizing: "border-box" }}>
			<div style={row}>
				{top ? <strong style={label}>Uncommitted changes</strong> : (
					<Button hierarchy="tertiary" density="compact" disabled={!!point} onClick={() => browse({ kind: "list" })}>All changes</Button>
				)}
				{result?.kind === "list" && <span style={{ ...muted, ...label }} title={result.branch}>{result.branch || "Detached"}</span>}
				<IconButton aria-label="Refresh changes" title="Refresh changes" style={{ marginInlineStart: "auto" }}
					disabled={!result || !!point} onClick={() => browse({ ...page })}><RefreshIcon /></IconButton>
			</div>
			{!result && <output>Loading changes…</output>}
			{result?.kind === "error" && <ErrorLine text={errors[result.reason]} />}
			{result?.kind === "list" && <Files list={result} browse={browse} />}
			{result?.kind === "patch" && page.kind === "patch" && (
				<>
					<div style={row}><strong style={label} title={result.file.path}>{result.file.path}</strong><Stats file={result.file} /></div>
					{saved && <output style={muted}>Draft saved on {peer.name}. Not sent to the agent.</output>}
					<Diff result={result} disabled={!!point} choose={(next) => { setSaved(false); setPoint(next); }} />
					{point && <Draft point={point} peer={peer.name} cancel={() => setPoint(undefined)} save={save} />}
				</>
			)}
		</div>
	);
}

function Stats({ file }: { file: ChangedFile }) {
	return <span style={{ ...row, ...muted }}>
		{file.status}
		{file.binary ? " · binary" : <>
			<span style={{ color: "var(--semantic-color-text-positive)" }}>+{file.additions}</span>
			<span style={{ color: "var(--semantic-color-text-negative)" }}>−{file.deletions}</span>
		</>}
	</span>;
}

function Files({ list: { root, changes }, browse }: { list: List; browse: (page: Page) => void }) {
	const { files, folders, cut } = changes;
	return <div style={fill}>
		{!files.length && !folders.length && !cut && <RowNote>No uncommitted changes.</RowNote>}
		{folders.map(({ path, files }) => (
			<Button key={path} density="compact" style={{ width: "100%" }} hierarchy="tertiary" onClick={() => browse({ kind: "list", folder: path })}>
				<span style={label} title={path}>{path}/</span><span style={muted}>{files} files</span>
			</Button>
		))}
		{files.map((file) => (
			<Button key={file.path} density="compact" style={{ width: "100%" }} hierarchy="tertiary" aria-label={file.path}
				onClick={() => browse({ kind: "patch", path: appendedPath(root, file.path)! })}>
				<span style={label} title={file.path}>{file.path}</span><Stats file={file} />
			</Button>
		))}
		{cut && <RowNote>The remote list is truncated.</RowNote>}
	</div>;
}

function Diff({ result: { patch, notes, more, file }, disabled, choose }: { result: Patch; disabled: boolean; choose: (point: Point) => void }) {
	const [limit, setLimit] = useState(500);
	const lines = useMemo(() => {
		const visible = [];
		for (const line of patchLines(patch.text)) {
			visible.push(line);
			if (visible.length > limit) break;
		}
		return visible;
	}, [patch.text, limit]);
	return <div style={fill}>
		{!!notes.length && <details>
			<summary style={{ cursor: "pointer" }}>Review comments ({more ? "latest " : ""}{notes.length})</summary>
			{notes.map((note, i) => <div key={i} style={{ marginBlock: 8 }}>
				<div style={muted}>{note.author} · {note.state} · {note.side} line {note.line}</div>
				<div style={{ whiteSpace: "pre-wrap" }}>{note.body}</div>
			</div>)}
		</details>}
		{file.binary ? <RowNote>Binary file</RowNote> : !patch.text ? <RowNote>No text diff.</RowNote> : <>
			<RowNote>Select a line number to leave a review draft.</RowNote>
			<div data-remote-diff="" style={{ overflowX: "auto", marginBlock: 6 }}>
				<div style={{ minWidth: "100%", width: "max-content", font: "12px/1.65 ui-monospace, monospace", whiteSpace: "pre", tabSize: 4 }}>
					{lines.slice(0, limit).map(({ point, raw }, i) => {
						const tint = point && (raw[0] === "+" ? "positive" : raw[0] === "-" ? "negative" : undefined);
						return <div key={i} style={{ color: point ? undefined : muted.color,
							background: tint && `var(--semantic-color-background-fill-secondary-${tint})` }}>
							{point && <button type="button" aria-label={`Comment on ${point.side} line ${point.line}`}
								title={point.quote.length > 4000 ? "Line too long to quote" : "Leave a draft"}
								disabled={disabled || point.quote.length > 4000} onClick={() => choose(point)}
								style={{ font: "inherit", border: 0, background: "none", color: muted.color, cursor: "pointer", textAlign: "right", width: "8ch", padding: 0, marginRight: "1ch" }}>
								{point.line} ＋
							</button>}{raw}
						</div>;
					})}
				</div>
			</div>
			{lines.length > limit && <Button hierarchy="tertiary" onClick={() => setLimit(limit + 500)}>Show more lines</Button>}
		</>}
		{patch.cut && <RowNote>The remote diff is truncated.</RowNote>}
	</div>;
}

function Draft({ point, peer, cancel, save }: { point: Point; peer: string; cancel: () => void; save: (body: string) => Promise<string | undefined> }) {
	const [body, setBody] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	return <div style={{ display: "grid", gap: 6, maxHeight: "75%", overflow: "auto" }}>
		<RowNote>Draft on {peer} as its sharing owner · {point.side} line {point.line}. Not sent to the agent.</RowNote>
		<TextArea autoFocus aria-label="Review comment" value={body} onValueChange={setBody} disabled={pending} rows={3} maxLength={COMMENT_MAX} />
		{error && <ErrorLine text={error} />}
		<div style={row}>
			<Button disabled={pending || !body.trim()} onClick={async () => {
				setPending(true);
				setError(await save(body.trim()));
				setPending(false);
			}}>Save draft</Button>
			<Button hierarchy="tertiary" disabled={pending} onClick={cancel}>Cancel</Button>
		</div>
	</div>;
}
