import { arr, bool, int, lit, obj, oneOf, opt, Question, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { SidebarGroups } from "./sidebar.ts";

const id = str({ min: 1, max: 200 });
const name = str({ min: 1, max: 500 });
const images = arr(obj({ mimeType: str({ max: 100 }), data: str() }));

export const Command = union([
	obj({ op: lit("index") }),
	obj({ op: lit("inbox"), after: opt(id) }),
	obj({ op: lit("answer"), request: id, answer: Question.answer }),
	obj({ op: lit("decline"), request: id }),
	obj({ op: lit("models"), workspace: str() }),
	obj({ op: lit("create"), workspace: str(), name, model: opt(ModelChoice) }),
	obj({ op: lit("view"), session: id, before: opt(int({ min: 1 })) }),
	obj({
		op: lit("send"), session: id, text: str(), requestId: id, images: opt(images),
		whenBusy: opt(oneOf("steer", "followUp")),
	}),
	obj({ op: lit("stop"), session: id }),
	obj({ op: lit("archive"), session: id }),
	obj({ op: lit("rename"), session: id, name }),
	obj({ op: lit("model"), session: id, model: ModelChoice }),
]);
export type Command = Static<typeof Command>;

const Step = obj({
	name: str(), status: oneOf("running", "done", "error"), start: opt(int()), end: opt(int()),
});
export type Step = Static<typeof Step>;

const Line = obj({
	id: int(), role: oneOf("user", "assistant", "tool", "system"), text: str(),
	pending: opt(bool()), images: opt(images), steps: opt(arr(Step)),
});
export type Line = Static<typeof Line>;

const InboxItem = obj({
	request: id, asker: str(), place: str(), raisedAt: int(), expiresAt: int(),
	type: str(), question: opt(Question.input), why: opt(str()),
});
export type InboxItem = Static<typeof InboxItem>;

export const Reply = union([
	obj({ kind: lit("index"), groups: SidebarGroups, waiting: opt(int({ min: 0 })) }),
	obj({ kind: lit("inbox"), rows: arr(InboxItem), next: opt(id) }),
	obj({ kind: lit("models"), models: arr(ProviderRows) }),
	obj({ kind: lit("created"), session: id }),
	obj({ kind: lit("view"), working: bool(), entries: arr(Line), more: bool(), model: opt(ModelChoice) }),
	obj({ kind: lit("ok") }),
]);
export type Reply = Static<typeof Reply>;
