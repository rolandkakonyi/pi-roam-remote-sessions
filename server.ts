import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { Pairing } from "./contract.ts";
import { Invitations } from "./invitations.ts";
import { SidebarRows } from "./session-index.ts";

export default defineFacet((host) => {
	serveSelections(host, [SidebarRows]);
	const invitations = new Invitations();
	host.serve(
		Pairing,
		(_params, principal) => {
			if (principal.kind !== "person") throw new Error("Pairing requires an owner.");
			return {
				invite: async () => invitations.invite(principal.person),
				cancel: async () => {
					invitations.cancel(principal.person);
					return null;
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
});
