import { arr, int, lit, obj, oneOf, opt, type Static, str, TypedPath, union } from "@earendil-works/pi-roam/v1";
import { FileEntryKind, FILES_PAGE, FILES_TEXT_MAX } from "@earendil-works/pi-roam/v1/files";

// Slash-delimited names relative to the main folder. An empty path opens the folder itself.
export const FilesAction = obj({ path: str({ max: 4096 }), offset: opt(int({ min: 0 })) });
export type FilesAction = Static<typeof FilesAction>;

export const RasterMime = oneOf("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/bmp", "image/x-icon");
export const RasterData = str({ max: 8 * 1024 * 1024 });

const size = int({ min: 0 });
const entry = obj({ name: str({ min: 1, max: 4096 }), kind: FileEntryKind, size });
export const FilesResult = union([
	obj({ kind: lit("directory"), path: TypedPath, entries: arr(entry, { max: FILES_PAGE }), count: int({ min: 0 }) }),
	obj({ kind: lit("text"), path: TypedPath, size, text: str({ max: FILES_TEXT_MAX }) }),
	obj({ kind: lit("image"), path: TypedPath, size, data: RasterData, mimeType: RasterMime }),
	obj({ kind: lit("unsupported"), path: TypedPath, size }),
	obj({ kind: lit("unavailable") }),
]);
export type FilesResult = Static<typeof FilesResult>;
