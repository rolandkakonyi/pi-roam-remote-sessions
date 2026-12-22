import assert from "node:assert/strict";
import { it } from "node:test";
import type { PersonId } from "@earendil-works/pi-roam/v1";
import { Invitations } from "../invitations.ts";

it("replaces, cancels and redeems an invitation only for its issuing owner", () => {
	const invitations = new Invitations();
	const first = "first" as PersonId;
	const second = "second" as PersonId;
	const replaced = invitations.invite(first);
	const cancelled = invitations.invite(second);
	const active = invitations.invite(first);
	invitations.cancel(second);
	assert.equal(invitations.take(replaced.code), undefined);
	assert.equal(invitations.take(cancelled.code), undefined);
	assert.equal(invitations.take("invalid"), undefined);
	assert.equal(invitations.take(active.code), first);
	assert.equal(invitations.take(active.code), undefined);
});

it("refuses an expired invitation", (t) => {
	const invitations = new Invitations();
	const invitation = invitations.invite("owner" as PersonId);
	t.mock.method(Date, "now", () => invitation.expiresAt);
	assert.equal(invitations.take(invitation.code), undefined);
});
