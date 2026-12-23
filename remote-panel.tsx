import { CodeBlock, imageLinks, Markdown, type MarkdownComponents } from "@earendil-works/elanor-markdown/react";
import { Button, Card, Chip, Composer, type ComposerValue, Dropdown, ImageGrid, ImageViewer, type ImageViewerItem, Input, Message } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ComputerIcon, KeyboardArrowDownIcon, Menu, usePopup, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { ComposerParts, TranscriptColumn, TranscriptDock } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, type ReactNode, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, activityRows } from "./activity.tsx";
import { SessionPanes } from "./panes.tsx";
import { RequestDetail } from "./inbox.tsx";
import type { Outcome, Peer } from "./contract.ts";
import { type Command, type Line, raster } from "./protocol.ts";
import type { SidebarGroups } from "./sidebar.ts";

type Props = {
	peer: Peer;
	groups: SidebarGroups;
	session?: string;
	online: boolean;
	call: (command: Command) => Promise<Outcome>;
	open: (session: string) => void;
	close: () => void;
	refresh: () => void;
};

type View = Extract<Outcome, { kind: "view" }>;
type Models = Extract<Outcome, { kind: "models" }>["models"];
type Picture = NonNullable<Line["images"]>[number];
const formats = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const row: CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 };
const column: CSSProperties = { width: "100%", maxWidth: "48rem", marginInline: "auto", padding: 12 };
const quiet: CSSProperties = { color: "var(--semantic-color-text-secondary)", font: "var(--semantic-typography-ui-secondary)" };
const truncate: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const createForm: CSSProperties = {
	...column, display: "grid", gap: 12, gridTemplateColumns: "minmax(0, 1fr)", maxWidth: "26rem", marginBlock: "auto",
};

function Picker({ label, items, value, disabled, pick }: {
	label: string;
	items: { label: string; value: string }[];
	value: string;
	disabled: boolean;
	pick: (value: string) => void;
}) {
	const popup = usePopup();
	return (
		<Dropdown.Root<string> items={items} value={value} disabled={disabled} open={popup.open}
			onOpenChange={popup.onOpenChange} onValueChange={(next) => next !== null && next !== value && pick(next)}>
			<Dropdown.Trigger aria-label={label} density="compact" style={{ maxWidth: "100%" }}>
				<Dropdown.Value /><Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText><Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

function readPicture(file: File): Promise<Picture & { size: number }> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve({ size: file.size, mimeType: file.type, data: String(reader.result).split(",")[1] });
		reader.onerror = reject;
		reader.readAsDataURL(file);
	});
}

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

const Entry = memo(function Entry({ id, role, text, pending, images, steps, call, session }: Line & Pick<Props, "call" | "session">) {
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
		if (!session || !online) return;
		let active = true;
		let timer: number;
		async function poll() {
			if (document.hidden) return;
			const result = await call({ op: "view", session: session! }).catch(failure);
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

function FooterModel(props: { models: Models | undefined; value: ModelChoice | null; onChange?: (model: ModelChoice) => void }) {
	const actions = Composer.useActions();
	const touch = window.matchMedia("(pointer: coarse)").matches;
	return <ModelPicker {...props} variant="ghost" returnFocus={touch ? undefined : () => actions.focus({ at: "caret" })} />;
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

// Keep drafts and attachments in memory. Pi's session-bound composer uploads to a local workspace.
function Prompt({ working, disabled, send, stop, footer }: {
	footer: ReactNode;
	working: boolean;
	disabled: boolean;
	send: (content: Omit<Extract<Command, { op: "send" }>, "op" | "session">) => Promise<boolean>;
	stop: () => void;
}) {
	const [draft, setDraft] = useState<ComposerValue>([]);
	const [pictures, setPictures] = useState<(Picture & { size: number })[]>([]);
	const [reading, setReading] = useState(false);
	const [error, setError] = useState("");
	const [whenBusy, setWhenBusy] = useState<"followUp" | "steer">("followUp");
	const request = useRef<string | undefined>(undefined);
	function edit(value: ComposerValue) {
		request.current = undefined;
		setDraft(value);
		setError("");
	}
	async function attach(files: File[]) {
		const bytes = [...pictures, ...files].reduce((total, file) => total + file.size, 0);
		if (files.some((file) => !formats.includes(file.type)) || files.length + pictures.length > 4 || bytes > 6 * 1024 * 1024) {
			setError("Attach up to four PNG, JPEG, GIF or WebP images, 6 MiB total.");
			return;
		}
		setReading(true);
		try {
			setPictures([...pictures, ...await Promise.all(files.map(readPicture))]);
			edit(draft);
		} catch {
			setError("Could not read the selected images.");
		} finally {
			setReading(false);
		}
	}
	async function submit(value: ComposerValue) {
		const text = value.join("");
		if (disabled || reading || (!text.trim() && !pictures.length)) return;
		// Reuse the request ID for a retry if the reply was lost but the draft is unchanged.
		request.current ??= crypto.randomUUID();
		const images = pictures.map(({ mimeType, data }) => ({ mimeType, data }));
		if (await send({ text, requestId: request.current, images, whenBusy })) {
			edit([]);
			setPictures([]);
			setWhenBusy("followUp");
		}
	}
	const empty = !draft.join("").trim() && !pictures.length;
	return (
		<Composer.Root value={draft} toText={(value) => value.join("")} onValueChange={edit}
			onAttach={attach} onSubmit={submit} readOnly={disabled || reading}>
			<Composer.Panel style={{
				"--composer-hang": "calc(var(--transcript-composer-hang, 0) * var(--composer-text-inset))",
				paddingBlock: "var(--semantic-dimension-space-padding-small)",
			} as CSSProperties} onKeyDown={(event) => {
				if (event.key === "Escape" && working && empty && !disabled && !event.nativeEvent.isComposing && !event.defaultPrevented) {
					event.preventDefault();
					stop();
				}
			}}>
				{error && <div role="alert">{error}</div>}
				{pictures.length > 0 && <div style={row}>{pictures.map(({ mimeType, data }, index) => (
					<Chip.Root key={index}>
						<img alt={`Image ${index + 1}`} height={20} src={`data:${mimeType};base64,${data}`} />
						<Chip.Remove aria-label={`Remove image ${index + 1}`} disabled={disabled || reading} onClick={() => {
							setPictures(pictures.filter((_, n) => n !== index));
							edit(draft);
						}} />
					</Chip.Root>
				))}</div>}
				<Composer.InputGroup>
					<Composer.Prompt aria-label="Message" placeholder="Message Pi…" />
					<Composer.Controls style={{ justifyContent: "flex-end" }}>
						<Composer.Attach style={{ marginInlineEnd: "auto" }} multiple accept={formats.join(",")} aria-label="Attach images" />
						{working && !empty && <Picker label="Send while working" value={whenBusy} disabled={disabled}
							items={[{ value: "followUp", label: "Follow up" }, { value: "steer", label: "Steer" }]}
							pick={(next) => {
								setWhenBusy(next === "steer" ? "steer" : "followUp");
								request.current = undefined;
							}} />}
						{working && empty
							? <Composer.Stop aria-label="Stop" disabled={disabled} onClick={stop} />
							: <Composer.Submit aria-label="Send" disabled={empty || disabled || reading} />}
					</Composer.Controls>
				</Composer.InputGroup>
				<Composer.Footer style={{ flexWrap: "wrap" }}>{footer}</Composer.Footer>
			</Composer.Panel>
		</Composer.Root>
	);
}

export function RemotePanel(props: Props) {
	const { peer, groups, session, online, call, open, close, refresh } = props;
	const [selectedProject, setProject] = useState<string>();
	const project = selectedProject ?? groups[0]?.id ?? "";
	const group = session ? groups.find((item) => item.sessions.some((row) => row.id === session))
		: groups.find((item) => item.id === project);
	const current = group?.sessions.find((item) => item.id === session);
	const [name, setName] = useState("");
	const [editing, setEditing] = useState<"rename" | "archive">();
	const [model, setModel] = useState<ModelChoice>();
	const [models, setModels] = useState<Models | null>();
	const [retryModels, setRetryModels] = useState(0);
	const [pending, setPending] = useState<Command["op"]>();
	const [error, setError] = useState("");
	const { view, error: viewError, setView, reload } = useView(props);
	const workspace = session ?? group?.id;
	const disabled = !online || !!pending;
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);
	useEffect(() => {
		setModels(undefined);
		if (!online || workspace === undefined) return;
		let active = true;
		call({ op: "models", workspace }).catch(failure).then((result) => {
			if (active) setModels(result.kind === "models" ? result.models : null);
		});
		return () => { active = false; };
	}, [online, workspace, call, retryModels]);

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
		if (result.kind === "created") open(result.session);
		else if (command.op === "archive") close();
		else {
			setEditing(undefined);
			reload();
		}
		return true;
	}

	const retry = <Button hierarchy="tertiary" onClick={() => setRetryModels((n) => n + 1)}>Retry loading models</Button>;
	const issue = !online ? "Remote Pi is offline." : error || viewError;
	return (
		<section aria-label="Remote session" data-attach-drop="" style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%",
			background: "var(--semantic-color-background-canvas)", overflow: "hidden" }}>
			{issue && <div role="alert" style={{ ...column, ...row, color: "var(--semantic-color-text-negative)" }}>
				{issue}
				<Button hierarchy="tertiary" onClick={() => { setError(""); refresh(); reload(); }}>Refresh</Button>
			</div>}
			{session && editing === "archive" && <div style={{ ...column, ...row }}>
				<strong>Archive this session on {peer.name}?</strong>
				<Button semantic="negative" disabled={disabled} onClick={() => run({ op: "archive", session })}>Archive</Button>
				<Button hierarchy="secondary" onClick={() => setEditing(undefined)}>Cancel</Button>
			</div>}
			{(!session || editing === "rename") && <form style={{ ...(session ? { ...column, ...row } : createForm), overflowY: "auto" }} onSubmit={(event) => {
				event.preventDefault();
				if (!name.trim() || !group) return;
				void run(session ? { op: "rename", session, name: name.trim() }
					: { op: "create", workspace: group.id, name: name.trim(), ...(model && { model }) });
			}}>
				{!session && <strong>Start a session on {peer.name}</strong>}
				<Input style={{ flex: "1 1 14rem", minWidth: 0 }} aria-label="Session name" placeholder="Session name"
					value={name} onValueChange={setName} maxLength={200} required />
				{!session && <>
					<span style={quiet}>Project</span>
					<Picker label="Project" value={project} disabled={disabled}
						items={groups.map(({ id, name }) => ({ label: name, value: id }))}
						pick={(next) => { setProject(next); setModel(undefined); }} />
					{models === null ? retry : <ModelPicker models={models} value={model ?? null}
						onChange={disabled ? undefined : setModel} onNone={() => setModel(undefined)} />}
				</>}
				<Button type="submit" disabled={disabled || !group || !name.trim()}>{session ? "Save" : "Create session"}</Button>
				<Button type="button" hierarchy="secondary" onClick={() => session ? setEditing(undefined) : close()}>Cancel</Button>
			</form>}
			{session && <SessionPanes session={session} call={call} peer={peer} access={view?.panes} online={online && !viewError}>
				<Transcript view={view} loading={pending === "view"} disabled={disabled || !!viewError}
					online={online && !viewError} session={session} peer={peer} call={call} refresh={() => { refresh(); reload(); }}
					older={(before) => run({ op: "view", session, before })} />
				<TranscriptDock>
					<Prompt working={!!view?.working} disabled={disabled || !view || !!viewError}
						send={(content) => run({ op: "send", session, ...content })} stop={() => run({ op: "stop", session })}
						footer={<>
							<DiffSupport />
							<div style={{ display: "flex", alignItems: "baseline", gap: "inherit", minWidth: 0 }}>
								{models === null ? retry : <FooterModel models={models} value={view?.model ?? null}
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
			</SessionPanes>}
		</section>
	);
}
