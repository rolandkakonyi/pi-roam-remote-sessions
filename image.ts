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

function imageBytes({ mimeType, data }: Image): number {
	const bytes = Buffer.from(data, "base64");
	if (bytes.toString("base64") !== data) return 0;
	const head = bytes.toString("latin1", 0, 12);
	switch (mimeType) {
		case "image/png": return head.startsWith("\x89PNG\r\n\x1a\n") ? bytes.length : 0;
		case "image/jpeg": return head.startsWith("\xff\xd8\xff") ? bytes.length : 0;
		case "image/gif": return /^GIF8[79]a/.test(head) ? bytes.length : 0;
		case "image/webp": return head.startsWith("RIFF") && head.endsWith("WEBP") && head.length === 12 ? bytes.length : 0;
	}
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
