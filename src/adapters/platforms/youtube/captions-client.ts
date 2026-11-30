import { computed, effect, type ReadonlySignal, signal } from "@preact/signals";
import { BRIDGE, onBridge, postBridge } from "../bridge";
import type { Captions } from "./captions";
import type { BridgeMessage } from "./source";

/** Субтитры открытого видео от MAIN; данных ещё нет или они чужие — `null`. */
export function watchCaptions(
	videoId: ReadonlySignal<string | null>,
): ReadonlySignal<Captions | null> {
	const last = signal<Captions | null>(null);
	onBridge<BridgeMessage>((msg) => {
		if (msg.type !== "captions") return;
		const { videoId, kind, speechLang, title, durationMs } = msg;
		last.value = {
			videoId,
			kind,
			...(speechLang && { speechLang }),
			title,
			durationMs,
		};
	});
	effect(() => {
		// Контент-скрипт стартует позже MAIN: первое сообщение могло пройти мимо.
		if (videoId.value !== null)
			postBridge<BridgeMessage>({ source: BRIDGE, type: "captions-ask" });
	});
	return computed(() =>
		last.value?.videoId === videoId.value ? last.value : null,
	);
}
