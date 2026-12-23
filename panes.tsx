import { Button } from "@earendil-works/elanor-react";
import { RowNote } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import { ChangesPane } from "./changes-pane.tsx";
import type { Outcome, Peer } from "./contract.ts";
import { FilesPane } from "./files-pane.tsx";
import type { Command, PaneAccess } from "./protocol.ts";
import { TerminalPane } from "./terminal-pane.tsx";
import "./panes.css";

export type PaneProps = {
	peer: Peer;
	session: string;
	call: (command: Command) => Promise<Outcome>;
	openChanges: (path?: string) => void;
	path?: string;
};

const panes = { Terminal: TerminalPane, Files: FilesPane, Changes: ChangesPane };
type Tab = keyof typeof panes;
const tabs = Object.keys(panes) as Tab[];

export function SessionPanes({ children, access, online, ...props }: Pick<PaneProps, "session" | "peer" | "call"> & {
	children: ReactNode;
	access?: PaneAccess;
	online: boolean;
}) {
	const [tab, select] = useState<Tab>();
	const [path, setPath] = useState<string>();
	const Pane = tab && panes[tab];
	const terminal = tab === "Terminal";
	const enabled = terminal ? access?.terminal : access?.files;
	function openChanges(file?: string) {
		setPath(file);
		select("Changes");
	}
	return (
		<div className="remote-session-panes">
			<div className="remote-session-tabs" role="group" aria-label="Session views">
				<Button hierarchy="tertiary" aria-pressed={!tab} onClick={() => select(undefined)}>Chat</Button>
				{tabs.map((name) => <Button key={name} hierarchy="tertiary" aria-pressed={tab === name}
					onClick={() => { setPath(undefined); select(tab === name ? undefined : name); }}>{name}</Button>)}
			</div>
			<div className="remote-session-content">
				<div className="remote-session-chat">{children}</div>
				{Pane && <section aria-label={`Remote ${tab}`} className="remote-session-pane">
					{!online ? <RowNote>Reconnect to view {tab}.</RowNote>
						: !access ? <RowNote>Checking access…</RowNote>
						: !enabled ? <div style={{ padding: 16 }}>
							<RowNote>On {props.peer.name}, open Remote sessions → settings → Pis with access to my sessions.
								Turn on {terminal ? "Allow Terminal" : "Share Files and Changes"} for this pairing.</RowNote>
						</div>
						: <Pane {...props} openChanges={openChanges} path={path} />}
				</section>}
			</div>
		</div>
	);
}
