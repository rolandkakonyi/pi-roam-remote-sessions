import type { Ctx, FacetSelf, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { mentionExpander } from "@earendil-works/pi-roam/v1/worker/mentions";
import { Delegation } from "./delegation-contract.ts";
import { RemoteMention } from "./mention.ts";

async function allowed(peer: string, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const delegation = await ctx.get(Delegation, {});
	try {
		return await delegation.available({ peer }, ctx);
	} finally {
		delegation.release();
	}
}

export function registerWorkerMentions(self: FacetSelf): void {
	mentionExpander(self, RemoteMention, {
		ids: ({ peer, session }) => [["peer", peer], ["session", session]],
		available: async ({ peer }, _at, ctx) => ({ kind: await allowed(peer, ctx) ? "readable" : "unavailable" }),
		// Check again at send time. Only an explicit tool call may fetch remote content.
		expand: async ({ peer }, _at, _budget, ctx) => await allowed(peer, ctx)
			? { kind: "expanded", attributes: [], content: [] }
			: { kind: "unavailable", reason: "Remote access is not delegated to this session." },
	});
}
