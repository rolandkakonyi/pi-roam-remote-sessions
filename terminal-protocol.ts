import { int, lit, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";

const size = obj({ cols: int({ min: 2, max: 500 }), rows: int({ min: 1, max: 200 }) });
const id = str({ min: 1, max: 64 });
const offset = int({ min: 0 });
export const TerminalAction = union([
	obj({ kind: lit("attach") }),
	obj({ kind: lit("start"), size }),
	obj({ kind: lit("sync"), id, offset, input: opt(str({ max: 16384 })), size: opt(size) }),
	obj({ kind: lit("close"), id }),
]);
export type TerminalAction = Static<typeof TerminalAction>;

export const TerminalResult = union([
	obj({ kind: oneOf("empty", "unavailable") }),
	obj({ kind: lit("screen"), id, from: offset, data: str({ max: 400_000 }), exit: opt(int()) }),
]);
export type TerminalResult = Static<typeof TerminalResult>;
