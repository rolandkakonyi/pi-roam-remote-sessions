import { Button, CodeSnippet, CopyButton, IconButton } from "@earendil-works/elanor-react";
import { lastName } from "@earendil-works/pi-roam/v1";
import { FILES_PAGE } from "@earendil-works/pi-roam/v1/files";
import {
	ArrowUpwardIcon, ChevronRightIcon, DescriptionIcon, ErrorLine, FolderIcon, LinkIcon, RefreshIcon, RowNote,
} from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, useEffect, useState } from "react";
import type { FilesAction, FilesResult } from "./files-protocol.ts";
import type { PaneProps } from "./panes.tsx";

const row: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const quiet: CSSProperties = { color: "var(--semantic-color-text-secondary)", font: "var(--semantic-typography-ui-secondary)" };
const label: CSSProperties = { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "start" };

function bytes(size: number) {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KiB`;
	return `${(size / (1024 * 1024)).toFixed(1)} MiB`;
}

function Preview({ file }: { file: Extract<FilesResult, { size: number }> }) {
	const [broken, setBroken] = useState(false);
	if (file.kind === "unsupported") return <p>Preview supports UTF-8 text up to 1 MiB and raster images up to 6 MiB.</p>;
	if (file.kind === "image") {
		if (broken) return <p>Unable to display this image.</p>;
		return <img data-remote-file-preview="" alt={lastName(file.path)} src={`data:${file.mimeType};base64,${file.data}`}
			style={{ display: "block", maxWidth: "100%", marginInline: "auto" }} onError={() => setBroken(true)} />;
	}
	if (!file.text) return <p>Empty file</p>;
	return <CodeSnippet data-remote-file-preview="" actions={<CopyButton value={file.text} />}>{file.text}</CodeSnippet>;
}

export function FilesPane({ session, call, openChanges }: PaneProps) {
	const [trail, setTrail] = useState<FilesAction[]>([{ path: "" }]);
	const [result, setResult] = useState<FilesResult>();
	const action = trail.at(-1)!;
	const { path, offset = 0 } = action;
	useEffect(() => {
		let active = true;
		async function load() {
			const answer = await call({ op: "files", session, action }).catch(() => undefined);
			if (active) setResult(answer?.kind === "files" ? answer.result : { kind: "unavailable" });
		}
		void load();
		return () => { active = false; };
	}, [session, call, action]);

	function visit(next: FilesAction[]) {
		setResult(undefined);
		setTrail(next);
	}
	const parent = trail.slice(0, -1);
	const page = (offset: number) => visit([...parent, { path, offset }]);
	const file = result && "size" in result ? result : undefined;
	const folder = result?.kind === "directory" ? result : undefined;
	const title = path || (folder && lastName(folder.path)) || "Working folder";
	return <div data-remote-files="" style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1, padding: 8 }}>
		<div style={{ ...row, paddingBlockEnd: 6 }}>
			<IconButton aria-label="Up one level" title="Up one level" disabled={!path} onClick={() => visit(parent)}>
				<ArrowUpwardIcon />
			</IconButton>
			<span style={label} title={file?.path ?? folder?.path ?? title}>{title}</span>
			{file && <>
				<span style={quiet}>{bytes(file.size)}</span>
				<Button hierarchy="secondary" density="compact" onClick={() => openChanges(file.path)}>Open diff</Button>
			</>}
			<IconButton aria-label="Refresh files" title="Refresh files" disabled={!result} onClick={() => page(offset)}>
				<RefreshIcon />
			</IconButton>
		</div>
		<div key={`${offset}:${path}`} style={{ overflow: "auto", flex: 1 }} aria-busy={!result}>
			{!result && <p role="status" style={quiet}>Loading…</p>}
			{result?.kind === "unavailable" && <ErrorLine text="Cannot open this path. Check file access and whether it exists inside the working folder." />}
			{file && <Preview file={file} />}
			{folder && !folder.entries.length && <RowNote>{offset ? "No more entries" : "Empty folder"}</RowNote>}
			{folder?.entries.map(({ name, size, kind }) => (
				<Button key={name} title={name} aria-label={name} hierarchy="tertiary" density="compact"
					style={{ width: "100%", justifyContent: "start" }}
					iconStart={kind === "directory" ? <FolderIcon /> : kind === "symlink" ? <LinkIcon /> : <DescriptionIcon />}
					iconEnd={kind === "directory" && <ChevronRightIcon />}
					onClick={() => visit([...trail, { path: path ? `${path}/${name}` : name }])}>
					<span style={label}>{name}</span>
					{kind === "file" && <span style={quiet}>{bytes(size)}</span>}
				</Button>
			))}
		</div>
		{folder && (offset > 0 || folder.count > FILES_PAGE) && <div style={{ ...row, justifyContent: "space-between" }}>
			<Button hierarchy="tertiary" density="compact" disabled={!offset} onClick={() => page(offset - FILES_PAGE)}>Previous</Button>
			{folder.entries.length > 0 && <span style={quiet}>{offset + 1}–{offset + folder.entries.length} of {folder.count}</span>}
			<Button hierarchy="tertiary" density="compact" disabled={offset + FILES_PAGE >= folder.count}
				onClick={() => page(offset + FILES_PAGE)}>Next</Button>
		</div>}
	</div>;
}
