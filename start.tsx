import { Button, Composer, Heading } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { messages } from "@earendil-works/pi-roam/v1/coding";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ComputerIcon, ErrorLine, KeyboardArrowDownIcon, MakeElsewhere, Menu, PiMark, plugin, slotOf,
	useHeld, useHost, useLinks, useMe, useMessages, usePageSlot, useRegistry, useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useRef, useState } from "react";
import { type Outcome, Pairing, type Peer } from "./contract.ts";
import { type Api, sessionRoute, useDirectory } from "./directory.ts";
import { remoteSessions } from "./plugin.ts";
import { type Draft, emptyDraft, FooterModel, Prompt, Unsent, useModels } from "./prompt.tsx";
import type { Command } from "./protocol.ts";
import type { SidebarGroups } from "./sidebar.ts";
import "./start.css";

const web = plugin(remoteSessions.name);
// Never use a remote ID as a local workspace or store a remote draft in the local transcript.
const Drafts = web.pageSlot<Draft>("start-draft", { initial: emptyDraft });
const ReturnTo = web.pageSlot<WorkspaceId | undefined>("start-return", { initial: undefined });
const Transfer = web.pageSlot<string>("return-text", { initial: "" });

function PiMenu({ peers, current, choose, disabled }: {
	peers: Peer[];
	current?: Peer;
	choose: (peer?: Peer) => void;
	disabled?: boolean;
}) {
	return <Menu.Root>
		<Menu.Trigger render={<Button hierarchy="tertiary" density="compact" disabled={disabled}
			iconStart={<ComputerIcon />} iconEnd={<KeyboardArrowDownIcon />} aria-label="Session Pi" className="remote-pi-picker" />}>
			{current?.name ?? "This Pi"}
		</Menu.Trigger>
		<Menu.Portal>
			<Menu.Positioner side="top" align="start" sideOffset={4}>
				<Menu.Popup data-session-pis="">
					<Menu.Item disabled={!current} onClick={() => choose()}>This Pi</Menu.Item>
					{peers.map((peer) => <Menu.Item key={peer.id} disabled={current?.id === peer.id}
						onClick={() => choose(peer)}>{peer.name}</Menu.Item>)}
				</Menu.Popup>
			</Menu.Positioner>
		</Menu.Portal>
	</Menu.Root>;
}

export function LocalPiPicker({ where }: ComposerButtonProps) {
	const me = useMe();
	const owner = !where.session && me?.kind === "person" && me.owner;
	const hold = useHeld(Pairing, owner ? {} : undefined, []);
	if (!owner || hold.kind !== "ready") return null;
	return <LocalPicker api={hold.held.plain} place={where.workspace} />;
}

function LocalPicker({ api, place }: { api: Api; place: WorkspaceId }) {
	const { peers } = useDirectory(api, 30_000);
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const links = useLinks();
	const host = useHost();
	const actions = Composer.useActions();
	const [text, transfer] = usePageSlot(Transfer, place);
	const [error, setError] = useState("");
	useEffect(() => {
		if (text && actions.insert(text, { at: "end", startLine: true })) transfer("");
	}, [text, actions, transfer]);
	if (!peers?.outgoing.length || global.kind !== "ready") return null;
	const workspace = global.held.data.info.workspace;
	function choose(peer?: Peer) {
		if (!peer || !peers) return;
		const value = actions.getValue();
		if (value.some((part) => typeof part !== "string")) {
			setError("Remove local chips and attachments before switching Pis.");
			return;
		}
		const draft = slotOf(host, Drafts, peer.id);
		const words = value.join("");
		if (words) {
			if (draft.read().text || draft.read().pictures.length) {
				setError("That Pi already has a draft. Open it from the sidebar first.");
				return;
			}
			if (!actions.insert("", { at: { start: 0, end: words.length } })) return;
			draft.set({ text: words, pictures: [] });
		}
		slotOf(host, ReturnTo, peer.id).set(place);
		links.open({ kind: "thing", workspace, thing: peers.thing },
			{ kind: "piece", piece: sessionRoute.format({ id: peer.id }) });
	}
	return <>
		<PiMenu peers={peers.outgoing} choose={choose} />
		{error && <ErrorLine text={error} />}
	</>;
}

type Props = {
	peer: Peer;
	peers: Peer[];
	project?: string;
	root: WorkspaceId;
	groups: SidebarGroups;
	choose: (id: string, project?: string) => void;
	online: boolean;
	call: (command: Command) => Promise<Outcome>;
	refresh: () => void;
	open: (session: string) => void;
};

export function RemoteStart(props: Props) {
	const { groups, project } = props;
	// Never silently redirect a removed or inaccessible project to Global.
	const workspace = project ?? groups[0]?.id;
	const group = groups.find((item) => item.id === workspace);
	return <StartAt key={workspace} {...props} group={group} />;
}

function StartAt({ peer, peers, root, group, groups, online, choose, call, open, refresh }: Props & {
	group?: SidebarGroups[number];
}) {
	const host = useHost();
	const local = useRegistry(MakeElsewhere)?.get(SessionWorkspace.name);
	const { t } = useMessages(messages);
	const [draft, change] = usePageSlot(Drafts, peer.id);
	const [back] = usePageSlot(ReturnTo, peer.id);
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [model, setModel] = useState<ModelChoice>();
	const workspace = group?.id;
	const { offer, retryModels } = useModels(call, online ? workspace : undefined);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);

	function switchPi(next?: Peer) {
		if (next) {
			const destination = slotOf(host, Drafts, next.id);
			if (draft.text || draft.pictures.length) {
				if (destination.read().text || destination.read().pictures.length) {
					setError("That Pi already has a draft. Open it from the sidebar first.");
					return;
				}
				destination.set(draft);
			}
			slotOf(host, ReturnTo, next.id).set(back);
			change(emptyDraft);
			choose(next.id);
		} else if (local) {
			if (draft.pictures.length) {
				setError("Remove attached images before switching to This Pi.");
				return;
			}
			const place = back ?? root;
			slotOf(host, Transfer, place).set(draft.text);
			change(emptyDraft);
			local.open(place);
		}
	}

	const selected = model === undefined ? offer?.defaultModel : model;
	const issue = !online ? "Remote Pi is offline." : !group ? "Project unavailable on this Pi."
		: offer === null ? "Could not load remote models." : error;
	return (
		<section className="remote-start" aria-label="New remote session" data-remote-start="">
			<TranscriptColumn>
				<div className="remote-start-content">
					<PiMark size={52} />
					<Heading level={2}>{t("whatToDo")}</Heading>
					<div className="remote-start-where">
						{group && group !== groups[0] ? "Work on" : "Work"}
						<Menu.Root>
							<Menu.Trigger render={<Button hierarchy="tertiary" density="compact" aria-label="Project"
								iconEnd={<KeyboardArrowDownIcon />} disabled={!online || pending} />}>
								{!group ? "Choose project" : group === groups[0] ? "without a project" : group.name}
							</Menu.Trigger>
							<Menu.Portal>
								<Menu.Positioner sideOffset={4}>
									<Menu.Popup data-start-projects="">
										{groups.map((item, index) => <Menu.Item key={item.id} disabled={item.id === workspace}
											onClick={() => choose(peer.id, item.id)}>{index ? item.name : "No project"}</Menu.Item>)}
									</Menu.Popup>
								</Menu.Positioner>
							</Menu.Portal>
						</Menu.Root>
					</div>
					{issue && <div role="alert">{issue}
						<Button hierarchy="tertiary" onClick={() => { setError(""); refresh(); retryModels(); }}>Refresh</Button>
					</div>}
					<Prompt draft={draft} change={change} disabled={pending || !online || !workspace}
						footer={<>
							<PiMenu peers={peers} current={peer} disabled={pending} choose={switchPi} />
							<FooterModel models={offer?.models} value={selected ?? null} onChange={pending ? undefined : setModel} />
						</>}
						send={async ({ text, images, requestId }) => {
							if (!selected || !workspace || !offer) {
								setError("Choose a model on this Pi before sending.");
								return false;
							}
							setPending(true);
							setError("");
							const result = await call({ op: "start", workspace, model: selected, text, images, requestId }).catch(() => undefined);
							if (result?.kind !== "created") {
								setPending(false);
								setError("Could not confirm creation. Check the remote sidebar before trying again.");
								refresh();
								return false;
							}
							if (result.unsent) slotOf(host, Unsent, `${peer.id}:${result.session}`).set({ ...draft, requestId });
							if (mounted.current) {
								refresh();
								open(result.session);
							}
							return true;
						}} />
				</div>
			</TranscriptColumn>
		</section>
	);
}
