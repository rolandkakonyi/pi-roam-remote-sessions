import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, checkValue, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { NEW_FOLDER_FILES, Vcs } from "@earendil-works/pi-roam/v1/vcs";
import { ChangesAction, ChangesResult, patchLines } from "../changes-protocol.ts";
import { handleChanges } from "../changes.ts";
import { isolatedPi } from "./pi.ts";

it("anchors numbered hunk lines only, including removals and context across hunks", () => {
	const patch = "--- a/file\n+++ b/file\n@@ -3,2 +3,2 @@\n before\n-old\n+new\n\\ No newline at end of file\n@@ -10 +10,0 @@\n-deleted\n";
	assert.deepEqual([...patchLines(patch)].flatMap(({ point }) => point ?? []), [
		{ side: "new", line: 3, quote: "before" }, { side: "old", line: 4, quote: "old" },
		{ side: "new", line: 4, quote: "new" }, { side: "old", line: 10, quote: "deleted" },
	]);
	assert.ok(checkValue(ChangesAction, { kind: "send" }));
	assert.ok(checkValue(ChangesAction, { kind: "patch", path: "../relative" }));
});

it("reviews the native working range as the granting person and saves only verified drafts", async (t) => {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "remote-changes-")));
	t.after(() => rm(folder, { recursive: true, force: true }));
	const server = await isolatedPi(t);
	const principal = await owner(server, context);
	const { pi } = await thingsStore(server.host, context);
	const session = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: principal.person } as const;
		const { workspace } = await makeWorkspace(things, Project, { workspace: pi, name: "Project", by, input: { folder } }, ctx);
		return (await makeWorkspace(things, SessionWorkspace, { workspace, name: "Review", by, input: { model: null } }, ctx)).workspace as SessionId;
	}, context);
	const machines = await server.host.registry(MachineConnections, context);
	async function call(action: ChangesAction, by = principal) {
		assert.equal(checkValue(ChangesAction, action), undefined);
		const result = await server.host.root((root) => server.host.root(
			(ctx) => handleChanges(ctx, root, machines.value, session, action), root, { principal: by },
		), context);
		assert.equal(checkValue(ChangesResult, result), undefined);
		assert.ok(Buffer.byteLength(JSON.stringify(result)) < 12 * 1024 * 1024);
		return result;
	}
	assert.deepEqual(await call({ kind: "list" }), { kind: "error", reason: "repository" });
	const git = (...args: string[]) => execFileSync("git", args, {
		cwd: folder, env: { PATH: process.env.PATH, HOME: folder, GIT_CONFIG_NOSYSTEM: "1" },
	});
	git("init", "-q", "-b", "main");
	const path = join(folder, "change.txt");
	await writeFile(path, "before\n");
	git("add", "change.txt");
	git("-c", "user.name=Tester", "-c", "user.email=test@example.com", "commit", "-qm", "Initial");
	const clean = await call({ kind: "list" });
	assert.equal(clean.kind, "list");
	assert.equal(clean.changes.files.length, 0);
	await writeFile(path, "after\n");
	await writeFile(join(folder, "staged.txt"), "staged\n");
	git("add", "staged.txt");
	await writeFile(join(folder, "fresh.txt"), "fresh\n");
	const list = await call({ kind: "list" });
	assert.equal(list.kind, "list");
	assert.equal(list.root, folder);
	assert.deepEqual(list.changes.files.map((file) => file.path), ["change.txt", "fresh.txt", "staged.txt"]);
	const patch = await call({ kind: "patch", path });
	assert.equal(patch.kind, "patch");
	assert.match(patch.patch.text, /-before\n\+after/);
	assert.deepEqual(await call({ kind: "patch", path: join(folder, ".git", "config") }), { kind: "error", reason: "missing" });
	const outsider = await person(server, { name: "Outsider", in: [] }, context);
	assert.deepEqual(await call({ kind: "list" }, outsider), { kind: "error", reason: "unavailable" });
	const draft = { kind: "draft", path, point: { side: "old", line: 1, quote: "before" }, body: "Check removal" } as const;
	const saved = await call(draft);
	assert.equal(saved.kind, "saved");
	const again = await call({ kind: "patch", path });
	assert.equal(again.kind, "patch");
	assert.deepEqual(again.notes, [saved.note]);
	await writeFile(path, "changed again\n");
	assert.deepEqual(await call({ ...draft, point: { side: "new", line: 1, quote: "after" } }), { kind: "error", reason: "stale" });
	const notes = await server.host.root(async (ctx) => (await ctx.get(Vcs, { session })).list({}, ctx), context, { principal });
	assert.equal(notes.length, 1);
	assert.deepEqual(notes[0].author, { kind: "person", person: principal.person });
	assert.equal(notes[0].state, "draft");
	assert.equal(notes[0].anchor.path, "change.txt");
	assert.equal(notes[0].anchor.side, "old");
	assert.deepEqual(notes[0].anchor.quote, ["before"]);

	// Open diff from Files also works for paths the backend initially groups into a single folder.
	const group = join(folder, "batch");
	await mkdir(group);
	await Promise.all(Array.from({ length: NEW_FOLDER_FILES }, (_, i) => writeFile(join(group, `${i}`), "fresh\n")));
	const nested = await call({ kind: "list", folder: "batch" });
	assert.equal(nested.kind, "list");
	assert.equal(nested.changes.files.length, NEW_FOLDER_FILES);
	const fresh = await call({ kind: "patch", path: join(group, "0") });
	assert.equal(fresh.kind, "patch");
	assert.match(fresh.patch.text, /\+fresh/);
});
