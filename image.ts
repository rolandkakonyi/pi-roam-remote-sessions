import { checkValue, obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";
import { defineMentionType, mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import type { MentionTypeWorker } from "@earendil-works/pi-roam/v1/worker/mentions";
import { remoteSessions } from "./plugin.ts";

const Image = obj({
	mimeType: oneOf("image/png", "image/jpeg", "image/gif", "image/webp"),
	data: str({ min: 1, max: 8 * 1024 * 1024 }),
});
type Image = Static<typeof Image>;

// A person's native submit takes text and mentions. Keep images in the message, not in the project.
export const RemoteImage = defineMentionType(remoteSessions.id("image"), Image);

export function rasterType(bytes: Buffer) {
	const head = bytes.toString("latin1", 0, 12);
	if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
	if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
	if (/^GIF8[79]a/.test(head)) return "image/gif";
	if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
	if (/^ftypavi[fs]$/.test(head.slice(4))) return "image/avif";
	if (head.startsWith("BM") && bytes.length >= 26 && bytes.readUInt32LE(2) === bytes.length) return "image/bmp";
	if (head.startsWith("\x00\x00\x01\x00") && bytes.length >= 22) return "image/x-icon";
}

function imageBytes({ mimeType, data }: Image): number {
	const bytes = Buffer.from(data, "base64");
	return bytes.toString("base64") === data && rasterType(bytes) === mimeType ? bytes.length : 0;
}

export function imageParts(images: { mimeType: string; data: string }[]) {
	if (images.length > 4) throw new Error("At most four images per message.");
	let remaining = 6 * 1024 * 1024;
	return images.map((image, index) => {
		if (checkValue(Image, image) !== undefined) throw new Error("Expected a PNG, JPEG, GIF or WebP image up to 6 MiB.");
		const subject = image as Image;
		const size = imageBytes(subject);
		if (!size) throw new Error("Invalid image data.");
		remaining -= size;
		if (remaining < 0) throw new Error("Images exceed 6 MiB in total.");
		return mentionPart(RemoteImage, subject, `image-${index + 1}`);
	});
}

export const imageExpander: MentionTypeWorker<Image> = {
	ids: () => [],
	available: () => ({ kind: "readable" }),
	expand: async (image, _at, budget) => {
		if (!budget.images || !imageBytes(image)) return { kind: "failed", reason: "Image unavailable" };
		return { kind: "expanded", attributes: [], content: [{ type: "image", ...image }] };
	},
};
