import { Button, CopyButton, Input, Stack } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ConfirmPopover,
	ErrorLine,
	InputRow,
	PickRow,
	type PlainAccess,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	useAction,
	useRolePlaces,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { Incoming, Pairing, Peer } from "./contract.ts";

type Api = PlainAccess<typeof Pairing>;
type Controls = { api: Api; refresh: () => void };

export function PairingSettings({ api, outgoing, incoming, refresh }: Controls & {
	outgoing: Peer[];
	incoming: Incoming[];
}) {
	const share = useAction(api);
	function remove(peer: Incoming, action: "Forget" | "Revoke") {
		return (
			<ConfirmPopover
				trigger={<Button hierarchy="tertiary" semantic="negative">{action}</Button>}
				act={action}
				title={`${action} ${peer.name}?`}
				text={action === "Revoke"
					? "This Pi will lose access to your sessions. It will need a new invitation to reconnect."
					: "Remove the pairing, cached list and delegation rules here. Revoke access on the other Pi too."}
				onConfirm={async (ctx) => {
					await api.remove({ id: peer.id }, ctx);
					refresh();
				}}
			/>
		);
	}
	return (
		<Stack gap="large" align="stretch">
			{outgoing.length > 0 && (
				<div>
					<RowHeading>Paired Pis</RowHeading>
					<RowNote>
						Agent access is off by default. Local agents you enable can read and manage remote sessions.
						Results become part of local history. Access is disabled in shared sessions.
					</RowNote>
					{outgoing.map((peer) => (
						<RowList key={peer.id}>
							<ValueRow label={peer.name} description={peer.origin} control={remove(peer, "Forget")} />
							<Delegation api={api} peer={peer} refresh={refresh} />
						</RowList>
					))}
				</div>
			)}
			<Connect api={api} refresh={refresh} />
			<Invitation api={api} />
			{incoming.length > 0 && (
				<div>
					<RowHeading>Pis with access to my sessions</RowHeading>
					<RowNote>
						Sharing the Inbox lets the paired owner see pending requests and answer or decline questions as you.
						Allowing Admin decisions also lets that owner approve or decline temporary Admin for agents.
						Sign-ins still require this Pi. Agents never get Inbox access.
					</RowNote>
					{share.error && <ErrorLine text="Could not change sharing." />}
					{incoming.map((peer) => (
						<RowList key={peer.id}>
							<ValueRow label={peer.name} control={remove(peer, "Revoke")} />
							{(["files", "terminal"] as const).map((pane) => (
								<SwitchRow key={pane} label={pane === "files" ? "Share Files and Changes" : "Allow Terminal"}
									data={{ "data-share-pane": pane }}
									description={pane === "files"
										? "Browse session folders including hidden files, review changes across their repositories and save drafts as you."
										: "Run commands as the machine account, including outside session folders. Turning this off ends these shells."}
									checked={peer[pane] === true} disabled={share.pending}
									onChange={(enabled) => void share.run(async (ctx) => {
										await api.sharePane({ id: peer.id, pane, enabled }, ctx);
										refresh();
									})} />
							))}
							<SwitchRow label={`Share Inbox with ${peer.name}`} data={{ "data-share-inbox": peer.id }}
								checked={peer.inbox === true} disabled={share.pending}
								onChange={(enabled) => void share.run(async (ctx) => {
									await api.shareInbox({ id: peer.id, enabled }, ctx);
									refresh();
								})} />
							{peer.inbox && <SwitchRow label={`Allow Admin decisions by ${peer.name}`}
								data={{ "data-allow-elevations": peer.id }} checked={peer.elevations === true} disabled={share.pending}
								onChange={(elevations) => void share.run(async (ctx) => {
									await api.shareInbox({ id: peer.id, enabled: true, elevations }, ctx);
									refresh();
								})} />}
						</RowList>
					))}
				</div>
			)}
		</Stack>
	);
}

function Connect({ api, refresh }: Controls) {
	const [name, setName] = useState("");
	const [origin, setOrigin] = useState("");
	const [label, setLabel] = useState("");
	const [code, setCode] = useState("");
	const action = useAction(api);
	const ready = [name, label, origin, code].every((field) => field.trim());
	async function connect() {
		if (!ready || action.pending) return;
		const result = await action.run((ctx) => api.connect({
			name: name.trim(), label: label.trim(), origin: origin.trim(), code: code.trim(),
		}, ctx));
		setCode("");
		if (result.kind !== "done") return;
		setName("");
		setLabel("");
		setOrigin("");
		refresh();
	}
	return (
		<div>
			<RowHeading>Connect to another Pi</RowHeading>
			<RowNote>Get a one-time code from Remote sessions on the other Pi. Verify its HTTPS address before connecting.</RowNote>
			<RowList>
				<InputRow label="Remote Pi name" value={name} onChange={setName} />
				<InputRow label="HTTPS address" description="Origin only, without a path" value={origin} onChange={setOrigin} />
				<InputRow label="This Pi’s name" description="Shown to the other owner" value={label} onChange={setLabel} />
				<InputRow label="Invitation code" secret value={code} onChange={setCode} onSubmit={connect} />
			</RowList>
			<ErrorLine text={action.error ? "Could not pair. Check the names and HTTPS address and use a fresh code." : undefined} />
			<Button disabled={!ready} pending={action.pending} onClick={connect}>Connect</Button>
		</div>
	);
}

function Invitation({ api }: { api: Api }) {
	const [invite, setInvite] = useState<Awaited<ReturnType<Api["invite"]>>>();
	const action = useAction(api);
	useEffect(() => {
		if (!invite) return;
		const timer = window.setTimeout(() => setInvite(undefined), invite.expiresAt - Date.now());
		return () => window.clearTimeout(timer);
	}, [invite]);
	async function create() {
		const result = await action.run((ctx) => api.invite({}, ctx));
		if (result.kind === "done") setInvite(result.value);
	}
	async function cancel() {
		const result = await action.run((ctx) => api.cancel({}, ctx));
		if (result.kind === "done") setInvite(undefined);
	}
	return (
		<Stack gap="small" align="stretch">
			<RowHeading>Invite another Pi</RowHeading>
			<RowNote>
				Only share a code with a trusted owner. Their Pi can read and manage sessions as you, including sending
				messages and running agents. Each code works once and replaces any previous code.
			</RowNote>
			{invite && (
				<>
					<Stack direction="row" align="center" gap="small">
						<Input readOnly aria-label="One-time code" value={invite.code} style={{ flex: 1, minWidth: 0 }} />
						<CopyButton value={invite.code} aria-label="Copy invitation code" />
					</Stack>
					<RowNote>Expires at {new Date(invite.expiresAt).toLocaleTimeString()} or on use.</RowNote>
				</>
			)}
			<Stack direction="row" wrap="wrap" gap="small">
				<Button hierarchy="secondary" disabled={action.pending} onClick={create}>{invite ? "Replace code" : "Create code"}</Button>
				<Button hierarchy="tertiary" disabled={action.pending} onClick={cancel}>Cancel invitation</Button>
			</Stack>
			<ErrorLine text={action.error ? "Could not update the invitation." : undefined} />
		</Stack>
	);
}

function Delegation({ api, peer, refresh }: Controls & { peer: Peer }) {
	const places = useRolePlaces(PI_WORKSPACE, {});
	const [workspace, select] = useState("");
	const action = useAction(api);
	async function save(workspace: string, enabled?: boolean) {
		const result = await action.run((ctx) => api.delegate({
			id: peer.id, workspace, ...(enabled === undefined ? {} : { enabled }),
		}, ctx));
		if (result.kind === "done") refresh();
	}
	const rules = new Map(peer.delegation.map((rule) => [rule.workspace, rule.enabled]));
	const options = places.kind === "ready" ? places.rows
		.filter((row) => row.kind === Project.name || row.kind === SessionWorkspace.name)
		.map((row) => ({
			value: row.workspace,
			label: `${row.kind === Project.name ? "Project" : "Session"}: ${row.path.slice(1).map((part) => part.name).join(" › ")}`,
		}))
		.sort((a, b) => a.label.localeCompare(b.label)) : [];
	const selected = places.kind === "ready" ? places.rows.find((row) => row.workspace === workspace) : undefined;
	const inherited = selected?.path.slice(1, -1).reverse().map((part) => rules.get(part.workspace))
		.find((rule) => rule !== undefined) ?? rules.get("") ?? false;
	return (
		<>
			<SwitchRow
				label="Global agent access" checked={rules.get("") ?? false}
				disabled={action.pending} onChange={(on) => save("", on)}
			/>
			{options.length > 0 && (
				<PickRow
					label="Local overrides" placeholder="Choose project or session" value={workspace} onPick={select}
					options={options.map(({ value, label }) => ({
						value, label: rules.has(value) ? `${label} · ${rules.get(value) ? "On" : "Off"}` : label,
					}))}
				/>
			)}
			{selected && (
				<PickRow
					label="Agent access here" presentation="dropdown" pending={action.pending}
					value={rules.has(workspace) ? String(rules.get(workspace)) : "inherit"}
					options={[
						{ value: "inherit", label: `Inherit (${inherited ? "on" : "off"})` },
						{ value: "true", label: "On" },
						{ value: "false", label: "Off" },
					]}
					onPick={(value) => save(workspace, value === "inherit" ? undefined : value === "true")}
				/>
			)}
			{(places.kind === "failed" || places.kind === "unavailable") && <ErrorLine text="Local places unavailable." />}
			<ErrorLine text={action.error ? "Could not update agent access." : undefined} />
		</>
	);
}
