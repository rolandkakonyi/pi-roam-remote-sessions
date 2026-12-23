import {
	AllPeople,
	allow,
	callerKeyOf,
	constant,
	type Ctx,
	deny,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
	until,
} from "@earendil-works/pi-roam/v1";
import { People, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { Delegation } from "./delegation-contract.ts";
import type { Command, Reply } from "./protocol.ts";

type Scope = Ctx<PiRoamPrincipal>;
type Peer = { id: string; name: string; delegation: Record<string, boolean> };
type Sender = { session: string; name: string };
type AgentCommand = Extract<Command, { op: "index" | "view" | "create" | "send" | "stop" }>;

export interface AgentBackend {
	peers(ctx: Scope): Promise<Peer[]>;
	call(peer: string, command: Command, agent: Sender, ctx: Scope): Promise<Reply>;
}

/** Path is nearest first, with Global represented by the empty key. */
export function delegated(delegation: Record<string, boolean>, path: readonly string[]): boolean {
	for (const key of path) {
		if (Object.hasOwn(delegation, key)) return delegation[key] === true;
	}
	return false;
}

/** Read current access, including inherited and group grants and grants on the agent thing itself. */
export async function delegationFor(host: Pick<ServerRuntime["host"], "root">, session: SessionId, root: Scope) {
	const things = await root.get(Things, {});
	const callerKey = callerKeyOf({ kind: "server" });
	const own = await things.answerOf({ workspace: session, thing: session, callerKey }, root);
	if (!own?.above?.length) return undefined;
	const access = await root.get(SessionAccess, { session, callerKey });
	const agent = access.answer.value;
	if (!agent) return undefined;

	// RolePersons only counts role rows, not elevations. Ask Pi about everyone, as the owner.
	const owner = await (await root.get(People, {})).owner({}, root);
	const people = await host.root(async (ctx) => {
		const all = await ctx.get(AllPeople, {});
		return (await until(all.list, () => true, ctx)).rows;
	}, root, { principal: { kind: "person", ...owner } });
	if (!people.some((person) => person.owner)) return undefined;
	for (const { person, owner } of people) {
		if (owner) continue;
		const callerKey = callerKeyOf({ kind: "person", person });
		if (await things.answerOf({ workspace: session, thing: session, callerKey }, root)) return undefined;
		if (await things.answerOf({ workspace: session, thing: agent.agentThing, callerKey }, root)) return undefined;
	}
	return { session, name: own.name, path: [session, ...own.above.slice(0, -1), ""] };
}

export function serveDelegation(host: FacetHost<PiRoamPrincipal>, backend: AgentBackend) {
	host.serve(
		Delegation,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "worker") throw forbidden("Remote tools require a session worker.");
			const runtime = self.registry(ServerRuntime);
			const { session } = principal;
			async function allowed(root: Scope) {
				const peers = await backend.peers(root);
				if (!peers.length) return undefined;
				const caller = await delegationFor(runtime.value.host, session, root);
				if (!caller) return undefined;
				return {
					agent: { session, name: caller.name },
					peers: peers.filter((peer) => delegated(peer.delegation, caller.path)),
				};
			}
			function call(peer: string, command: AgentCommand, ctx: Scope) {
				return runtime.value.host.root(async (root) => {
					const access = await allowed(root);
					if (!access?.peers.some((p) => p.id === peer)) throw forbidden("Remote access is not enabled here.");
					return backend.call(peer, command, access.agent, root);
				}, ctx);
			}
			return {
				peers: (_, ctx) => runtime.value.host.root(async (root) =>
					(await allowed(root))?.peers.map(({ id, name }) => ({ id, name })) ?? [], ctx),
				available: ({ peer }, ctx) => runtime.value.host.root(async (root) =>
					(await allowed(root))?.peers.some((p) => p.id === peer) ?? false, ctx),
				list: async ({ peer }, ctx) => {
					const reply = await call(peer, { op: "index" }, ctx);
					if (reply.kind !== "index") throw unexpected();
					return reply.groups;
				},
				read: async ({ peer, ...args }, ctx) => {
					const reply = await call(peer, { ...args, op: "view" }, ctx);
					if (reply.kind !== "view") throw unexpected();
					return {
						working: reply.working, more: reply.more,
						entries: reply.entries.map(({ id, role, text, pending }) => ({ id, role, text, pending })),
					};
				},
				create: async ({ peer, workspace, name }, ctx) => {
					const reply = await call(peer, { op: "create", workspace, name }, ctx);
					if (reply.kind !== "created") throw unexpected();
					return { session: reply.session };
				},
				send: async ({ peer, call: task, ...args }, ctx) => {
					const reply = await call(peer, { ...args, op: "send", requestId: `agent:${session}:${task}` }, ctx);
					if (reply.kind !== "ok") throw unexpected();
					return null;
				},
				stop: async ({ peer, session }, ctx) => {
					const reply = await call(peer, { op: "stop", session }, ctx);
					if (reply.kind !== "ok") throw unexpected();
					return null;
				},
			};
		},
		{
			admit: (_, principal) => constant(principal.kind === "worker" ? allow({}) : deny("Session workers only.")),
			untraced: true,
		},
	);
}

const unexpected = () => new Error("Unexpected remote reply.");
