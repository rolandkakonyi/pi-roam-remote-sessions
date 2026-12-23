import { CodeBlock, imageLinks, Markdown, type MarkdownComponents } from "@earendil-works/elanor-markdown/react";
import { Button, Card, Composer, ImageGrid, ImageViewer, type ImageViewerItem, Input, Message } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, KeyboardArrowDownIcon, Menu, usePageSlot, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { ComposerParts, TranscriptColumn, TranscriptDock } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, activityRows } from "./activity.tsx";
import type { Outcome, Peer } from "./contract.ts";
import { RequestDetail } from "./inbox.tsx";
import { SessionPanes } from "./panes.tsx";
import { emptyDraft, FooterModel, formats, Prompt, Unsent, useModels } from "./prompt.tsx";
import { type Command, type Line, raster } from "./protocol.ts";
import type { SidebarGroups } from "./sidebar.ts";

type Props = {
	peer: Peer;
	groups: SidebarGroups;
	session: string;
	online: boolean;
	call: (command: Command) => Promise<Outcome>;
	close: () => void;
	refresh: () => void;
};

type View = Extract<Outcome, { kind: "view" }>;
type Picture = NonNullable<Line["images"]>[number];
const row: CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 };
const column: CSSProperties = { width: "100%", maxWidth: "48rem", marginInline: "auto", padding: 12 };
const quiet: CSSProperties = { color: "var(--semantic-color-text-secondary)", font: "var(--semantic-typography-ui-secondary)" };
const truncate: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

function Pictures({ images }: { images: Picture[] }) {
	const [handle] = useState(() => ImageViewer.createHandle());
	return (
		<div style={row}>
			{images.map(({ mimeType, data }, index) => {
				if (!formats.includes(mimeType)) return null;
				const src = `data:${mimeType};base64,${data}`;
				const alt = `Image ${index + 1}`;
				return (
					<button type="button" key={index} style={{ border: 0, background: "none", padding: 0, cursor: "zoom-in" }}
						onClick={({ currentTarget }) => {
							const image = currentTarget.querySelector("img");
							if (!image?.naturalWidth) return;
							const picture = { src, alt, width: image.naturalWidth, height: image.naturalHeight };
							handle.open({ pictures: [picture], index: 0 }, currentTarget);
						}}>
						<img alt={alt} loading="lazy" src={src} style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 8 }} />
					</button>
				);
			})}
			<ImageViewer.Root handle={handle}>
				<ImageViewer.Popup zoom={{}}><ImageViewer.Picture /><ImageViewer.Close /></ImageViewer.Popup>
			</ImageViewer.Root>
		</div>
	);
}

type GalleryProps = Pick<Props, "call"> & { session: string; entry: number };

function AnswerGallery({ session, entry, call }: GalleryProps) {
	const [handle] = useState(() => ImageViewer.createHandle<ImageViewerItem>());
	const [items, setItems] = useState<ImageViewerItem[]>([]);
	useEffect(() => {
		let active = true;
		async function load() {
			const shown: ImageViewerItem[] = [];
			for (let index = 0; active; index++) {
				const result = await call({ op: "preview", session, entry, index }).catch(failure);
				if (!active || result.kind !== "preview") break;
				if (result.picture) {
					const { filename, alt, data, mimeType } = result.picture;
					const image = new Image();
					image.src = `data:${mimeType};base64,${data}`;
					const decoded = await image.decode().then(() => true, () => false);
					if (active && decoded) {
						shown.push({ src: image.src, filename, alt, width: image.naturalWidth, height: image.naturalHeight });
						setItems([...shown]);
					}
				}
				if (result.next !== index + 1) break;
			}
		}
		void load();
		return () => { active = false; };
	}, [session, entry, call]);

	if (!items.length) return null;
	return <>
		<ImageGrid.Root data-remote-gallery="" style={{ marginBlock: "0.75em" }}>
			{items.map(({ src, alt, width, height }, index) => (
				<ImageGrid.Item key={index} render={<ImageViewer.Trigger handle={handle} pictures={items} index={index} />}>
					<ImageGrid.Image src={src} alt={alt} width={width} height={height} />
				</ImageGrid.Item>
			))}
		</ImageGrid.Root>
		<ImageViewer.Root handle={handle}>
			<ImageViewer.Popup data-remote-viewer="" zoom={{}}>
				<ImageViewer.Picture />
				<ImageViewer.Actions><ImageViewer.Download /></ImageViewer.Actions>
				<ImageViewer.Close />
				{items.length > 1 && <><ImageViewer.Previous /><ImageViewer.Next /></>}
			</ImageViewer.Popup>
		</ImageViewer.Root>
	</>;
}

// Only a hint to request previews. The originating Pi parses and validates the committed reply.
function mayHavePictures(text: string) {
	return text.includes("![") || (text.includes("`") && text.split("`").some((part) => raster.test(part)));
}

// Keep Elanor’s checked links and escaped HTML. Never load a URL from the answer.
const markdown: Partial<MarkdownComponents> = {
	...imageLinks,
	diagram: ({ source }) => <CodeBlock code={source} language="mermaid" open={false} />,
};

const Entry = memo(function Entry({ id, role, text, pending, images, steps, call, session }: Line & Pick<Props, "call"> & { session?: string }) {
	const pictures = images?.length ? <Pictures images={images} /> : null;
	if (role === "user") return (
		<Message.Root align="end" aria-label="User" pending={pending}>
			<Message.Bubble>{pictures}<Message.Text>{text}</Message.Text></Message.Bubble>
			{pending && <Message.Footer>Queued</Message.Footer>}
		</Message.Root>
	);
	if (role === "assistant") return (
		<div data-transcript-markdown="">
			<Markdown text={text} writing={pending} components={markdown} breaks />
			{pictures}
			{session && id > 0 && !pending && mayHavePictures(text) &&
				<AnswerGallery session={session} entry={id} call={call} />}
		</div>
	);
	if (role === "tool" && steps?.length) return <div><Activity steps={steps} />{pictures}</div>;
	return <div style={quiet}>{text}{pictures}</div>;
});

// A fresh page replaces the stream and queue (synthetic IDs), not the earlier pages the reader loaded.
function latest(previous: View | undefined, page: View): View {
	const first = page.entries.find((line) => line.id > 0);
	if (!previous || previous.inbox !== page.inbox || !first || !page.more) return page;
	const overlap = previous.entries.findIndex((line) => line.id === first.id);
	if (overlap < 0) return page;
	return { ...page, more: previous.more, entries: [...previous.entries.slice(0, overlap), ...page.entries] };
}

function failure(): Outcome {
	return { kind: "offline", message: "Could not reach the remote Pi." };
}

function useView({ session, call, online }: Props) {
	const [view, setView] = useState<View>();
	const [error, setError] = useState("");
	const [revision, setRevision] = useState(0);
	useEffect(() => {
		if (!online) return;
		let active = true;
		let timer: number;
		async function poll() {
			if (document.hidden) return;
			const result = await call({ op: "view", session }).catch(failure);
			if (!active) return;
			if (result.kind === "view") setView((previous) => latest(previous, result));
			setError("message" in result ? result.message : "");
			if (result.kind !== "revoked") {
				timer = window.setTimeout(poll, result.kind === "view" ? result.working ? 1000 : 5000 : 15000);
			}
		}
		const resume = () => setRevision((n) => n + 1);
		document.addEventListener("visibilitychange", resume);
		void poll();
		return () => {
			active = false;
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", resume);
		};
	}, [session, call, online, revision]);
	return { view, error, reload: () => setRevision((n) => n + 1), setView };
}

function Transcript({
	view, loading, disabled, older, peer, call, refresh, online, session,
}: Pick<Props, "peer" | "call" | "refresh" | "online" | "session"> & {
	view?: View;
	loading: boolean;
	disabled: boolean;
	older: (before: number) => void;
}) {
	const scroll = useRef<HTMLDivElement>(null);
	const follow = useRef(true);
	const anchor = useRef<number>(0);
	const first = view?.entries.find((line) => line.id > 0)?.id;
	useLayoutEffect(() => {
		const box = scroll.current!;
		const observer = new ResizeObserver(() => {
			if (follow.current) box.scrollTop = box.scrollHeight;
		});
		observer.observe(box);
		observer.observe(box.firstElementChild!);
		return () => observer.disconnect();
	}, []);
	useLayoutEffect(() => {
		const box = scroll.current!;
		if (loading) return;
		if (anchor.current) box.scrollTop = box.scrollHeight - anchor.current;
		anchor.current = 0;
	}, [loading]);
	return (
		<div ref={scroll} style={{ overflowY: "auto", overflowAnchor: "none", flex: 1 }} onScroll={({ currentTarget: box }) => {
			follow.current = box.scrollHeight - box.clientHeight - box.scrollTop < 32;
		}}>
			<TranscriptColumn>
				<div style={{ paddingBlock: 16, display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 16,
					userSelect: "text", WebkitUserSelect: "text", overflowWrap: "anywhere" }}>
					{view?.more && first && (
						<Button hierarchy="tertiary" pending={loading} disabled={disabled} onClick={() => {
							const box = scroll.current!;
							follow.current = false;
							anchor.current = box.scrollHeight - box.scrollTop;
							older(first);
						}}>Load earlier messages</Button>
					)}
					{view && activityRows(view.entries).map((line) => line.request ? (
						<Card key={line.id} data-remote-request="">
							{!online ? <span style={quiet}>Request unavailable</span> : (
								<RequestDetail item={line.request} peer={peer} call={call} refresh={refresh} />
							)}
						</Card>
					) : <Entry key={line.id} {...line} call={call} session={online ? session : undefined} />)}
					{!view && !disabled && <div style={quiet}>Loading conversation…</div>}
					{view && !view.entries.length && !view.working && <div style={{ ...quiet, textAlign: "center" }}>Start of conversation</div>}
					{view?.working && !view.entries.some((line) => line.pending && line.steps) && <div role="status" style={quiet}>Working…</div>}
				</div>
			</TranscriptColumn>
		</div>
	);
}

function SessionMenu({ peer, title, disabled, edit, close }: {
	peer: string;
	title: string;
	disabled: boolean;
	edit: (action: "rename" | "archive") => void;
	close: () => void;
}) {
	return (
		<Menu.Root>
			<Menu.Trigger render={<Button hierarchy="tertiary" density="compact"
				iconStart={<ComputerIcon />} iconEnd={<KeyboardArrowDownIcon />}
				title={title} aria-label={`Session actions on ${peer}`} style={{
					maxWidth: "100%", color: "var(--semantic-color-text-secondary)",
					font: "var(--semantic-typography-ui-secondary)",
				}} />}>
				<span style={truncate}>{peer}</span>
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner side="top" align="end" sideOffset={4}>
					<Menu.Popup>
						<Menu.Item disabled={disabled} onClick={() => edit("rename")}>Rename</Menu.Item>
						<Menu.Item disabled={disabled} onClick={() => edit("archive")}>Archive</Menu.Item>
						<Menu.Item onClick={close}>Close</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

// Diff Support observes Markdown in its nearest composer scope. Do not mount arbitrary
// local composer extensions or hand them a remote session as if it were a local one.
function DiffSupport() {
	const part = useRegistry(ComposerParts)?.get("rolandk.diffs.diffs")?.value;
	const actions = Composer.useActions();
	if (part?.slot !== "footer") return null;
	const Footer = part.component;
	return <Footer where={{ workspace: PI_WORKSPACE }} focus={() => actions.focus({ at: "caret" })}
		insert={(value) => { if (typeof value === "string") actions.insert(value); }} />;
}

export function RemotePanel(props: Props) {
	const { peer, groups, session, online, call, close, refresh } = props;
	const [unsent, clear] = usePageSlot(Unsent, `${peer.id}:${session}`);
	const [draft, change] = useState(unsent ?? emptyDraft);
	useEffect(() => { if (unsent) clear(undefined); }, [unsent, clear]);
	const group = groups.find((item) => item.sessions.some((row) => row.id === session));
	const current = group?.sessions.find((item) => item.id === session);
	const [name, setName] = useState("");
	const [editing, setEditing] = useState<"rename" | "archive">();
	const { offer, retryModels } = useModels(call, online ? session : undefined);
	const [pending, setPending] = useState<Command["op"]>();
	const [error, setError] = useState(unsent ? "Session created, but the message was not confirmed. Check before resending." : "");
	const { view, error: viewError, setView, reload } = useView(props);
	const disabled = !online || !!pending;
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);

	async function run(command: Command) {
		if (disabled) return false;
		setPending(command.op);
		setError("");
		const result = await call(command).catch(failure);
		if (!mounted.current) return false;
		setPending(undefined);
		if ("message" in result) {
			setError(result.message);
			return false;
		}
		if (result.kind === "view" && command.op === "view") {
			setView((previous) => previous && previous.inbox === result.inbox && previous.entries[0]?.id === command.before
				? { ...previous, more: result.more, entries: [...result.entries, ...previous.entries] } : previous);
			return true;
		}
		refresh();
		if (command.op === "archive") close();
		else {
			setEditing(undefined);
			reload();
		}
		return true;
	}

	const retry = <Button hierarchy="tertiary" onClick={retryModels}>Retry loading models</Button>;
	const issue = !online ? "Remote Pi is offline." : error || viewError;
	return (
		<section aria-label="Remote session" data-attach-drop="" style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%",
			background: "var(--semantic-color-background-canvas)", overflow: "hidden" }}>
			{issue && <div role="alert" style={{ ...column, ...row, color: "var(--semantic-color-text-negative)" }}>
				{issue}
				<Button hierarchy="tertiary" onClick={() => { setError(""); refresh(); reload(); }}>Refresh</Button>
			</div>}
			{editing === "archive" && <div style={{ ...column, ...row }}>
				<strong>Archive this session on {peer.name}?</strong>
				<Button semantic="negative" disabled={disabled} onClick={() => run({ op: "archive", session })}>Archive</Button>
				<Button hierarchy="secondary" onClick={() => setEditing(undefined)}>Cancel</Button>
			</div>}
			{editing === "rename" && <form style={{ ...column, ...row }} onSubmit={(event) => {
				event.preventDefault();
				if (name.trim()) void run({ op: "rename", session, name: name.trim() });
			}}>
				<Input style={{ flex: "1 1 14rem", minWidth: 0 }} aria-label="Session name" placeholder="Session name"
					value={name} onValueChange={setName} maxLength={200} required />
				<Button type="submit" disabled={disabled || !name.trim()}>Save</Button>
				<Button type="button" hierarchy="secondary" onClick={() => setEditing(undefined)}>Cancel</Button>
			</form>}
			<SessionPanes session={session} call={call} peer={peer} access={view?.panes} online={online && !viewError}>
				<Transcript view={view} loading={pending === "view"} disabled={disabled || !!viewError}
					online={online && !viewError} session={session} peer={peer} call={call} refresh={() => { refresh(); reload(); }}
					older={(before) => run({ op: "view", session, before })} />
				<TranscriptDock>
					<Prompt draft={draft} change={change} working={!!view?.working} disabled={disabled || !view || !!viewError}
						send={(content) => run({ op: "send", session, ...content })} stop={() => run({ op: "stop", session })}
						footer={<>
							<DiffSupport />
							<div style={{ display: "flex", alignItems: "baseline", gap: "inherit", minWidth: 0 }}>
								{offer === null ? retry : <FooterModel models={offer?.models} value={view?.model ?? null}
									onChange={disabled || !view ? undefined : (model) => void run({ op: "model", session, model })} />}
							</div>
							<div style={{ marginInlineStart: "auto", minWidth: 0, maxWidth: "100%" }}>
								<SessionMenu peer={peer.name} title={[peer.name, group?.name, current?.name].filter(Boolean).join(" · ")}
									disabled={disabled} close={close} edit={(action) => {
										setName(current?.name ?? "");
										setEditing(action);
									}} />
							</div>
						</>} />
				</TranscriptDock>
			</SessionPanes>
		</section>
	);
}
