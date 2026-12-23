import { type Ctx, defineFacet, type PersonId, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
import { admitOwner, OneThing, ServerRuntime, serveSelections, uuidv7 } from "@earendil-works/pi-roam/v1/server";
import { type Outcome, Pairing, type Peer, PeerVault } from "./contract.ts";
import { delegated, delegationFor, serveDelegation } from "./delegation.ts";
import { Invitations } from "./invitations.ts";
import { isOwner, Peers, serveCache } from "./peers.ts";
import type { Command } from "./protocol.ts";
import { SidebarRows } from "./session-index.ts";
import { Shells } from "./terminal.ts";
import { exchange, httpsOrigin, requestSession, serveEndpoint } from "./transport.ts";
import { serveVault } from "./vault.ts";

type Context = Ctx<PiRoamPrincipal>;

function overrides(peer: Pick<Peer, "delegation">) {
	return Object.fromEntries(peer.delegation.map(({ workspace, enabled }) => [workspace, enabled]));
}

export default defineFacet((host) => {
	serveSelections(host, [SidebarRows]);
	serveCache(host);
	const peers = new Peers(serveVault(host));
	const invitations = new Invitations();
	const shells = new Shells();
	serveEndpoint(host, peers, invitations, shells);

	async function call(
		id: string, command: Command, ctx: Context,
		caller: { owner: PersonId } | { agent: { session: string; name: string } },
	): Promise<Outcome> {
		const peer = (await peers.read(ctx)).outgoing.find((row) => row.id === id);
		if (!peer || ("owner" in caller && caller.owner !== peer.owner) || !(await isOwner(peer.owner, ctx))) {
			return { kind: "revoked", message: "Pairing unavailable." };
		}
		const result = await requestSession(peer, command, ctx, "agent" in caller ? caller.agent : undefined);
		if (result.kind === "revoked") await peers.remove(peer.owner, id, ctx);
		if (command.op === "index" && result.kind === "index") await peers.remember(id, result.groups, ctx);
		return result;
	}

	serveDelegation(host, {
		async peers(ctx) {
			const allowed = [];
			for (const peer of (await peers.read(ctx)).outgoing) {
				if (await isOwner(peer.owner, ctx)) {
					allowed.push({ id: peer.id, name: peer.name, delegation: overrides(peer) });
				}
			}
			return allowed;
		},
		async call(id, command, agent, ctx) {
			const reply = await call(id, command, ctx, { agent });
			if ("message" in reply) throw new Error(reply.message);
			return reply;
		},
	});

	host.serve(
		Pairing,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "person") throw new Error("Pairing requires an owner.");
			const owner = principal.person;
			const runtime = self.registry(ServerRuntime);
			const seed = self.get(OneThing, { kind: PeerVault.name });
			return {
				invite: async () => invitations.invite(owner),
				cancel: async () => {
					invitations.cancel(owner);
					return null;
				},
				peers: async (_, ctx) => ({
					thing: await until(seed.thing, (id) => id !== "", ctx),
					...await peers.visible(owner, ctx),
				}),
				mentions: ({ session }, ctx) => runtime.value.host.root(async (root) => {
					const { outgoing } = await peers.visible(owner, root);
					if (!outgoing.some((peer) => peer.delegation.some((rule) => rule.enabled))) return [];
					const access = await delegationFor(runtime.value.host, session, root);
					if (!access) return [];
					return outgoing.filter((peer) => delegated(overrides(peer), access.path));
				}, ctx),
				connect: async (args, ctx) => {
					const origin = httpsOrigin(args.origin);
					const token = await exchange(origin, args.code, args.label, ctx);
					await peers.update(ctx, ({ outgoing }) => {
						outgoing.push({ id: uuidv7(), name: args.name, owner, token, origin, delegation: [] });
					});
					return null;
				},
				remove: async ({ id }, ctx) => {
					await peers.remove(owner, id, ctx);
					shells.revoke(id);
					return null;
				},
				sharePane: async ({ id, pane, enabled }, ctx) => {
					await peers.update(ctx, ({ incoming }) => {
						const grant = incoming.find((row) => row.id === id && row.owner === owner);
						if (!grant) throw new Error("Pairing unavailable.");
						grant[pane] = enabled;
					});
					if (pane === "terminal" && !enabled) shells.revoke(id);
					return null;
				},
				shareInbox: async ({ id, enabled, elevations }, ctx) => {
					await peers.update(ctx, ({ incoming }) => {
						const grant = incoming.find((row) => row.id === id && row.owner === owner);
						if (!grant) throw new Error("Pairing unavailable.");
						grant.inbox = enabled;
						grant.elevations = enabled && elevations === true;
					});
					return null;
				},
				delegate: async ({ id, workspace, enabled }, ctx) => {
					await peers.update(ctx, ({ outgoing }) => {
						const peer = outgoing.find((p) => p.owner === owner && p.id === id);
						if (!peer) throw new Error("Pairing unavailable.");
						peer.delegation = peer.delegation.filter((rule) => rule.workspace !== workspace);
						if (enabled !== undefined) peer.delegation.push({ workspace, enabled });
					});
					return null;
				},
				call: ({ id, command }, ctx) => call(id, command, ctx, { owner }),
			};
		},
		{ admit: admitOwner, untraced: true },
	);
});
