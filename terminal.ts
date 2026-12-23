import { type Ctx, type PiRoamPrincipal, type SessionId, until, untilAborted, uuidv7, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { callerKey, callerOfPrincipal, type RemoteTerminal, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import {
	machineAnswer, machineAvailable, type MachineKeep, reachMachine,
} from "@earendil-works/pi-roam/v1/server/environments";
import { sessionLocation } from "./session-files.ts";
import type { TerminalAction, TerminalResult } from "./terminal-protocol.ts";

type Context = Ctx<PiRoamPrincipal>;
const history = 256 * 1024;

// One bounded, byte-addressed replay window. Polls never consume another viewer's output.
class Screen {
	readonly id = uuidv7();
	readonly lifetime = new AbortController();
	readonly bytes = Buffer.alloc(history);
	end = 0;
	exit?: number;
	process?: RemoteTerminal;

	append(chunk: Uint8Array) {
		const part = chunk.subarray(-history);
		this.end += chunk.length;
		const start = (this.end - part.length) % history;
		const split = history - start;
		this.bytes.set(part.subarray(0, split), start);
		this.bytes.set(part.subarray(split), 0);
	}

	read(offset: number): TerminalResult {
		const from = Math.min(this.end, Math.max(offset, this.end - history));
		const start = from % history;
		const end = start + this.end - from;
		const bytes = end <= history ? this.bytes.subarray(start, end)
			: Buffer.concat([this.bytes.subarray(start), this.bytes.subarray(0, end - history)]);
		return { kind: "screen", id: this.id, from, data: bytes.toString("base64"), exit: this.exit };
	}
}

// An attachment lives on the originating Pi, not in an HTTP request or the connecting page.
// Deliberately not daemon-kept: an unloaded plugin must not leave unmanageable shells behind.
export class Shells {
	readonly #open = new Map<string, { grant: string; session: SessionId; machine: string; screen: Screen }>();

	#context?: Context;

	async serve(ctx: Context) {
		this.#context = ctx;
		await untilAborted(ctx);
		this.#context = undefined;
		for (const key of this.#open.keys()) this.#close(key);
	}

	// A session can also disappear from its own Pi while no browser is attached.
	async #watch(key: string, session: SessionId, screen: Screen, person: ReturnType<typeof callerKey>) {
		try {
			const root = this.#context;
			if (!root) return;
			const ctx = withAbortSignal(screen.lifetime.signal, root);
			const access = await root.get(SessionAccess, { session, callerKey: person });
			try {
				await until(access.answer, (answer) => answer === null, ctx);
			} finally {
				access.release();
			}
		} catch {
			// Cancellation and an inaccessible session both end the attachment.
		} finally {
			if (this.#open.get(key)?.screen === screen) this.#close(key);
		}
	}

	#close(key: string) {
		const shell = this.#open.get(key);
		this.#open.delete(key);
		shell?.screen.lifetime.abort();
		shell?.screen.process?.close();
	}

	revoke(grant: string) {
		for (const [key, shell] of this.#open) if (shell.grant === grant) this.#close(key);
	}

	archive(session: string) {
		for (const [key, shell] of this.#open) if (shell.session === session) this.#close(key);
	}

	async handle(
		ctx: Context, server: Context, machines: MachineKeep, grant: string, session: SessionId, action: TerminalAction,
	): Promise<TerminalResult> {
		if (ctx.principal?.kind !== "person") throw new Error("Person required.");
		const key = `${grant}:${session}`;
		const { machine, folder } = await sessionLocation(ctx, server, session);
		const things = await server.get(Things, {});
		const caller = callerOfPrincipal(ctx.principal);
		if (!machineAvailable(caller, await machineAnswer(things, session, machine, caller, server))) {
			this.#close(key);
			return { kind: "unavailable" };
		}
		const shell = this.#open.get(key);
		if (shell && machine !== shell.machine) this.#close(key);
		const current = this.#open.get(key)?.screen;
		if (action.kind === "close") {
			if (current?.id === action.id) this.#close(key);
			return { kind: "empty" };
		}
		if (action.kind === "sync") {
			if (!current?.process || action.id !== current.id) return { kind: "empty" };
			if (current.exit === undefined) {
				if (action.size) current.process.resize(action.size.cols, action.size.rows);
				if (action.input) current.process.write(action.input);
			}
			return current.read(action.offset);
		}
		if (current) return current.read(0);
		if (action.kind !== "start") return { kind: "empty" };
		const host = await reachMachine(things, machines, session, machine, server);
		if (!host?.terminals) return { kind: "unavailable" };
		const screen = new Screen();
		if (this.#open.has(key)) return { kind: "unavailable" };
		this.#open.set(key, { grant, session, machine, screen });
		void this.#watch(key, session, screen, callerKey(ctx.principal));
		try {
			const tty = await host.terminals.open({
				cwd: folder, ...action.size, env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
				onData: (data) => screen.append(data),
			});
			screen.process = tty;
			void tty.exited.then((code) => { screen.exit = code; }, () => { screen.exit = -1; });
			if (this.#open.get(key)?.screen === screen) return screen.read(0);
			tty.close();
		} catch {
			if (this.#open.get(key)?.screen === screen) this.#close(key);
		}
		return { kind: "unavailable" };
	}
}
