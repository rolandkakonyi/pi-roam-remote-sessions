import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";

export async function isolatedPi(t: TestContext, extra: string[] = []) {
	const plugin = await mkdtemp(join(tmpdir(), "remote-sessions-"));
	t.after(() => rm(plugin, { recursive: true, force: true }));
	for (const file of await readdir(".")) {
		if (file === "plugin.json" || file === "package.json" || /\.(tsx?|css)$/.test(file)) await cp(file, join(plugin, file));
	}
	await cp("node_modules/@xterm", join(plugin, "node_modules", "@xterm"), { recursive: true, dereference: true });
	const server = await testServer({ plugins: [plugin, ...extra] }, context);
	t.after(() => server.close(context));
	return server;
}
