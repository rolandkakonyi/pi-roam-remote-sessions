import {
	callerKeyOf, type Ctx, type FacetHost, method, obj, type PersonId, type PiRoamPrincipal, str,
} from "@earendil-works/pi-roam/v1";
import { hashToken, matchesHash, newToken, OwnerAccess, uuidv7 } from "@earendil-works/pi-roam/v1/server";
import type { Incoming, Peer } from "./contract.ts";
import { remoteSessions } from "./plugin.ts";
import { SidebarGroups } from "./sidebar.ts";
import type { Vault } from "./vault.ts";

type Context = Ctx<PiRoamPrincipal>;
type Outbound = Omit<Peer, "groups"> & { owner: PersonId; token: string };
type Grant = Incoming & { owner: PersonId; hash: string };
type Directory = { outgoing: Outbound[]; incoming: Grant[] };

function directory(value: string | null): Directory {
	return value === null ? { outgoing: [], incoming: [] } : JSON.parse(value);
}

// A separate Chord table keeps even large session indexes out of the credential vault.
const Index = remoteSessions.table("indexes", {
	version: 1,
	columns: { id: str(), groups: str() },
	key: ["id"],
});
const Cache = remoteSessions.local("cache", {
	version: 1,
	params: {},
	members: {
		read: method(obj({ id: str() }), SidebarGroups),
		save: method(obj({ id: str(), groups: SidebarGroups })),
		forget: method(obj({ id: str() })),
	},
});

export function serveCache(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Cache, (_, self) => {
		const rows = self.table(Index);
		return {
			read: ({ id }, ctx) => self.tx(async (tx) => {
				const row = await tx.get(rows, { id });
				return row ? JSON.parse(row.groups) : [];
			}, ctx),
			save: ({ id, groups }, ctx) => self.tx(async (tx) => {
				const value = JSON.stringify(groups);
				if ((await tx.get(rows, { id }))?.groups !== value) tx.put(rows, { id, groups: value });
				return null;
			}, ctx),
			forget: ({ id }, ctx) => self.tx(async (tx) => {
				tx.delete(rows, { id });
				return null;
			}, ctx),
		};
	});
}

export async function isOwner(person: PersonId, ctx: Context) {
	const callerKey = callerKeyOf({ kind: "person", person });
	return (await ctx.get(OwnerAccess, { callerKey })).owner.value;
}

export class Peers {
	readonly #vault: Vault;

	constructor(vault: Vault) {
		this.#vault = vault;
	}

	async read(ctx: Context) {
		return directory(await this.#vault.read(ctx));
	}

	update(ctx: Context, change: (data: Directory) => void) {
		return this.#vault.update(ctx, (value) => {
			const data = directory(value);
			change(data);
			return JSON.stringify(data);
		});
	}

	async visible(owner: PersonId, ctx: Context) {
		const data = await this.read(ctx);
		const cache = await ctx.get(Cache, {});
		const outgoing: Peer[] = [];
		for (const { id, name, origin, delegation, owner: person } of data.outgoing) {
			if (person === owner) outgoing.push({ id, name, origin, delegation, groups: await cache.read({ id }, ctx) });
		}
		const incoming = data.incoming.filter((p) => p.owner === owner).map(({ id, name, inbox, elevations, files, terminal }) => ({
			id, name, inbox: inbox === true, elevations: inbox === true && elevations === true,
			files: files === true, terminal: terminal === true,
		}));
		return { outgoing, incoming };
	}

	async grant(owner: PersonId, name: string, ctx: Context) {
		const token = newToken();
		await this.update(ctx, ({ incoming }) => {
			incoming.push({ owner, name, id: uuidv7(), hash: hashToken(token) });
		});
		return token;
	}

	async authenticate(token: string, ctx: Context) {
		const grant = (await this.read(ctx)).incoming.find(({ hash }) => matchesHash(token, hash));
		if (grant && await isOwner(grant.owner, ctx)) {
			const inbox = !grant.inbox ? undefined : grant.elevations ? "elevations" : "questions";
			return {
				id: grant.id, owner: grant.owner, inbox,
				files: grant.files === true, terminal: grant.terminal === true,
			} as const;
		}
		return undefined;
	}

	async remove(owner: PersonId, id: string, ctx: Context) {
		let forgotten = false;
		await this.update(ctx, (data) => {
			const keep = (peer: Grant | Outbound) => peer.owner !== owner || peer.id !== id;
			const outgoing = data.outgoing.filter(keep);
			forgotten = outgoing.length !== data.outgoing.length;
			data.outgoing = outgoing;
			data.incoming = data.incoming.filter(keep);
		});
		if (forgotten) await (await ctx.get(Cache, {})).forget({ id }, ctx);
	}

	async remember(id: string, groups: SidebarGroups, ctx: Context) {
		if ((await this.read(ctx)).outgoing.some((peer) => peer.id === id)) {
			await (await ctx.get(Cache, {})).save({ id, groups }, ctx);
		}
	}
}
