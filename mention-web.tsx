import { type FacetSelf, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { LABEL_MAX, rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { ForumIcon, useAction, useHeld, useMe } from "@earendil-works/pi-roam/v1/web";
import { byRank, mentionType, type SourceItem, type SourceProps } from "@earendil-works/pi-roam/v1/web/mentions";
import { useEffect, useLayoutEffect, useState } from "react";
import { Pairing, type Peer } from "./contract.ts";
import { RemoteMention, type RemoteSubject } from "./mention.ts";
import { remoteSessions } from "./plugin.ts";

const messages = remoteSessions.messages({
	en: {
		title: "Remote sessions",
		description: (peer: string, session: string) => `Remote session · peer ${peer} · session ${session}`,
	},
}, "mentions");

export function registerMentions(self: FacetSelf): void {
	self.contribute(Translations, messages.translations);
	mentionType(self, RemoteMention, {
		title: messages.message("title"),
		icon: ForumIcon,
		source: RemoteSource,
		describe: ({ peer, session }) => messages.message("description", peer, session),
	});
}

function RemoteSource({ base, where, purpose, query, report }: SourceProps<RemoteSubject>) {
	const me = useMe();
	const session = base && purpose === "insert" && me?.kind === "person" && me.owner ? where.session : undefined;
	useLayoutEffect(() => {
		if (!session) report({ query, items: [], done: true });
	}, [session, query, report]);
	return session ? <Suggestions key={session} session={session} query={query} report={report} /> : null;
}

type SuggestionsProps = Pick<SourceProps<RemoteSubject>, "query" | "report"> & { session: SessionId };

// Read the server-filtered index once per picker, not once per keystroke.
function Suggestions({ session, query, report }: SuggestionsProps) {
	const hold = useHeld(Pairing, {}, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const { run } = useAction(held);
	const [peers, setPeers] = useState<Peer[]>();
	useEffect(() => {
		if (!held) return;
		void run((ctx) => held.plain.mentions({ session }, ctx)).then((result) => {
			setPeers(result.kind === "done" ? result.value : []);
		});
	}, [held, run, session]);
	useLayoutEffect(() => {
		const done = held ? peers !== undefined : hold.kind !== "loading";
		report({ query, items: held && peers ? matchingSessions(peers, query) : [], done });
	}, [held, hold.kind, peers, query, report]);
	return null;
}

function matchingSessions(peers: readonly Peer[], query: string): SourceItem<RemoteSubject>[] {
	// Like local sessions, require at least a substring match unless the query is empty.
	const minimum = query.trim() ? 50 : 1;
	const items: SourceItem<RemoteSubject>[] = [];
	for (const peer of peers) {
		const peerScore = rankLabel(query, peer.id);
		for (const group of peer.groups) {
			const groupScore = Math.max(peerScore, rankLabel(query, group.name));
			for (const session of group.sessions) {
				const label = `${peer.name}:${session.name || session.id}`.slice(0, LABEL_MAX);
				const score = Math.max(
					groupScore, rankLabel(query, label), rankLabel(query, session.name), rankLabel(query, session.id),
				);
				if (score < minimum) continue;
				items.push({
					key: `${peer.id}:${session.id}`,
					subject: { peer: peer.id, session: session.id },
					label, hint: `${group.name} · ${session.id}`, score,
				});
			}
		}
	}
	return items.sort(byRank).slice(0, 20);
}
