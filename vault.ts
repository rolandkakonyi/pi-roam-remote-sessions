import {
	type Ctx, type FacetHost, method, nul, obj, type PiRoamPrincipal, str, union, until,
} from "@earendil-works/pi-roam/v1";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { OneThing, thingServer } from "@earendil-works/pi-roam/v1/server";
import { MAX_SECRET_VALUE_BYTES, Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { remoteSessions } from "./plugin.ts";

type ServerContext = Ctx<PiRoamPrincipal>;

export interface Vault {
	read(ctx: ServerContext): Promise<string | null>;
	update(ctx: ServerContext, change: (value: string | null) => string): Promise<void>;
}

// The fixed thing owns the encrypted value. It exposes no data or operations.
export const PeerVault = remoteSessions.thing("peers", {
	version: 1,
	seed: { name: "Remote Sessions", input: {} },
	input: obj({}),
	ticks: {},
});

// Only the opaque Secrets reference belongs in the plugin's store.
const Binding = remoteSessions.document("binding", {
	version: 1,
	schema: obj({ token: union([str({ min: 1 }), nul()]) }),
	initial: () => ({ token: null }),
	persist: true,
	checkpointWhen: () => true,
});

const Store = remoteSessions.local("vault", {
	version: 1,
	params: {},
	members: {
		read: method(obj({}), union([str(), nul()])),
		write: method(obj({ text: str() })),
	},
});

export function serveVault(host: FacetHost<PiRoamPrincipal>): Vault {
	thingServer(host, PeerVault, { implement: () => ({}) });
	host.serve(
		Store,
		(_params, self) => {
			const binding = self.document(Binding);
			const peers = self.get(OneThing, { kind: PeerVault.name });
			const builtInVault = self.get(OneThing, { kind: FileVaultKind.name });
			const secrets = self.get(Secrets, {});
			const decoder = new TextDecoder("utf-8", { fatal: true });
			self.open(
				async (ctx) => {
					// A first put interrupted before the binding committed leaves an orphan.
					const thing = peers.thing.value;
					const { token } = binding.value;
					if (thing !== "") await secrets.keepOnly({ thing, tokens: token === null ? [] : [token] }, ctx);
				},
				() => {},
			);
			return {
				read: async (_args, ctx) => {
					const { token } = binding.value;
					if (token === null) return null;
					const thing = await until(peers.thing, (id) => id !== "", ctx);
					return withSecret(secrets, { thing, token }, (bytes) => decoder.decode(bytes), ctx);
				},
				write: async ({ text }, ctx) => {
					if (Buffer.byteLength(text) > MAX_SECRET_VALUE_BYTES) throw new Error("Peer storage limit exceeded.");
					const thing = await until(peers.thing, (id) => id !== "", ctx);
					const { token } = binding.value;
					// On first start our thing can be ready before the vault seed required by Secrets.put.
					if (token === null) await until(builtInVault.thing, (id) => id !== "", ctx);
					const value = Buffer.from(text);
					try {
						if (token !== null) return await secrets.replace({ thing, token, value }, ctx);
						const saved = await secrets.put({ thing, value }, ctx);
						await binding.change((draft) => {
							draft.token = saved;
						}, ctx);
						return null;
					} finally {
						value.fill(0);
					}
				},
			};
		},
		{ untraced: true },
	);
	return {
		read: async (ctx) => (await ctx.get(Store, {})).read({}, ctx),
		// Serialize the entire read-modify-write, including across facet reloads.
		update: (ctx, change) =>
			navigator.locks.request(
				remoteSessions.id("vault"),
				ctx.abortSignal === undefined ? {} : { signal: ctx.abortSignal },
				async () => {
					const store = await ctx.get(Store, {});
					const text = change(await store.read({}, ctx));
					await store.write({ text }, ctx);
				},
			),
	};
}
