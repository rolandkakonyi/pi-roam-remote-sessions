import { arr, bool, int, method, obj, oneOf, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { SAID_MAX } from "@earendil-works/pi-roam/v1/sessions";
import { remoteSessions } from "./plugin.ts";
import { SidebarGroups } from "./sidebar.ts";

const id = str({ min: 1, max: 200 });
const target = { peer: id, session: id };
const message = { ...target, text: str({ min: 1, max: SAID_MAX }), whenBusy: opt(oneOf("steer", "followUp")) };
export const Peer = obj({ peer: id });
export const Read = obj({ ...target, before: opt(int({ min: 1 })) });
export const Create = obj({ peer: id, workspace: str(), name: id });
export const Send = obj(message);
export const Stop = obj(target);

export const Peers = arr(obj({ id, name: str() }));
export const Created = obj({ session: id });
export const Transcript = obj({
	working: bool(), more: bool(),
	entries: arr(obj({ id: int(), role: oneOf("user", "assistant", "tool", "system"), text: str(), pending: opt(bool()) })),
});

// A worker can only ask for these operations, never forward an arbitrary owner command.
export const Delegation = remoteSessions.remote("sessions", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		peers: method(obj({}), Peers),
		available: method(Peer, bool()),
		list: method(Peer, SidebarGroups),
		read: method(Read, Transcript),
		create: method(Create, Created),
		send: method(obj({ ...message, call: str({ min: 1, max: 150 }) })),
		stop: method(Stop),
	},
});
