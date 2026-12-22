import { int, method, obj, Server, str } from "@earendil-works/pi-roam/v1";
import { remoteSessions } from "./plugin.ts";

export const Pairing = remoteSessions.remote("pairing", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		invite: method(obj({}), obj({ code: str(), expiresAt: int() })),
		cancel: method(obj({})),
	},
});
