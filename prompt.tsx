import { Chip, Composer, type ComposerValue, Dropdown } from "@earendil-works/elanor-react";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { plugin, usePopup } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker } from "@earendil-works/pi-roam/v1/web/providers";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import type { Outcome } from "./contract.ts";
import { remoteSessions } from "./plugin.ts";
import type { Command, Line, Reply } from "./protocol.ts";

type Offer = Extract<Reply, { kind: "models" }>;
type Models = Offer["models"];

export function useModels(call: (command: Command) => Promise<Outcome>, workspace: string | undefined) {
	const [offer, setOffer] = useState<Offer | null>();
	const [revision, retry] = useState(0);
	useEffect(() => {
		setOffer(undefined);
		if (!workspace) return;
		let active = true;
		void call({ op: "models", workspace }).catch(() => undefined).then((result) => {
			if (active) setOffer(result?.kind === "models" ? result : null);
		});
		return () => { active = false; };
	}, [workspace, call, revision]);
	return { offer, retryModels: () => retry((n) => n + 1) };
}

type Picture = NonNullable<Line["images"]>[number];
export type Draft = { text: string; pictures: (Picture & { size: number })[]; requestId?: string };
export const emptyDraft: Draft = { text: "", pictures: [] };
// If creation succeeded but the first send failed, retry inside that session, not by creating another one.
export const Unsent = plugin(remoteSessions.name).pageSlot<Draft | undefined>("unsent", { initial: undefined });

export const formats = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const row: CSSProperties = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 };

function Picker({ label, items, value, disabled, pick }: {
	label: string;
	items: { label: string; value: string }[];
	value: string;
	disabled: boolean;
	pick: (value: string) => void;
}) {
	const popup = usePopup();
	return (
		<Dropdown.Root<string> items={items} value={value} disabled={disabled} open={popup.open}
			onOpenChange={popup.onOpenChange} onValueChange={(next) => next !== null && next !== value && pick(next)}>
			<Dropdown.Trigger aria-label={label} density="compact" style={{ maxWidth: "100%" }}>
				<Dropdown.Value /><Dropdown.Icon />
			</Dropdown.Trigger>
			<Dropdown.Portal>
				<Dropdown.Positioner>
					<Dropdown.Popup>
						<Dropdown.List>
							{items.map((item) => (
								<Dropdown.Item key={item.value} value={item.value}>
									<Dropdown.ItemText>{item.label}</Dropdown.ItemText><Dropdown.ItemIndicator />
								</Dropdown.Item>
							))}
						</Dropdown.List>
					</Dropdown.Popup>
				</Dropdown.Positioner>
			</Dropdown.Portal>
		</Dropdown.Root>
	);
}

function readPicture(file: File): Promise<Picture & { size: number }> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve({ size: file.size, mimeType: file.type, data: String(reader.result).split(",")[1] });
		reader.onerror = reject;
		reader.readAsDataURL(file);
	});
}

export function FooterModel(props: { models: Models | undefined; value: ModelChoice | null; onChange?: (model: ModelChoice) => void }) {
	const actions = Composer.useActions();
	const touch = window.matchMedia("(pointer: coarse)").matches;
	return <ModelPicker {...props} variant="ghost" returnFocus={touch ? undefined : () => actions.focus({ at: "caret" })} />;
}

// Keep drafts and attachments in memory. Pi's session-bound composer uploads to a local workspace.
export function Prompt({ working = false, disabled, send, stop, footer, draft, change }: {
	draft: Draft;
	change: (draft: Draft) => void;
	footer: ReactNode;
	working?: boolean;
	disabled: boolean;
	send: (content: Omit<Extract<Command, { op: "send" }>, "op" | "session">) => Promise<boolean>;
	stop?: () => void;
}) {
	const { text, pictures } = draft;
	const value: ComposerValue = text ? [text] : [];
	const [reading, setReading] = useState(false);
	const [error, setError] = useState("");
	const [whenBusy, setWhenBusy] = useState<"followUp" | "steer">("followUp");
	const request = useRef<string | undefined>(draft.requestId);
	function edit(value: ComposerValue) {
		request.current = undefined;
		change({ text: value.join(""), pictures });
		setError("");
	}
	async function attach(files: File[]) {
		const bytes = [...pictures, ...files].reduce((total, file) => total + file.size, 0);
		if (files.some((file) => !formats.includes(file.type)) || files.length + pictures.length > 4 || bytes > 6 * 1024 * 1024) {
			setError("Attach up to four PNG, JPEG, GIF or WebP images, 6 MiB total.");
			return;
		}
		setReading(true);
		try {
			change({ text, pictures: [...pictures, ...await Promise.all(files.map(readPicture))] });
			request.current = undefined;
			setError("");
		} catch {
			setError("Could not read the selected images.");
		} finally {
			setReading(false);
		}
	}
	async function submit(value: ComposerValue) {
		const text = value.join("");
		if (disabled || reading || (!text.trim() && !pictures.length)) return;
		// Reuse the request ID for a retry if the reply was lost but the draft is unchanged.
		request.current ??= crypto.randomUUID();
		const images = pictures.map(({ mimeType, data }) => ({ mimeType, data }));
		if (await send({ text, requestId: request.current, images, whenBusy })) {
			change(emptyDraft);
			request.current = undefined;
			setWhenBusy("followUp");
		}
	}
	const empty = !text.trim() && !pictures.length;
	return (
		<Composer.Root value={value} toText={(value) => value.join("")} onValueChange={edit}
			onAttach={attach} onSubmit={submit} readOnly={disabled || reading}>
			<Composer.Panel style={{
				"--composer-hang": "calc(var(--transcript-composer-hang, 0) * var(--composer-text-inset))",
				paddingBlock: "var(--semantic-dimension-space-padding-small)",
			} as CSSProperties} onKeyDown={(event) => {
				if (event.key === "Escape" && working && empty && !disabled && !event.nativeEvent.isComposing && !event.defaultPrevented) {
					event.preventDefault();
					stop?.();
				}
			}}>
				{error && <div role="alert">{error}</div>}
				{pictures.length > 0 && <div style={row}>{pictures.map(({ mimeType, data }, index) => (
					<Chip.Root key={index}>
						<img alt={`Image ${index + 1}`} height={20} src={`data:${mimeType};base64,${data}`} />
						<Chip.Remove aria-label={`Remove image ${index + 1}`} disabled={disabled || reading} onClick={() => {
							change({ text, pictures: pictures.filter((_, n) => n !== index) });
							request.current = undefined;
							setError("");
						}} />
					</Chip.Root>
				))}</div>}
				<Composer.InputGroup>
					<Composer.Prompt aria-label="Message" placeholder="Message Pi…" />
					<Composer.Controls style={{ justifyContent: "flex-end" }}>
						<Composer.Attach style={{ marginInlineEnd: "auto" }} multiple accept={formats.join(",")} aria-label="Attach images" />
						{working && !empty && <Picker label="Send while working" value={whenBusy} disabled={disabled}
							items={[{ value: "followUp", label: "Follow up" }, { value: "steer", label: "Steer" }]}
							pick={(next) => {
								setWhenBusy(next === "steer" ? "steer" : "followUp");
								request.current = undefined;
							}} />}
						{working && empty
							? <Composer.Stop aria-label="Stop" disabled={disabled} onClick={stop} />
							: <Composer.Submit aria-label="Send" disabled={empty || disabled || reading} />}
					</Composer.Controls>
				</Composer.InputGroup>
				<Composer.Footer style={{ flexWrap: "wrap" }}>{footer}</Composer.Footer>
			</Composer.Panel>
		</Composer.Root>
	);
}
