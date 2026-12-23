import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, Workspace } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person as createPerson, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Pairing } from "../contract.ts";
import { execute } from "../operations.ts";
import { sessionIndex } from "../session-index.ts";
import { updateSidebar } from "../sidebar.ts";
import { isolatedPi } from "./pi.ts";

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

it("groups live sessions by project and drops archived sessions", async (t) => {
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
		const groups = await sessionIndex(ctx, pi);
		const sidebar = updateSidebar(undefined, { kind: "index", groups });
		assert.equal(sidebar.online, true);
		assert.deepEqual(sidebar.groups.map(({ id, name, sessions }) => [id, name, sessions.map((s) => s.name)]), [
			[pi, "Global", ["Global session"]],
			[project, "Example", ["Project session"]],
		]);
	}, context, { principal: { kind: "person", person, name: "Owner" } });
});

it("pins a session only for the paired person and rejects agent and non-session pins", async (t) => {
	const server = await isolatedPi(t);
	const { pi } = await thingsStore(server.host, context);
	const principal = await owner(server, context);
	const other = await createPerson(server, { name: "Editor", in: [pi] }, context);
	const { workspace: session } = await server.host.root(async (ctx) => makeWorkspace(
		await ctx.get(Things, {}), SessionWorkspace,
		{ workspace: pi, name: "Shared", by: { kind: "person", person: principal.person }, input: { model: null } }, ctx,
	), context);
	const pinned = (by = principal) => server.host.root(async (ctx) =>
		(await sessionIndex(ctx, pi))[0]!.sessions.find((row) => row.id === session)?.pinned, context, { principal: by });
	const pin = (value: boolean) => server.host.root((ctx) =>
		execute(ctx, { op: "pin", session, pinned: value }, ctx), context, { principal });
	assert.deepEqual(await pin(true), { kind: "ok" });
	assert.equal(await pinned(), true);
	assert.equal(await pinned(other), false);
	await server.host.root(async (ctx) => {
		await assert.rejects(execute(ctx, { op: "pin", session: pi, pinned: true }, ctx), /Session unavailable/);
		await assert.rejects(execute(ctx, { op: "pin", session, pinned: false }, ctx, { session: "a", name: "Agent" }), /Only people/);
	}, context, { principal });
	await pin(false);
	assert.equal(await pinned(), false);
});
