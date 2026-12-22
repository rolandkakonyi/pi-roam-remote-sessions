import { Button, Heading, Stack, TextArea } from "@earendil-works/elanor-react";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ActionRow, ConfirmPopover, ErrorLine, homePath, RowList, RowNote } from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useState } from "react";
import type { Outcome, Peer } from "./contract.ts";
import type { Command, InboxItem } from "./protocol.ts";
import { usePoll } from "./use-poll.ts";

type Page = Extract<Outcome, { kind: "inbox" }>;
type Props = {
	peer: Peer;
	call: (command: Command) => Promise<Outcome>;
	refresh: () => void;
};

export function RemoteInbox({ peer, call, refresh }: Props) {
	const [after, setAfter] = useState<string>();
	const [page, setPage] = useState<Page | null>();
	const [selected, select] = useState<string>();
	const read = useCallback(async (current: () => boolean) => {
		const result = await call({ op: "inbox", after });
		if (current()) setPage(result.kind === "inbox" ? result : null);
	}, [call, after]);
	const reload = usePoll(true, read, 5_000);
	function browse(cursor?: string) {
		setAfter(cursor);
		setPage(undefined);
		select(undefined);
	}
	const item = page?.rows.find((row) => row.request === selected);
	return (
		<section aria-label="Remote Inbox" style={{ height: "100%", overflow: "auto", overflowWrap: "anywhere" }}>
			<TranscriptColumn>
				<Stack align="stretch" gap="large">
					<Heading level={2}>Inbox · {peer.name}</Heading>
					{page === null && <ErrorLine text="Could not read this Inbox. Check sharing on the other Pi." />}
					{page === undefined && <output>Loading…</output>}
					{page && !page.rows.length && <output>{after ? "No older requests." : "No pending requests."}</output>}
					{item && <Button hierarchy="tertiary" onClick={() => select(undefined)}>All requests</Button>}
					{item && <Detail key={item.request} item={item} peer={peer} call={call}
						refresh={() => { select(undefined); reload(); refresh(); }} />}
					{!item && page && page.rows.length > 0 && (
						<RowList>
							{page.rows.map((row) => (
								<ActionRow key={row.request} plain
									label={<span style={{ whiteSpace: "normal" }}>
										{row.question?.question ?? row.type}<br />
										<small>{row.asker} · {row.place} · {new Date(row.raisedAt).toLocaleString()}</small>
									</span>}
									onChoose={() => select(row.request)} />
							))}
						</RowList>
					)}
					<Stack direction="row">
						{!item && after && <Button hierarchy="tertiary" onClick={() => browse()}>Newest</Button>}
						{!item && page?.next && <Button hierarchy="tertiary" onClick={() => browse(page.next)}>Older requests</Button>}
					</Stack>
				</Stack>
			</TranscriptColumn>
		</section>
	);
}

function Detail({ item, peer, call, refresh }: Props & { item: InboxItem }) {
	const [text, setText] = useState("");
	const [pending, setPending] = useState(false);
	const [failed, setFailed] = useState(false);
	const { request, question } = item;
	async function respond(decline: boolean) {
		if (pending) return;
		setPending(true);
		const result = await call(decline ? { op: "decline", request } : { op: "answer", request, answer: { text } });
		if (result.kind === "ok") refresh();
		else {
			setFailed(true);
			setPending(false);
		}
	}
	const path = homePath(["~inbox", request], CodingApp);
	return (
		<Stack align="stretch" gap="small">
			<RowNote>{item.asker} · {item.place} · Expires {new Date(item.expiresAt).toLocaleString()}</RowNote>
			{question ? (
				<>
					<strong style={{ whiteSpace: "pre-wrap" }}>{question.question}</strong>
					{item.why && <div style={{ whiteSpace: "pre-wrap" }}>{item.why}</div>}
					{question.choices ? [...new Set(question.choices)].map((choice) => (
						<Button key={choice} disabled={pending} aria-pressed={text === choice}
							hierarchy={text === choice ? "primary" : "secondary"}
							style={{ height: "auto", whiteSpace: "pre-wrap" }}
							onClick={() => setText(choice)}>{choice}</Button>
					)) : <TextArea aria-label="Your answer" value={text} onValueChange={setText} rows={4}
						maxLength={4000} disabled={pending} />}
					<RowNote>Replies go to {peer.name} as its sharing owner. Never enter secrets here.</RowNote>
					{failed && <ErrorLine text="Reply not confirmed. Check the original request before retrying." />}
					<Stack direction="row" align="center">
						<Button disabled={!text.trim() || pending} onClick={() => void respond(false)}>Answer</Button>
						<ConfirmPopover trigger={<Button disabled={pending} hierarchy="tertiary">Decline</Button>}
							title="Decline this question?" act="Decline" text={question.question}
							onConfirm={() => respond(true)} />
					</Stack>
				</>
			) : <RowNote>Review this request using its original form on {peer.name}.</RowNote>}
			<a href={peer.origin + path} target="_blank" rel="noopener noreferrer">Open on {peer.name}</a>
		</Stack>
	);
}
