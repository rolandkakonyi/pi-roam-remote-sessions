import {
	PageConnection, type PlainAccess, type RouteShape, useAction, useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useState } from "react";
import type { Outcome, Pairing, Peer } from "./contract.ts";
import type { Command } from "./protocol.ts";
import { type SidebarState, updateSidebar } from "./sidebar.ts";
import { usePoll } from "./use-poll.ts";

export type Api = PlainAccess<typeof Pairing>;
export type Target = { id: string; session?: string; project?: string; inbox?: boolean };

export const sessionRoute: RouteShape<Target | undefined> = {
	parse(segments) {
		if (!segments.length) return { value: undefined, inner: [] };
		const [kind, id, session] = segments;
		if (!id || segments.some((part) => !/^[a-zA-Z0-9_-]{1,200}$/.test(part))) return undefined;
		if (kind === "inbox" && segments.length === 2) return { value: { id, inbox: true }, inner: [] };
		if (kind === "new" && segments.length <= 3) return { value: { id, project: session }, inner: [] };
		if (kind === "session" && session && segments.length === 3) return { value: { id, session }, inner: [] };
		return undefined;
	},
	format(target) {
		if (!target) return [];
		if (target.inbox) return ["inbox", target.id];
		if (target.project) return ["new", target.id, target.project];
		return target.session ? ["session", target.id, target.session] : ["new", target.id];
	},
};

export function useDirectory(api: Api, interval: number) {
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

export function usePeer(api: Api, peer: Peer, poll: boolean) {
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
