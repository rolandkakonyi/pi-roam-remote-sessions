import { arr, checkValue, obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";

const Session = obj({
	id: str(),
	name: str(),
	status: oneOf("idle", "working", "failed", "stopped", "needs-you", "unread"),
});

export const SidebarGroups = arr(obj({ id: str(), name: str(), sessions: arr(Session) }));
export type SidebarGroups = Static<typeof SidebarGroups>;

export type SidebarState = {
	online: boolean;
	groups: SidebarGroups;
};

// Keep only the last successful index for this pairing. A revoked pairing isn't an outage.
export function updateSidebar(
	previous: SidebarState | undefined,
	result: { kind: "index"; groups: unknown } | { kind: "offline" } | { kind: "revoked" },
): SidebarState {
	if (result.kind === "revoked") return { online: false, groups: [] };
	if (result.kind === "index" && checkValue(SidebarGroups, result.groups) === undefined) {
		return { online: true, groups: result.groups as SidebarGroups };
	}
	return { online: false, groups: previous?.groups ?? [] };
}
