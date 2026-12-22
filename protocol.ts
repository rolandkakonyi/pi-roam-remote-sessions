import { arr, bool, int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { SidebarGroups } from "./sidebar.ts";

const id = str({ min: 1, max: 200 });
const name = str({ min: 1, max: 500 });
const choice = { provider: id, model: str({ min: 1, max: 500 }) };
const Choice = obj(choice);
export type Choice = Static<typeof Choice>;
const images = arr(obj({ mimeType: str({ max: 100 }), data: str() }));

export const Command = union([
	obj({ op: lit("index") }),
	obj({ op: lit("models"), workspace: str() }),
	obj({ op: lit("create"), workspace: str(), name, model: opt(Choice) }),
	obj({ op: lit("view"), session: id, before: opt(int({ min: 1 })) }),
	obj({
		op: lit("send"), session: id, text: str(), requestId: id, images: opt(images),
		whenBusy: opt(oneOf("steer", "followUp")),
	}),
	obj({ op: lit("stop"), session: id }),
	obj({ op: lit("archive"), session: id }),
	obj({ op: lit("rename"), session: id, name }),
	obj({ op: lit("model"), session: id, model: Choice }),
]);
export type Command = Static<typeof Command>;

const Line = obj({
	id: int(), role: oneOf("user", "assistant", "tool", "system"), text: str(),
	pending: opt(bool()), images: opt(images),
});
export type Line = Static<typeof Line>;

export const Reply = union([
	obj({ kind: lit("index"), groups: SidebarGroups }),
	obj({ kind: lit("models"), models: arr(obj({ ...choice, name: str(), providerName: str() })) }),
	obj({ kind: lit("created"), session: id }),
	obj({ kind: lit("view"), working: bool(), entries: arr(Line), more: bool(), model: opt(Choice) }),
	obj({ kind: lit("ok") }),
]);
export type Reply = Static<typeof Reply>;
