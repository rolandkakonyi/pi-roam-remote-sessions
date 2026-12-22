import { arr, bool, int, method, obj, oneOf, opt, Server, SessionId, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { remoteSessions } from "./plugin.ts";
import { Command, Reply } from "./protocol.ts";
import { SidebarGroups } from "./sidebar.ts";

const name = str({ min: 1, max: 100 });
const id = str({ min: 1, max: 200 });
const origin = str({ min: 1, max: 2048 });
const code = str({ min: 1, max: 200 });
const Peer = obj({
	id, name, origin, groups: SidebarGroups,
	delegation: arr(obj({ workspace: str(), enabled: bool() })),
});
export type Peer = Static<typeof Peer>;
const Incoming = obj({ id, name });
export type Incoming = Static<typeof Incoming>;
const Outcome = union([Reply, obj({ kind: oneOf("offline", "revoked", "error"), message: str() })]);
export type Outcome = Static<typeof Outcome>;

export const Pairing = remoteSessions.remote("pairing", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		invite: method(obj({}), obj({ code, expiresAt: int() })),
		cancel: method(obj({})),
		peers: method(obj({}), obj({ outgoing: arr(Peer), incoming: arr(Incoming) })),
		mentions: method(obj({ session: SessionId }), arr(Peer)),
		connect: method(obj({ name, origin, code, label: name })),
		remove: method(obj({ id })),
		delegate: method(obj({ id, workspace: str(), enabled: opt(bool()) })),
		call: method(obj({ id, command: Command }), Outcome),
	},
});
