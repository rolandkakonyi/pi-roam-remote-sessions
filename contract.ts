import { arr, bool, int, method, obj, oneOf, opt, Server, SessionId, type Static, str, ThingId, union } from "@earendil-works/pi-roam/v1";
import { remoteSessions } from "./plugin.ts";
import { Command, Reply } from "./protocol.ts";
import { SidebarGroups } from "./sidebar.ts";

export const messages = remoteSessions.messages({
	en: {
		title: "Remote sessions",
		read: "Read",
		description: (peer: string, session: string) => `Remote session · peer ${peer} · session ${session}`,
	},
});

// A people tick makes the fixed thing routable in Coding. It exposes no members;
// the separate owner-only Pairing contract still authorizes every session request.
export const PeerVault = remoteSessions.thing("peers", {
	version: 2,
	seed: { name: "Remote Sessions", input: {} },
	input: obj({}),
	ticks: { read: { label: messages.message("read"), for: "people", gives: [] } },
});

const name = str({ min: 1, max: 100 });
const id = str({ min: 1, max: 200 });
const origin = str({ min: 1, max: 2048 });
const code = str({ min: 1, max: 200 });
const Peer = obj({
	id, name, origin, groups: SidebarGroups,
	delegation: arr(obj({ workspace: str(), enabled: bool() })),
});
export type Peer = Static<typeof Peer>;
const Incoming = obj({ id, name, inbox: opt(bool()), elevations: opt(bool()), files: opt(bool()), terminal: opt(bool()) });
export type Incoming = Static<typeof Incoming>;
const Outcome = union([Reply, obj({ kind: oneOf("offline", "revoked", "error"), message: str() })]);
export type Outcome = Static<typeof Outcome>;

export const Pairing = remoteSessions.remote("pairing", {
	version: 9,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		invite: method(obj({}), obj({ code, expiresAt: int() })),
		cancel: method(obj({})),
		peers: method(obj({}), obj({ thing: ThingId, outgoing: arr(Peer), incoming: arr(Incoming) })),
		mentions: method(obj({ session: SessionId }), arr(Peer)),
		connect: method(obj({ name, origin, code, label: name })),
		remove: method(obj({ id })),
		sharePane: method(obj({ id, pane: oneOf("files", "terminal"), enabled: bool() })),
		shareInbox: method(obj({ id, enabled: bool(), elevations: opt(bool()) })),
		delegate: method(obj({ id, workspace: str(), enabled: opt(bool()) })),
		call: method(obj({ id, command: Command }), Outcome),
	},
});
