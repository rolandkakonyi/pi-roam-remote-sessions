import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveSelections } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { remoteSessions } from "./plugin.ts";

export const LiveSessions = remoteSessions.selection("live-sessions", {
	kinds: [SessionWorkspace],
	depth: "everything",
	sort: [{ by: "touchedAt", dir: "desc" }],
});

export default defineFacet((host) => {
	serveSelections(host, [LiveSessions]);
});
