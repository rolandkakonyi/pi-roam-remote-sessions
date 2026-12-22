import assert from "node:assert/strict";
import { it } from "node:test";
import { updateSidebar } from "../sidebar.ts";

const session = { id: "s", name: "Review", status: "working" };
const groups = [{ id: "p", name: "Docs", sessions: [session] }];

it("retains last known status offline, replaces it on reconnect and clears it on revocation", () => {
	const online = updateSidebar(undefined, { kind: "index", groups });
	assert.equal(online.online, true);
	const offline = updateSidebar(online, { kind: "offline" });
	assert.deepEqual(offline, { online: false, groups });
	assert.deepEqual(updateSidebar(offline, { kind: "index", groups: [] }), { online: true, groups: [] });
	assert.deepEqual(updateSidebar(offline, { kind: "revoked" }), { online: false, groups: [] });
});

it("never caches a remote response that includes transcript data", () => {
	const unexpected = [{ ...groups[0], sessions: [{ ...session, transcript: ["not metadata"] }] }];
	const sidebar = updateSidebar(undefined, { kind: "index", groups: unexpected });
	assert.deepEqual(sidebar, { online: false, groups: [] });
});
