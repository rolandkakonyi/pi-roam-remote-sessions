import { Button, Heading, IconButton, Stack } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ChevronRightIcon,
	createPortal,
	ErrorLine,
	KeyboardArrowDownIcon,
	PageConnection,
	type PlainAccess,
	SettingsIcon,
	SheetFrame,
	useAction,
	useHeld,
	useMe,
	useNarrowViewport,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type CSSProperties,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { type Outcome, Pairing, type Peer } from "./contract.ts";
import { PairingSettings } from "./pairing.tsx";
import type { Command } from "./protocol.ts";
import { RemotePanel } from "./remote-panel.tsx";
import { type SidebarGroups, type SidebarState, updateSidebar } from "./sidebar.ts";

type Api = PlainAccess<typeof Pairing>;
type Target = { id: string; workspace: string; session?: string };

// A fresh read on reconnect or return to the page. A late answer from the previous visit can't replace it.
function usePoll(enabled: boolean, read: (current: () => boolean) => Promise<void>, delay: number) {
	const [revision, setRevision] = useState(0);
	const refresh = useCallback(() => setRevision((value) => value + 1), []);
	useEffect(() => {
		if (!enabled) return;
		let active = true;
		let timer: number;
		async function poll() {
			if (document.hidden) return;
			await read(() => active);
			if (active) timer = window.setTimeout(poll, delay);
		}
		void poll();
		document.addEventListener("visibilitychange", refresh);
		return () => {
			active = false;
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [enabled, read, delay, revision, refresh]);
	return refresh;
}

export function RemoteRail() {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Pairing, owner ? {} : undefined, []);
	if (!owner || hold.kind === "loading") return null;
	if (hold.kind !== "ready") return <ErrorLine text="Remote Sessions unavailable" />;
	return <OwnerRail key={me.person} api={hold.held.plain} />;
}

function OwnerRail({ api }: { api: Api }) {
	const rail = useRef<HTMLDivElement>(null);
	const sheet = useSheet();
	const [target, setTarget] = useState<Target>();
	const [peers, setPeers] = useState<Awaited<ReturnType<Api["peers"]>>>();
	const { overlap, error } = useAction(api);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const settings = sheet.isOpen("settings");
	const selected = sheet.isOpen("panel") ? target : undefined;
	const load = useCallback(async (current: () => boolean) => {
		const reply = await overlap((ctx) => api.peers({}, ctx));
		if (current() && reply.kind === "done") setPeers(reply.value);
	}, [api, overlap]);
	const refresh = usePoll(connected, load, settings ? 5_000 : 30_000);
	useEffect(() => {
		if (selected && !peers?.outgoing.some((peer) => peer.id === selected.id)) sheet.close();
	}, [peers, selected, sheet]);
	function show(next: Target) {
		setTarget(next);
		sheet.open("panel");
	}
	return (
		<div ref={rail}>
			<Stack direction="row" align="center" gap="auto">
				<Heading level={3} size={6}>Remote sessions</Heading>
				<IconButton hierarchy="tertiary" aria-label="Remote session settings" onClick={() => sheet.open("settings")}>
					<SettingsIcon />
				</IconButton>
			</Stack>
			{error && <ErrorLine text="Could not refresh paired Pis." />}
			{peers?.outgoing.length === 0 && (
				<Button hierarchy="tertiary" iconStart={<AddIcon />} onClick={() => sheet.open("settings")}>
					Pair a Pi
				</Button>
			)}
			{peers?.outgoing.map((peer) => (
				<PeerRows
					key={peer.id}
					api={api}
					peer={peer}
					connected={connected}
					rail={rail}
					selected={selected?.id === peer.id ? selected : undefined}
					show={show}
					close={sheet.close}
				/>
			))}
			{settings && (
				<SheetFrame title="Remote sessions" onClose={sheet.close}>
					<PairingSettings api={api} outgoing={peers?.outgoing ?? []} incoming={peers?.incoming ?? []} refresh={refresh} />
				</SheetFrame>
			)}
		</div>
	);
}

const line: CSSProperties = {
	width: "100%", minWidth: 0, justifyContent: "start", font: "var(--semantic-typography-ui-secondary)",
};
const label: CSSProperties = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "start", flex: 1 };

function PeerRows({ api, peer, connected, rail, selected, show, close }: {
	api: Api;
	peer: Peer;
	connected: boolean;
	rail: RefObject<HTMLDivElement | null>;
	selected: Target | undefined;
	show: (target: Target) => void;
	close: () => void;
}) {
	const { id } = peer;
	const [expanded, setExpanded] = useState(true);
	const [state, setState] = useState<SidebarState>({ online: false, groups: peer.groups });
	const [revoked, setRevoked] = useState(false);
	const { overlap } = useAction(api);
	const call = useCallback(async (command: Command): Promise<Outcome> => {
		const reply = await overlap((ctx) => api.call({ id, command }, ctx));
		const result: Outcome = reply.kind === "done" ? reply.value : { kind: "offline", message: "Connection lost." };
		if (result.kind === "revoked") setRevoked(true);
		if (result.kind === "offline" && command.op !== "index") {
			setState((previous) => updateSidebar(previous, { kind: "offline" }));
		}
		return result;
	}, [api, id, overlap]);
	const read = useCallback(async (current: () => boolean) => {
		const result = await call({ op: "index" });
		if (current()) setState((previous) => updateSidebar(previous, result.kind === "index" ? result : { kind: "offline" }));
	}, [call]);
	const refresh = usePoll(connected && !revoked, read, 10_000);
	useEffect(() => {
		if (revoked && selected) close();
	}, [revoked, selected, close]);
	const online = connected && !revoked && state.online;
	const groups = revoked ? [] : state.groups;
	const status = revoked ? "Revoked" : online ? "Online" : "Offline";
	return (
		<>
			<Stack direction="row" align="center" gap="xxSmall">
				<Button
					hierarchy="tertiary" style={line} title={peer.origin} aria-expanded={expanded}
					iconStart={expanded ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
					onClick={() => setExpanded(!expanded)}
				>
					<strong style={label}>{peer.name}</strong>
					<small style={{ color: "var(--semantic-color-text-secondary)" }}>{status}</small>
				</Button>
				<IconButton
					hierarchy="tertiary" aria-label={`New session on ${peer.name}`} disabled={!online}
					onClick={() => show({ id, workspace: groups[0]?.id ?? "" })}
				>
					<AddIcon />
				</IconButton>
			</Stack>
			{expanded && groups.map((group) => (
				<Group
					key={group.id} group={group} online={online} selected={selected?.session}
					open={(session) => show({ id, workspace: group.id, session })}
				/>
			))}
			{selected && !revoked && (
				<PanelHost rail={rail} title={peer.name} close={close}>
					<RemotePanel
						key={selected.session ?? ""}
						peer={peer} groups={groups} session={selected.session} workspace={selected.workspace}
						online={online} call={call} refresh={refresh} close={close}
						open={(session) => show({ ...selected, session })}
					/>
				</PanelHost>
			)}
		</>
	);
}

function Group({ group, online, selected, open }: {
	group: SidebarGroups[number];
	online: boolean;
	selected: string | undefined;
	open: (session: string) => void;
}) {
	const [expanded, setExpanded] = useState(true);
	return (
		<div style={{ paddingInlineStart: "var(--semantic-dimension-space-padding-medium)" }}>
			<Button
				hierarchy="tertiary" style={line} title={group.name} aria-expanded={expanded}
				iconStart={expanded ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
				onClick={() => setExpanded(!expanded)}
			>
				<span style={label}>{group.name}</span>
				<small>{group.sessions.length}</small>
			</Button>
			{expanded && group.sessions.map(({ id, name, status }) => (
				<Button
					key={id} disabled={!online} hierarchy="tertiary" onClick={() => open(id)}
					aria-current={selected === id ? "page" : undefined} title={`${name} · ${status}`}
					style={{
						...line, paddingInlineStart: "var(--semantic-dimension-size-medium)",
						background: selected === id ? "var(--semantic-color-background-fill-ghost-neutral-active)" : undefined,
					}}
				>
					<span style={label}>{name || "Untitled session"}</span>
					{status === "stopped" || status === "needs-you" ? (
						<small>{status === "stopped" ? "Stopped" : "Needs you"}</small>
					) : <SessionMark status={status} />}
				</Button>
			))}
		</div>
	);
}

// A sheet follows Back and local navigation. Leave the desktop rail active; use Pi's full drawer on phones.
function PanelHost({ children, rail, title, close }: {
	children: ReactNode;
	rail: RefObject<HTMLDivElement | null>;
	title: string;
	close: () => void;
}) {
	const narrow = useNarrowViewport();
	const panel = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const host = panel.current;
		const section = rail.current;
		if (!host || !section || narrow) return;
		// The section itself is hidden when collapsed. The enclosing sidebar still tracks the splitter.
		const sidebar = section.closest("aside") ?? section;
		const place = () => {
			const { left, right, top } = sidebar.getBoundingClientRect();
			const start = left < window.innerWidth / 2;
			host.style.left = start ? `${right}px` : "0";
			host.style.right = start ? "0" : `${window.innerWidth - left}px`;
			host.style.top = sidebar === section || top === 0 ? "var(--semantic-dimension-size-large)" : `${top}px`;
		};
		place();
		const observer = new ResizeObserver(place);
		observer.observe(sidebar);
		return () => observer.disconnect();
	}, [narrow, rail]);
	const content = <div style={{ position: "relative", height: "100%", overflow: "hidden" }}>{children}</div>;
	if (narrow) return <SheetFrame title={title} onClose={close}>{content}</SheetFrame>;
	return createPortal(
		<div
			ref={panel} role="region" aria-label={title}
			style={{ position: "fixed", bottom: 0, background: "var(--semantic-color-background-canvas)" }}
			onKeyDown={(event) => {
				if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) close();
			}}
		>
			{content}
		</div>,
		document.body,
	);
}
