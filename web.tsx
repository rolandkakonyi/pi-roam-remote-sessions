import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { componentOf, Components, ComputerIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { projectSource } from "pi-roam-quick-session/contract.web";
import { messages, PeerVault } from "./contract.ts";
import { sessionRoute } from "./directory.ts";
import { registerMentions } from "./mention-web.tsx";
import { remoteSessions } from "./plugin.ts";
import { RemoteProjects } from "./quick-projects.tsx";
import { RemoteRail, RemoteScreen } from "./rail.tsx";
import { LocalPiPicker } from "./start.tsx";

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
	self.contribute(Components, [componentOf(projectSource(remoteSessions.name), RemoteProjects)]);
	composerPart(self, { slot: "footer", part: remoteSessions.id("pi-picker"), component: LocalPiPicker });
	registerMentions(self);
});
