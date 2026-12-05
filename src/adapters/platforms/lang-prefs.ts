import { computed, effect, type ReadonlySignal, signal } from "@preact/signals";
import { LEARNING_KEY, learningOf } from "../../core/i18n";
import type { LangCode } from "../../core/languages";
import type { LangPrefs } from "../../core/track-pick";
import type { Platform } from "../../core/video";
import { videoKey } from "../../core/video";
import { extensionSettings, onSettingsChange } from "../settings";
import {
	chosenLang,
	VIDEO_LANGS_KEY,
	type VideoLangs,
	videoLangsOf,
} from "./video-langs";

/**
 * Контент-скрипт (Я2a, Я2b): изучаемые языки и выбор в панели для открытого видео. Каждое изменение —
 * `send` для MAIN: тот не видит `chrome.storage`. Пока настройки не прочитаны — не шлёт ничего.
 */
export function watchLangPrefs(
	platform: Platform,
	videoId: ReadonlySignal<string | null>,
	send: (videoId: string, prefs: LangPrefs) => void,
): {
	learning: ReadonlySignal<readonly LangCode[] | null>;
	chosen: ReadonlySignal<LangCode | null>;
} {
	const learning = signal<readonly LangCode[] | null>(null);
	const videoLangs = signal<VideoLangs | null>(null);
	const read = () => {
		const settings = extensionSettings();
		void settings
			.get(LEARNING_KEY)
			.catch(() => undefined)
			.then((v) => {
				learning.value = learningOf(v);
			});
		void settings
			.get(VIDEO_LANGS_KEY)
			.catch(() => undefined)
			.then((v) => {
				videoLangs.value = videoLangsOf(v);
			});
	};
	read();
	onSettingsChange([LEARNING_KEY, VIDEO_LANGS_KEY], read);
	const chosen = computed(() => {
		const id = videoId.value;
		const all = videoLangs.value;
		return id !== null && all ? chosenLang(all, videoKey(platform, id)) : null;
	});
	effect(() => {
		const id = videoId.value;
		const langs = learning.value;
		const pick = chosen.value;
		if (id === null || !langs || !videoLangs.value) return;
		send(id, { learning: langs, chosen: pick });
	});
	return { learning, chosen };
}
