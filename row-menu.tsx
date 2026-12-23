import { Button, IconButton, Input, Stack } from "@earendil-works/elanor-react";
import { NAME_MAX } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	AddIcon,
	ArchiveIcon,
	EditIcon,
	ErrorLine,
	KeepIcon,
	KeepOffIcon,
	Menu,
	MoreHorizIcon,
	OpenInNewIcon,
	PersonAddIcon,
	SettingsIcon,
	SheetFrame,
	StopCircleIcon,
	usePopup,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useState } from "react";
import type { Outcome, Peer } from "./contract.ts";
import type { Command } from "./protocol.ts";
import type { SidebarGroups } from "./sidebar.ts";

type Session = SidebarGroups[number]["sessions"][number];
type Action = Extract<Command, { op: "pin" | "stop" | "rename" | "archive" }>;

export function RowMenu({ session, peer, online, call, changed, children, start }: {
	start: () => void;
	session: Session;
	peer: Peer;
	online: boolean;
	call: (command: Command) => Promise<Outcome>;
	changed: (archived?: string) => void;
	children: ReactNode;
}) {
	const { id, name, pinned, status } = session;
	const title = name || "Untitled session";
	const popup = usePopup();
	const sheet = useSheet();
	const [draft, setDraft] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const disabled = !online || pending;
	const rename = sheet.isOpen("rename");
	const editing = rename || sheet.isOpen("archive");

	async function run(command: Action) {
		if (disabled) return;
		setPending(true);
		setError("");
		try {
			const result = await call(command);
			if (result.kind !== "ok") {
				setError("message" in result ? result.message : "Could not update the remote session.");
				return;
			}
			if (editing) sheet.close();
			changed(command.op === "archive" ? id : undefined);
		} catch {
			setError("Could not reach the remote Pi.");
		} finally {
			setPending(false);
		}
	}

	function edit(action: "archive" | "rename") {
		setDraft(name);
		setError("");
		sheet.open(action);
	}

	// Arrival addresses resolve on the other Pi. Its generic Settings face includes Share and Manage;
	// Coding's session settings tab leaves Move and Delete to its own rail.
	const target = `${peer.origin}/at/w/${encodeURIComponent(id)}`;
	const external = { target: "_blank", rel: "noopener noreferrer", closeOnClick: true };
	return <>
		<div style={{ display: "flex", alignItems: "center", minWidth: 0 }}
			onContextMenu={(event) => {
				if (popup.open) return;
				event.preventDefault();
				popup.onOpenChange(true);
			}}
			onKeyDown={(event) => {
				if (popup.open || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
				event.preventDefault();
				popup.onOpenChange(true);
			}}>
			{children}
			<Menu.Root popup={popup}>
				<Menu.Trigger render={<IconButton hierarchy="tertiary" density="compact" aria-label={`Actions for ${title}`} />}>
					<MoreHorizIcon />
				</Menu.Trigger>
				<Menu.Portal>
					<Menu.Positioner sideOffset={4} align="end">
						<Menu.Popup data-remote-session-menu="" finalFocus={!editing}>
							{pinned !== undefined && <Menu.Item disabled={disabled} icon={pinned ? <KeepOffIcon /> : <KeepIcon />}
								onClick={() => run({ op: "pin", session: id, pinned: !pinned })}>{pinned ? "Unpin" : "Pin"}</Menu.Item>}
							<Menu.Item disabled={disabled} icon={<AddIcon />} onClick={start}>New session here</Menu.Item>
							{status === "working" && <Menu.Item disabled={disabled} icon={<StopCircleIcon />}
								onClick={() => run({ op: "stop", session: id })}>Stop</Menu.Item>}
							<Menu.Item disabled={disabled} icon={<EditIcon />} onClick={() => edit("rename")}>Rename</Menu.Item>
							<Menu.LinkItem {...external} icon={<OpenInNewIcon />} href={`${target}?app=${CodingApp}`}>
								Open on {peer.name}
							</Menu.LinkItem>
							<Menu.LinkItem {...external} icon={<SettingsIcon />} href={`${target}/-/~side/pi.coding.session-settings?app=${CodingApp}`}>
								Settings on {peer.name}
							</Menu.LinkItem>
							<Menu.LinkItem {...external} icon={<PersonAddIcon />} href={`${target}/settings`}>
								Share, move or delete on {peer.name}
							</Menu.LinkItem>
							<Menu.Separator />
							<Menu.Item disabled={disabled} icon={<ArchiveIcon />} onClick={() => edit("archive")}>Archive</Menu.Item>
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</div>
		{!editing && error && <ErrorLine text={error} />}
		{editing && <SheetFrame title={`${rename ? "Rename" : "Archive"} session on ${peer.name}`} onClose={sheet.close}>
			<form onSubmit={(event) => {
				event.preventDefault();
				if (rename && !draft.trim()) return;
				void run(rename ? { op: "rename", session: id, name: draft.trim() } : { op: "archive", session: id });
			}}>
				<Stack gap="small">
					{rename ? <Input aria-label="Session name" autoFocus required maxLength={NAME_MAX} disabled={pending}
						value={draft} onValueChange={setDraft} /> : <strong>Archive “{title}”?</strong>}
					{error && <ErrorLine text={error} />}
					<Stack direction="row">
						<Button type="submit" semantic={rename ? undefined : "negative"} disabled={disabled || (rename && !draft.trim())}>
							{rename ? "Save" : "Archive"}
						</Button>
						<Button type="button" hierarchy="secondary" onClick={sheet.close}>Cancel</Button>
					</Stack>
				</Stack>
			</form>
		</SheetFrame>}
	</>;
}
