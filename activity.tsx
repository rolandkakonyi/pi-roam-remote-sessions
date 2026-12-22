import { Ticker } from "@earendil-works/elanor-react";
import {
	BuildIcon, ChevronRightIcon, DraftIcon, EditIcon, KeyboardArrowDownIcon, TerminalIcon,
	useMessageText, useRegistry,
} from "@earendil-works/pi-roam/v1/web";
import { ToolCards, WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import type { Line, Step } from "./protocol.ts";

// Group only for display. Keep the individual entry IDs for transcript paging and agent reads.
export function activityRows(entries: Line[]) {
	const rows: Line[] = [];
	for (const entry of entries) {
		const last = rows.at(-1);
		if (entry.steps?.length && last?.steps && !last.images?.length) {
			last.steps.push(...entry.steps);
			last.images = entry.images;
		} else {
			rows.push(entry.steps ? { ...entry, steps: [...entry.steps] } : entry);
		}
	}
	return rows;
}

// Only ask a local card for its count label. Its interactive views need a real local session and arguments.
function useSummary(steps: Step[]) {
	const cards = useRegistry(ToolCards);
	const text = useMessageText();
	const counts = new Map<string, number>();
	for (const { name } of steps) counts.set(name, (counts.get(name) ?? 0) + 1);
	return Array.from(counts, ([name, count], index) => {
		const summary = cards?.get(name)?.value.card.summary?.(count, index ? "later" : "first");
		if (!summary) return `${index ? "used" : "Used"} ${name}${count > 1 ? ` ${count} times` : ""}`;
		const { message } = summary;
		return text(message.params.length ? message : { ...message, params: [summary.count] });
	}).join(", ");
}

function StepLabel({ name, status }: Step) {
	const Icon = name === "bash" ? TerminalIcon : name === "read" ? DraftIcon
		: name === "edit" || name === "write" ? EditIcon : BuildIcon;
	return <>
		<Icon />
		<span style={{ fontWeight: "var(--semantic-font-weight-ui-selected)" }}>{name}</span>
		<span style={{ color: status === "error" ? "var(--semantic-color-text-negative)" : undefined }}>
			{" · "}{status === "error" ? "Failed" : status === "running" ? "Running" : "Done"}
		</span>
	</>;
}

function elapsed(steps: Step[]) {
	const start = steps[0]?.start;
	if (start === undefined) return null;
	const end = steps.reduce((latest, step) => Math.max(latest, step.end ?? latest), start);
	const seconds = Math.floor((end - start) / 1000);
	return <span>{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}</span>;
}

export function Activity({ steps }: { steps: Step[] }) {
	const [open, setOpen] = useState(false);
	const active = steps.some((step) => step.status === "running");
	const errors = steps.filter((step) => step.status === "error").length;
	const summary = useSummary(steps);
	return (
		<Ticker.Root active={active} live>
			<Ticker.Line data-remote-activity="" render={(props) => (
				<button {...props} type="button" aria-expanded={open} onClick={() => setOpen(!open)} />
			)}>
				{active && <WorkingMark working />}
				<Ticker.Viewport>
					{steps.map((step, index) => (
						<Ticker.Item key={index} value={String(index)} semantic={step.status === "error" ? "negative" : "neutral"}>
							<StepLabel {...step} />
						</Ticker.Item>
					))}
					{!active && <Ticker.Item value="done">
						{summary} · {steps.length} {steps.length === 1 ? "step" : "steps"}
						{errors > 0 && <span style={{ color: "var(--semantic-color-text-negative)" }}> · {errors} failed</span>}
					</Ticker.Item>}
				</Ticker.Viewport>
				<Ticker.End aria-hidden>
					{!active && elapsed(steps)}
					{open ? <KeyboardArrowDownIcon /> : <ChevronRightIcon />}
				</Ticker.End>
			</Ticker.Line>
			{open && <Ticker.Detail>
				{steps.map((step, index) => (
					<div key={index} style={{ display: "flex", gap: "var(--semantic-dimension-space-gap-small)", alignItems: "center" }}>
						<StepLabel {...step} />
					</div>
				))}
			</Ticker.Detail>}
		</Ticker.Root>
	);
}
