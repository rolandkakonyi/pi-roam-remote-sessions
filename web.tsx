import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages, PeerVault } from "./contract.ts";
import { registerMentions } from "./mention-web.tsx";
import { remoteSessions } from "./plugin.ts";
import { RemoteRail, RemoteScreen, sessionRoute } from "./rail.tsx";

const title = messages.message("title");

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, PeerVault, {
		title, icon: ComputerIcon, configuration: true,
		views: [{
			id: remoteSessions.view("sessions"), title, area: "main", route: sessionRoute, component: RemoteScreen,
		}],
	});
	self.contribute(CodingRailSections, [
		{ slot: "body", part: remoteSessions.id("sessions"), order: 30, component: RemoteRail },
	]);
	registerMentions(self);
});
