import type { ExportClip } from "../../core/export";

/** Играет клип в панели (F7: «Проиграть» по записанному звуку). */
export function playClip(clip: ExportClip): Promise<void> {
	const url = URL.createObjectURL(
		new Blob([new Uint8Array(clip.bytes)], {
			type: clip.ext === "wav" ? "audio/wav" : "audio/mp4",
		}),
	);
	const audio = new Audio(url);
	audio.addEventListener("ended", () => URL.revokeObjectURL(url));
	return audio.play();
}
