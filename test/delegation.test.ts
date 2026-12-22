import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, callerKeyOf, NO_TIME, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, person, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { delegated, delegationFor } from "../delegation.ts";

it("defaults off and applies the nearest explicit pairing override, including false", () => {
	const path = ["session", "project", ""];
	assert.equal(delegated({}, path), false);
	assert.equal(delegated({ other: true }, path), false);
	assert.equal(delegated({ "": true }, path), true);
	assert.equal(delegated({ "": true, project: false }, path), false);
	assert.equal(delegated({ "": true, project: false, session: true }, path), true);
	assert.equal(delegated({ project: true, session: false }, path), false);
});

it("checks effective session access after inherited group grants, privacy changes and elevation", async (t) => {
	const server = await testServer({}, context);
	t.after(() => server.close(context));
	const store = await thingsStore(server.host, context);
	const principal = await owner(server, context);
	const by = { kind: "person", person: principal.person } as const;
	const source = { kind: "manual" } as const;
	const { project, session } = await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const { workspace: project } = await makeWorkspace(things, Project, {
			workspace: store.pi, name: "Project", by, input: { folder: server.home },
		}, root);
		const { workspace } = await makeWorkspace(things, SessionWorkspace, {
			workspace: project, name: "Review", by, input: { model: null },
		}, root);
		return { project, session: workspace as SessionId };
	}, context);
	const access = () => server.host.root((root) => delegationFor(server.host, session, root), context);
	const expected = { session, name: "Review", path: [session, project, ""] };
	assert.deepEqual(await access(), expected);
	const viewer = await person(server, { name: "Viewer" }, context);
	const group = await store.makeWorkspaceGroup({ workspace: project, name: "Readers" }, context);
	const party = { kind: "group", group } as const;
	await store.addToGroup({ group, person: viewer.person, source }, context);
	await store.setRole({ workspace: project, party, role: "viewer", by, source }, context);
	assert.equal(await access(), undefined);
	await store.setPrivate({ workspace: session, private: true }, context);
	assert.deepEqual(await access(), expected);
	await store.unsetRole({ workspace: project, party }, context);
	await store.elevate({ workspace: session, party, by, until: NO_TIME }, context);
	assert.equal(await access(), undefined);
	await store.takeBack({ workspace: session, party }, context);
	assert.deepEqual(await access(), expected);

	// A role on the agent alone grants transcript access even without a session role.
	const thing = await server.host.root(async (root) => {
		const callerKey = callerKeyOf({ kind: "server" });
		return (await root.get(SessionAccess, { session, callerKey })).answer.value!.agentThing;
	}, context);
	await store.setRole({ workspace: session, thing, party, role: "viewer", by, source }, context);
	assert.equal(await access(), undefined);
	await store.setOwner({ person: viewer.person, owner: true }, context);
	assert.deepEqual(await access(), expected);
	await store.setArchived({ parent: project, workspace: session, archived: true }, context);
	assert.equal(await access(), undefined);
});
