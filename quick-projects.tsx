import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useLinks, useMe, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import type { ProjectDestination } from "pi-roam-quick-session/contract.web";
import { useEffect, useRef } from "react";
import { Pairing } from "./contract.ts";
import { type Api, sessionRoute, useDirectory } from "./directory.ts";

type Props = { report: (rows: readonly ProjectDestination[]) => void };

// Quick Session mounts the source only while its picker is open.
export function RemoteProjects({ report }: Props) {
	const me = useMe();
	const owner = me?.kind === "person" && me.owner;
	const hold = useHeld(Pairing, owner ? {} : undefined, []);
	const api = owner && hold.kind === "ready" ? hold.held.plain : undefined;
	useEffect(() => { if (!api) report([]); }, [api, report]);
	return api ? <OwnerProjects api={api} report={report} /> : null;
}

function OwnerProjects({ api, report }: Props & { api: Api }) {
	const { peers, connected } = useDirectory(api, 30_000);
	const global = useWorkspace(PI_WORKSPACE, ["info"]);
	const root = global.kind === "ready" ? global.held.data.info.workspace : undefined;
	const { overlap } = useAction(api);
	const links = useLinks();
	const current = useRef(links);
	current.current = links;
	useEffect(() => {
		if (!root || !peers) return;
		let active = true;
		const rows = new Map<string, ProjectDestination[]>();
		for (const { id, name, groups } of peers.outgoing) {
			rows.set(id, groups.map((group) => ({
				id: `${id}:${group.id}`, name: group.name, hint: name + (connected ? " · Checking…" : " · Offline"),
				disabled: true, open: () => {},
			})));
			if (!connected) continue;
			void overlap((ctx) => api.call({ id, command: { op: "index" } }, ctx)).then((reply) => {
				if (!active) return;
				const result = reply.kind === "done" ? reply.value : undefined;
				const online = result?.kind === "index";
				const projects = online ? result.groups : result?.kind === "revoked" ? [] : groups;
				rows.set(id, projects.map((group) => ({
					id: `${id}:${group.id}`, name: group.name, hint: online ? name : name + " · Offline",
					disabled: !online,
					open: () => {
						if (online) current.current.open({ kind: "thing", workspace: root, thing: peers.thing },
							{ kind: "piece", piece: sessionRoute.format({ id, project: group.id }) });
					},
				})));
				report([...rows.values()].flat());
			});
		}
		report([...rows.values()].flat());
		return () => { active = false; };
	}, [api, connected, overlap, peers, report, root]);
	return null;
}
