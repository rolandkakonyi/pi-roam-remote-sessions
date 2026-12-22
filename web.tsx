import { defineFacet } from "@earendil-works/pi-roam/v1";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { registerMentions } from "./mention-web.tsx";
import { remoteSessions } from "./plugin.ts";
import { RemoteRail } from "./rail.tsx";

export default defineFacet((_host, self) => {
	self.contribute(CodingRailSections, [
		{ slot: "body", part: remoteSessions.id("sessions"), order: 30, component: RemoteRail },
	]);
	registerMentions(self);
});
