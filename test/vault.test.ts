import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { MAX_SECRET_VALUE_BYTES, Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { builtInPlugin, owner, testPlugin } from "@earendil-works/pi-roam/v1/testing";
import { remoteSessions } from "../plugin.ts";
import { PeerVault } from "../contract.ts";
import { serveVault, type Vault } from "../vault.ts";

it("serializes peer updates and refuses to replace unreadable data", async (t) => {
	let vault: Vault;
	const facet = defineFacet((host) => {
		vault = serveVault(host);
	});
	const server = await testPlugin(builtInPlugin("secrets"), {
		kind: "server",
		stubs: [{ name: remoteSessions.name, facet }],
	}, context);
	t.after(() => server.close(context));
	const principal = await owner(server, context);
	await server.root(async (ctx) => {
		assert.equal(await vault.read(ctx), null);
		await Promise.all(Array.from({ length: 5 }, () => vault.update(ctx, (value) => String(Number(value) + 1))));
		assert.equal(await vault.read(ctx), "5");
		const oversized = "é".repeat(MAX_SECRET_VALUE_BYTES / 2 + 1);
		await assert.rejects(vault.update(ctx, () => oversized), /storage limit/);
	}, context, { principal });
	// The public pairing endpoint has no principal, but the vault is local to the server.
	await server.root(async (ctx) => {
		assert.equal(await vault.read(ctx), "5");
		await vault.update(ctx, () => "6");
	}, context, { principal: undefined });
	await server.root(async (ctx) => {
		assert.equal(await vault.read(ctx), "6");
		const peers = await ctx.get(OneThing, { kind: PeerVault.name });
		const thing = await until(peers.thing, (id) => id !== "", ctx);
		await (await ctx.get(Secrets, {})).keepOnly({ thing }, ctx);
		await assert.rejects(vault.read(ctx), { code: "pi.secrets.access-denied" });
		await assert.rejects(vault.update(ctx, () => "7"), { code: "pi.secrets.access-denied" });
	}, context);
});
