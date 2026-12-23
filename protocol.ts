import { arr, bool, int, lit, obj, oneOf, opt, Question, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import { ChangesAction, ChangesResult } from "./changes-protocol.ts";
import { FilesAction, FilesResult, RasterData, RasterMime } from "./files-protocol.ts";
import { TerminalAction, TerminalResult } from "./terminal-protocol.ts";
import { SidebarGroups } from "./sidebar.ts";

const id = str({ min: 1, max: 200 });
const name = str({ min: 1, max: 500 });
const images = arr(obj({ mimeType: str({ max: 100 }), data: str() }));

export const durations = { quarter: 15, hour: 60, fourHours: 240, day: 1440 };
const Duration = oneOf("quarter", "hour", "fourHours", "day");
export type Duration = Static<typeof Duration>;

export const raster = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const previewIndex = int({ min: 0, max: 7 });
const Preview = obj({
	filename: str(), alt: str(), data: RasterData, mimeType: RasterMime,
});
export type Preview = Static<typeof Preview>;

export const Command = union([
	obj({ op: lit("pin"), session: id, pinned: bool() }),
	obj({ op: lit("terminal"), session: id, action: TerminalAction }),
	obj({ op: lit("files"), session: id, action: FilesAction }),
	obj({ op: lit("changes"), session: id, action: ChangesAction }),
	obj({ op: lit("preview"), session: id, entry: int({ min: 1 }), index: previewIndex }),
	obj({ op: lit("index") }),
	obj({ op: lit("inbox"), after: opt(id) }),
	obj({ op: lit("answer"), request: id, answer: Question.answer }),
	obj({ op: lit("decline"), request: id }),
	obj({
		op: lit("elevation"), request: id,
		decision: union([lit("decline"), obj({ workspace: id, duration: Duration })]),
	}),
	obj({ op: lit("models"), workspace: str() }),
	obj({ op: lit("create"), workspace: str(), name, model: opt(ModelChoice) }),
	obj({ op: lit("start"), workspace: str(), model: ModelChoice, text: str(), requestId: id, images: opt(images) }),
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

const InboxAccess = oneOf("questions", "elevations");
export type InboxAccess = Static<typeof InboxAccess>;
const InboxItem = obj({
	request: id, asker: str(), place: str(), raisedAt: int(), expiresAt: int(),
	type: str(), question: opt(Question.input), why: opt(str()),
	elevation: opt(obj({ workspace: id, session: id, renewal: bool() })),
});
export type InboxItem = Static<typeof InboxItem>;

const Line = obj({
	id: int(), role: oneOf("user", "assistant", "tool", "system"), text: str(),
	pending: opt(bool()), images: opt(images), steps: opt(arr(Step)), request: opt(InboxItem),
});
export type Line = Static<typeof Line>;

const PaneAccess = obj({ files: bool(), terminal: bool() });
export type PaneAccess = Static<typeof PaneAccess>;

export const Reply = union([
	obj({ kind: lit("terminal"), result: TerminalResult }),
	obj({ kind: lit("files"), result: FilesResult }),
	obj({ kind: lit("changes"), result: ChangesResult }),
	obj({ kind: lit("preview"), picture: opt(Preview), next: opt(previewIndex) }),
	obj({ kind: lit("index"), groups: SidebarGroups, waiting: opt(int({ min: 0 })) }),
	obj({ kind: lit("inbox"), rows: arr(InboxItem), next: opt(id) }),
	obj({ kind: lit("models"), models: arr(ProviderRows), defaultModel: opt(ModelChoice) }),
	obj({ kind: lit("created"), session: id, unsent: opt(bool()) }),
	obj({ kind: lit("view"), panes: opt(PaneAccess), inbox: opt(InboxAccess), working: bool(), entries: arr(Line), more: bool(), model: opt(ModelChoice) }),
	obj({ kind: lit("ok") }),
]);
export type Reply = Static<typeof Reply>;
