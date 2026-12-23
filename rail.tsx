import { Button, Heading, IconButton, Stack } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	ChevronRightIcon,
	ErrorLine,
	InboxIcon,
	KeepIcon,
	KeyboardArrowDownIcon,
	PageConnection,
	type PlainAccess,
	plugin,
	type RouteShape,
	SettingsIcon,
	SheetFrame,
	slotOf,
	useAction,
	useHeld,
	useHost,
	useLinks,
	useMe,
	usePageSlot,
	useRegistry,
	useSheet,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { type CSSProperties, useCallback, useEffect, useState } from "react";
import { type Outcome, Pairing, type Peer } from "./contract.ts";
import { RemoteInbox } from "./inbox.tsx";
import { usePoll } from "./use-poll.ts";
import { PairingSettings } from "./pairing.tsx";
import { remoteSessions } from "./plugin.ts";
import type { Command } from "./protocol.ts";
import { RemotePanel } from "./remote-panel.tsx";
import { RowMenu } from "./row-menu.tsx";
import { type SidebarGroups, type SidebarState, updateSidebar } from "./sidebar.ts";

type Api = PlainAccess<typeof Pairing>;
type Target = { id: string; session?: string; inbox?: boolean };

export const sessionRoute: RouteShape<Target | undefined> = {
	parse(segments) {
		if (!segments.length) return { value: undefined, inner: [] };
		const [kind, id, session] = segments;
		if (!id || segments.some((part) => !/^[a-zA-Z0-9_-]{1,200}$/.test(part))) return undefined;
		if (kind === "inbox" && segments.length === 2) return { value: { id, inbox: true }, inner: [] };
		if (kind === "new" && segments.length === 2) return { value: { id }, inner: [] };
		if (kind === "session" && session && segments.length === 3) return { value: { id, session }, inner: [] };
		return undefined;
	},
	format(target) {
		if (!target) return [];
		if (target.inbox) return ["inbox", target.id];
		return target.session ? ["session", target.id, target.session] : ["new", target.id];
	},
};

// The routed view owns the active Pi's poll even when the sidebar is hidden.
const Active = plugin(remoteSessions.name).pageSlot<(Target & SidebarState) | undefined>("active", { initial: undefined });
// A row action must refresh the routed poll even when the sidebar's own poll is paused.
const RowChange = plugin(remoteSessions.name).pageSlot<{ archived?: string }>("row-change", { initial: {} });

export function RemoteRail({ root }: { root: WorkspaceId }) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Pairing, owner ? {} : undefined, []);
	if (!owner || hold.kind === "loading") return null;
	if (hold.kind !== "ready") return <ErrorLine text="Remote Sessions unavailable" />;
	return <OwnerRail root={root} key={me.person} api={hold.held.plain} />;
}

function useDirectory(api: Api, interval: number) {
	const [peers, setPeers] = useState<Awaited<ReturnType<Api["peers"]>>>();
	const { overlap, error } = useAction(api);
	const connection = useRegistry(PageConnection);
	const connected = connection === undefined || connection === "connected";
	const load = useCallback(async (current: () => boolean) => {
		const reply = await overlap((ctx) => api.peers({}, ctx));
		if (current() && reply.kind === "done") setPeers(reply.value);
	}, [api, overlap]);
	const refresh = usePoll(connected, load, interval);
	return { peers, connected, refresh, error };
}

function OwnerRail({ root, api }: { root: WorkspaceId; api: Api }) {
	const links = useLinks();
	const sheet = useSheet();
	const [active] = usePageSlot(Active);
	const settings = sheet.isOpen("settings");
	const { peers, connected, refresh, error } = useDirectory(api, settings ? 5_000 : 30_000);
	function show(next: Target) {
		if (!peers) return;
		links.open({ kind: "thing", workspace: root, thing: peers.thing },
			{ kind: "piece", piece: sessionRoute.format(next) });
	}
	return (
		<div>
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
					active={active?.id === peer.id ? active : undefined}
					show={show}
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

function usePeer(api: Api, peer: Peer, poll: boolean) {
	const { id } = peer;
	const [state, setState] = useState<SidebarState>({ online: false, groups: peer.groups });
	const [checked, setChecked] = useState(false);
	const [revoked, setRevoked] = useState(false);
	const { overlap } = useAction(api);
	const call = useCallback(async (command: Command): Promise<Outcome> => {
		const reply = await overlap((ctx) => api.call({ id, command }, ctx));
		const result: Outcome = reply.kind === "done" ? reply.value : { kind: "offline", message: "Connection lost." };
		if (result.kind === "revoked") {
			setRevoked(true);
			setState(updateSidebar(undefined, { kind: "revoked" }));
		}
		if (result.kind === "offline" && command.op !== "index") {
			setState((previous) => updateSidebar(previous, { kind: "offline" }));
		}
		return result;
	}, [api, id, overlap]);
	const read = useCallback(async (current: () => boolean) => {
		const result = await call({ op: "index" });
		if (current() && result.kind !== "revoked") {
			setState((previous) => updateSidebar(previous, result.kind === "index" ? result : { kind: "offline" }));
			setChecked(true);
		}
	}, [call]);
	const refresh = usePoll(poll && !revoked, read, 10_000);
	return { state, checked, revoked, refresh, call };
}

export function RemoteScreen({ route, workspace }: { route: ViewRoute<Target | undefined>; workspace: WorkspaceId }) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Pairing, owner ? {} : undefined, []);
	if (!owner || hold.kind === "failed") return <ErrorLine text="Remote Sessions unavailable." />;
	if (hold.kind !== "ready") return null;
	return <OwnerScreen key={`${me.person}:${route.value?.id ?? ""}`} api={hold.held.plain} route={route} workspace={workspace} />;
}

function OwnerScreen({ api, route, workspace }: {
	api: Api;
	route: ViewRoute<Target | undefined>;
	workspace: WorkspaceId;
}) {
	const links = useLinks();
	const target = route.value;
	const { peers, connected, refresh, error } = useDirectory(api, target ? 30_000 : 5_000);
	if (!peers) return error ? <ErrorLine text="Could not load paired Pis." /> : null;
	if (!target) return (
		<TranscriptColumn>
			<PairingSettings api={api} outgoing={peers.outgoing} incoming={peers.incoming} refresh={refresh} />
		</TranscriptColumn>
	);
	const peer = peers.outgoing.find((row) => row.id === target.id);
	if (!peer) return <ErrorLine text="Pairing unavailable." />;
	return <ActivePanel key={peer.id} peer={peer} api={api} connected={connected} target={target}
		open={(session) => route.replace({ id: peer.id, session })}
		close={() => links.replace({ kind: "workspace", workspace })} />;
}

function ActivePanel({ api, peer, connected, target, open, close }: {
	api: Api;
	peer: Peer;
	connected: boolean;
	target: Target;
	open: (session: string) => void;
	close: () => void;
}) {
	const { state, checked, revoked, call, refresh } = usePeer(api, peer, connected);
	const { id, session, inbox } = target;
	const [, setActive] = usePageSlot(Active);
	const changes = slotOf(useHost(), RowChange, id);
	useEffect(() => changes.subscribe(() => {
		if (session && changes.read().archived === session) close();
		else refresh();
	}), [changes, session, close, refresh]);
	useEffect(() => {
		setActive({ id, session, inbox, ...state });
		return () => setActive(undefined);
	}, [setActive, id, session, inbox, state]);
	if (revoked) return <ErrorLine text="Pairing revoked." />;
	if (!checked) return null;
	if (inbox) {
		if (!connected || !state.online) return <ErrorLine text="Remote Inbox is offline." />;
		if (state.waiting === undefined) return <ErrorLine text="Inbox sharing is off on this Pi." />;
		return <RemoteInbox peer={peer} call={call} refresh={refresh} />;
	}
	return <RemotePanel key={session ?? ""} peer={peer} groups={state.groups} session={session}
		online={connected && state.online} call={call}
		refresh={refresh} close={close} open={open} />;
}

function PeerRows({ api, peer, connected, active, show }: {
	api: Api;
	peer: Peer;
	connected: boolean;
	active?: Target & SidebarState;
	show: (target: Target) => void;
}) {
	const { id } = peer;
	const [expanded, setExpanded] = useState(true);
	const { state, revoked, refresh, call } = usePeer(api, peer, connected && !active);
	const changes = slotOf(useHost(), RowChange, id);
	function changed(archived?: string) {
		changes.set({ archived });
		refresh();
	}
	const online = connected && !revoked && (active ?? state).online;
	const groups = revoked ? [] : (active ?? state).groups;
	const waiting = (active ?? state).waiting;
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
					onClick={() => show({ id })}
				>
					<AddIcon />
				</IconButton>
			</Stack>
			{expanded && online && waiting !== undefined && (
				<Button hierarchy="tertiary" style={line} aria-label={`Inbox on ${peer.name}`}
					aria-current={active?.inbox ? "page" : undefined} iconStart={<InboxIcon />}
					onClick={() => show({ id, inbox: true })}>
					<span style={label}>Inbox</span>
					<small>{waiting}</small>
				</Button>
			)}
			{expanded && groups.map((group) => (
				<Group
					key={group.id} group={group} online={online} selected={active?.session}
					open={(session) => show({ id, session })} peer={peer} call={call} changed={changed}
				/>
			))}
		</>
	);
}

function Group({ group, online, selected, open, peer, call, changed }: {
	group: SidebarGroups[number];
	peer: Peer;
	call: (command: Command) => Promise<Outcome>;
	changed: (archived?: string) => void;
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
			{expanded && group.sessions.toSorted((a, b) => Number(!!b.pinned) - Number(!!a.pinned)).map((session) => (
				<RowMenu key={session.id} session={session} peer={peer} online={online} call={call} changed={changed}>
					<Button
						disabled={!online} hierarchy="tertiary" onClick={() => open(session.id)}
						iconStart={session.pinned ? <KeepIcon /> : undefined}
						aria-current={selected === session.id ? "page" : undefined} title={`${session.name} · ${session.status}`}
						style={{
							...line, paddingInlineStart: "var(--semantic-dimension-size-medium)",
							background: selected === session.id ? "var(--semantic-color-background-fill-ghost-neutral-active)" : undefined,
						}}
					>
						<span style={label}>{session.name || "Untitled session"}</span>
						{session.status === "stopped" || session.status === "needs-you" ? (
							<small>{session.status === "stopped" ? "Stopped" : "Needs you"}</small>
						) : <SessionMark status={session.status} />}
					</Button>
				</RowMenu>
			))}
		</div>
	);
}
