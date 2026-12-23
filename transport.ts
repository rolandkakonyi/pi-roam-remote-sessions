import {
	checkValue, type Context, contribute, type Ctx, type FacetHost, lit, obj, opt, type PiRoamPrincipal,
	type Static, str, union,
} from "@earendil-works/pi-roam/v1";
import { Http, type HttpResponse, People, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections } from "@earendil-works/pi-roam/v1/server/environments";
import type { Outcome } from "./contract.ts";
import type { Invitations } from "./invitations.ts";
import { execute } from "./operations.ts";
import { isOwner, type Peers } from "./peers.ts";
import { remoteSessions } from "./plugin.ts";
import { Command, Reply } from "./protocol.ts";
import type { Shells } from "./terminal.ts";

const endpoint = remoteSessions.route("v1");
const secret = str({ min: 32, max: 200 });
const Agent = obj({ session: str({ min: 1, max: 200 }), name: str({ max: 500 }) });
const Request = union([
	obj({ kind: lit("pair"), code: secret, label: str({ min: 1, max: 100 }) }),
	obj({ kind: lit("call"), token: secret, command: Command, agent: opt(Agent) }),
]);
type Request = Static<typeof Request>;
const Paired = obj({ token: secret });
const MAX_BYTES = 12 * 1024 * 1024;

export function httpsOrigin(value: string) {
	const url = URL.parse(value);
	if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
		throw new Error("Enter the HTTPS address of a Pi, without a path or credentials.");
	}
	return url.origin;
}

// Credentials travel only in a POST body, never in the address, cookies, or a redirect.
async function post(origin: string, request: Request, ctx: Context) {
	const timeout = AbortSignal.timeout(20_000);
	const response = await fetch(httpsOrigin(origin) + endpoint, {
		method: "POST",
		redirect: "error",
		credentials: "omit",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(request),
		signal: ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, timeout]) : timeout,
	});
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (!response.body) throw new Error("Missing reply.");
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > MAX_BYTES) throw new Error("Remote response too large.");
		chunks.push(chunk);
	}
	const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
	return { status: response.status, value };
}

export async function exchange(origin: string, code: string, label: string, ctx: Context) {
	const response = await post(origin, { kind: "pair", code, label }, ctx).catch(() => undefined);
	if (response?.status !== 200 || checkValue(Paired, response.value) !== undefined) {
		throw new Error("Could not pair. Check the HTTPS address and use a fresh invitation.");
	}
	return (response.value as Static<typeof Paired>).token;
}

export async function requestSession(
	peer: { origin: string; token: string }, command: Command, ctx: Context, agent?: Static<typeof Agent>,
): Promise<Outcome> {
	const request: Request = { kind: "call", command, token: peer.token, ...(agent && { agent }) };
	try {
		const { status, value } = await post(peer.origin, request, ctx);
		if (status === 403 && value === "revoked") return { kind: "revoked", message: "Pairing revoked." };
		if (status === 200 && checkValue(Reply, value) === undefined) return value as Reply;
		if (status === 400 || status === 422) return { kind: "error", message: "The remote Pi could not complete this action." };
	} catch {
		// Network and parse errors can contain the endpoint or untrusted response fragments.
	}
	return { kind: "offline", message: "Cannot reach the remote Pi." };
}

function answer(status: number, value: string | Reply | { token: string }): HttpResponse {
	return { kind: "json", status, value, headers: { "Cache-Control": "no-store" } };
}

export function serveEndpoint(host: FacetHost<PiRoamPrincipal>, peers: Peers, invitations: Invitations, shells: Shells) {
	contribute(host, remoteSessions.id("endpoint"), (self) => {
		const runtime = self.registry(ServerRuntime);
		const machines = self.registry(MachineConnections);
		self.onLive((ctx) => shells.serve(ctx));

		async function handle(request: Request, ctx: Ctx<PiRoamPrincipal>) {
			if (request.kind === "pair") {
				const owner = invitations.take(request.code);
				if (!owner || !(await isOwner(owner, ctx))) return answer(403, "invalid");
				return answer(200, { token: await peers.grant(owner, request.label, ctx) });
			}

			const grant = await peers.authenticate(request.token, ctx);
			if (!grant) return answer(403, "revoked");
			const owner = await (await ctx.get(People, {})).named({ person: grant.owner }, ctx);
			if (!owner) return answer(403, "revoked");

			const { command, agent } = request;
			if (agent && !["index", "view", "create", "send", "stop"].includes(command.op)) return answer(400, "invalid");
			// A grant acts only as the person who issued it, never as the server's default owner.
			const reply = await runtime.value.host.root(
				(caller) => execute(caller, command, ctx, agent, grant.inbox, { machines: machines.value, shells, grant }),
				ctx, { principal: { kind: "person", ...owner } },
			);
			return answer(200, reply);
		}

		self.contribute(Http, {
			routes: {
				[`POST ${endpoint}`]: {
					public: true,
					handler: async (request, ctx) => {
						if (!request.origin.startsWith("https:") || request.headers.has("origin") ||
							request.headers.get("content-type") !== "application/json") return answer(400, "invalid");
						const body = await request.json(MAX_BYTES);
						if (checkValue(Request, body) !== undefined) return answer(400, "invalid");
						try {
							return await runtime.value.host.root((root) => handle(body as Request, root), ctx);
						} catch {
							return answer(422, "failed");
						}
					},
				},
			},
		});
	});
}
