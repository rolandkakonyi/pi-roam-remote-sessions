import type { PersonId } from "@earendil-works/pi-roam/v1";
import { newToken } from "@earendil-works/pi-roam/v1/server";

const LIFETIME = 5 * 60_000;

// A new invitation replaces only the issuing owner's previous one.
// Nothing here survives a restart or plugin reload.
export class Invitations {
	readonly #pending = new Map<PersonId, { code: string; expiresAt: number }>();

	invite(owner: PersonId) {
		const invite = { code: newToken(), expiresAt: Date.now() + LIFETIME };
		this.#pending.set(owner, invite);
		return invite;
	}

	cancel(owner: PersonId) {
		this.#pending.delete(owner);
	}

	take(code: string): PersonId | undefined {
		const now = Date.now();
		for (const [owner, invite] of this.#pending) {
			if (invite.expiresAt <= now) {
				this.#pending.delete(owner);
			} else if (invite.code === code) {
				this.#pending.delete(owner);
				return owner;
			}
		}
		return undefined;
	}
}
