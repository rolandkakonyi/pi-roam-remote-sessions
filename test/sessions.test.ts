import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, SelectionList, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person as createPerson, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Pairing } from "../contract.ts";
import { remoteSessions } from "../plugin.ts";
import { LiveSessions } from "../server.ts";

async function isolatedPi(t: TestContext) {
	const plugin = await mkdtemp(join(tmpdir(), "remote-sessions-"));
	t.after(() => rm(plugin, { recursive: true, force: true }));
	for (const file of ["plugin.json", "plugin.ts", "server.ts", "contract.ts", "invitations.ts"]) {
		await cp(file, join(plugin, file));
	}
	const server = await testServer({ plugins: [plugin] }, context);
	t.after(() => server.close(context));
	return server;
}

it("allows only an owner to issue pairing invitations, not a local editor", async (t) => {
	const server = await isolatedPi(t);
	const { pi } = await thingsStore(server.host, context);
	const principal = await owner(server, context);
	const editor = await createPerson(server, { name: "Editor", in: [pi] }, context);
	await server.host.root(async (ctx) => {
		const pairing = await ctx.get(Pairing, {});
		const invitation = await pairing.invite({}, ctx);
		assert.ok(invitation.expiresAt > Date.now());
		await pairing.cancel({}, ctx);
	}, context, { principal });
	await assert.rejects(
		server.host.root(async (ctx) => {
			await ctx.get(Pairing, {});
		}, context, { principal: editor }),
		{ code: "forbidden" },
	);
});

it("lists global and project sessions but excludes archived sessions and project rows", async (t) => {
	const server = await isolatedPi(t);
	const { person } = await owner(server, context);
	const { pi } = await thingsStore(server.host, context);
	const by = { kind: "person", person } as const;
	const { project, archived } = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { workspace: project } = await makeWorkspace(
			things, Project, { workspace: pi, name: "Example", by, input: { folder: tmpdir() } }, ctx,
		);
		const session = (workspace: typeof pi, name: string) =>
			makeWorkspace(things, SessionWorkspace, { workspace, name, by, input: { model: null } }, ctx);
		await session(pi, "Global session");
		await session(project, "Project session");
		const { workspace: archived } = await session(pi, "Old session");
		return { project, archived };
	}, context);
	await server.host.root(async (ctx) => {
		const root = await ctx.get(Workspace, { workspace: pi });
		// The session's initial things may still be committing when makeWorkspace returns.
		const deadline = Date.now() + 5000;
		for (;;) {
			try {
				await root.archiveWorkspace!({ workspace: archived, archived: true }, ctx);
				break;
			} catch (error) {
				if (!(error instanceof Error && error.message.endsWith("is still being made")) || Date.now() >= deadline) {
					throw error;
				}
				await delay(25);
			}
		}
		const list = await ctx.get(SelectionList, {
			workspace: pi,
			screen: remoteSessions.id("test"),
			selection: LiveSessions.name,
		});
		const watch = await list.list.watch(ctx);
		try {
			const rows = watch.value.rows.map(({ name, parent }) => [name, parent]);
			assert.deepEqual(rows.toSorted(), [["Global session", pi], ["Project session", project]]);
		} finally {
			await watch.stop();
		}
	}, context, { principal: { kind: "person", person, name: "Owner" } });
});
