import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, checkValue, type SessionId, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { FILES_PAGE, FILES_TEXT_MAX } from "@earendil-works/pi-roam/v1/files";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { FilesResult } from "../files-protocol.ts";
import { handleFiles } from "../files.ts";

it("browses only the current main folder, including through links, with bounded read-only previews", async (t) => {
	const temp = await realpath(await mkdtemp(join(tmpdir(), "remote-files-")));
	t.after(() => rm(temp, { recursive: true, force: true }));
	const folder = join(temp, "project");
	const outside = join(temp, "project-other");
	await mkdir(join(folder, "src"), { recursive: true });
	await mkdir(outside);
	await writeFile(join(outside, "private"), "not shared");
	const file = join(folder, "src", "a b.ts");
	const text = "const message = 'Hello, world!';\n";
	await writeFile(file, text);
	await symlink("src", join(folder, "internal"));
	await symlink(outside, join(folder, "external"));
	await symlink(join(outside, "private"), join(folder, "src", "outside"));

	const pi = await testServer({}, context);
	t.after(() => pi.close(context));
	const store = await thingsStore(pi.host, context);
	const principal = await owner(pi, context);
	const outsider = await person(pi, { name: "Visitor", in: [] }, context);
	const machine = await pi.host.root(async (ctx) =>
		until((await ctx.get(OneThing, { kind: ThisDevice.name })).thing, (id) => id !== "", ctx), context);
	const session = await store.makeWorkspace({
		kind: SessionWorkspace.name, workspace: store.pi, name: "Files", by: { kind: "person", person: principal.person },
		input: { model: null, location: { kind: "folder", location: { machine, folder } } },
	}, context) as SessionId;
	const machines = await pi.host.registry(MachineConnections, context);
	const open = async (path: string, offset = 0, by = principal) => {
		const result = await pi.host.root((server) => pi.host.root((ctx) =>
			handleFiles(ctx, server, machines.value, session, { path, offset }), server, { principal: by }), context);
		assert.equal(checkValue(FilesResult, result), undefined);
		assert.ok(Buffer.byteLength(JSON.stringify(result)) < 12 * 1024 * 1024);
		return result;
	};

	const root = await open("");
	assert.equal(root.kind, "directory");
	assert.equal(root.path, folder);
	assert.deepEqual(root.entries.map((entry) => [entry.kind, entry.name]), [
		["directory", "src"], ["symlink", "external"], ["symlink", "internal"],
	]);
	assert.equal((await open("src")).kind, "directory");
	const expected = { kind: "text", path: file, text, size: Buffer.byteLength(text) };
	assert.deepEqual(await open("src/a b.ts"), expected);
	assert.deepEqual(await open("internal/a b.ts"), expected);
	await writeFile(file, "");
	assert.deepEqual(await open("src/a b.ts"), { ...expected, text: "", size: 0 });
	assert.deepEqual(await open("", 0, outsider), { kind: "unavailable" });
	for (const path of [outside, "../project-other", "..\\project-other", "src/../src", "missing", "external",
		"external/private", "src/outside", "internal/outside"]) {
		assert.deepEqual(await open(path), { kind: "unavailable" }, path);
	}

	const picture = join(folder, "pixel");
	const data = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
	await writeFile(picture, data, "base64");
	assert.deepEqual(await open("pixel"), {
		kind: "image", path: picture, mimeType: "image/gif", data, size: Buffer.byteLength(data, "base64"),
	});
	await truncate(picture, 6 * 1024 * 1024 + 1);
	assert.equal((await open("pixel")).kind, "unsupported");
	for (const bytes of [Buffer.from([0]), Buffer.from([255]), Buffer.alloc(FILES_TEXT_MAX + 1, 97)]) {
		await writeFile(file, bytes);
		assert.equal((await open("src/a b.ts")).kind, "unsupported");
	}

	await mkdir(join(folder, "many"));
	await Promise.all(Array.from({ length: FILES_PAGE + 1 }, (_, index) => writeFile(join(folder, "many", `${index}`), "")));
	const first = await open("many");
	const last = await open("many", FILES_PAGE);
	assert.equal(first.kind, "directory");
	assert.equal(last.kind, "directory");
	assert.equal(first.entries.length, FILES_PAGE);
	assert.equal(last.entries.length, 1);
	assert.equal(new Set([...first.entries, ...last.entries].map((e) => e.name)).size, first.count);
});
