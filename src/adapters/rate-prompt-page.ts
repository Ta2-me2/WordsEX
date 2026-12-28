import { browser } from "#imports";
import type { PlayerControl } from "../core/ports";
import { createRatePrompt } from "../core/rate-prompt";
import { holdPlayer } from "./hold-player";
import { extensionSettings, RATE_KEY } from "./settings";

const RATE_CHANNEL = "words-ex:rate";
/** `video.ended` кадров не даёт, поэтому смотрим по часам. */
const POLL_MS = 1000;

/** Отзывы Words EX в магазине Chrome. */
export const storeReviews = (id: string) =>
	`https://chromewebstore.google.com/detail/${id}/reviews`;

/** Просьба оценить (этап 37c) на вкладке: конец видео — `ended` или кнопки конца серии сайта. */
export function attachRatePrompt(deps: {
	player: PlayerControl;
	video: () => HTMLVideoElement;
	/** Расширение включено, плеер главный, Practice закрыта. */
	enabled: () => boolean;
	videoKey: () => string | undefined;
	/** Сайт показывает свои кнопки конца серии (Netflix). */
	siteEnd?: () => boolean;
	/** На этом месте стоит плашка записи: звёздочка ждёт. */
	busy: () => boolean;
}) {
	const settings = extensionSettings();
	let ad = false;
	deps.player.onAd?.((value) => {
		ad = value;
	});
	const prompt = createRatePrompt({
		load: () => settings.get(RATE_KEY),
		save: (state) => settings.set(RATE_KEY, state),
		endedVideo: () =>
			deps.enabled() &&
			!ad &&
			!deps.busy() &&
			(deps.video().ended || deps.siteEnd?.())
				? (deps.videoKey() ?? null)
				: null,
		hold: holdPlayer(deps.player),
		// Вкладку открывает фон: плеер бывает в iframe, которому сайт запретил новые окна.
		open: () =>
			void browser.runtime
				.sendMessage({ channel: RATE_CHANNEL })
				.catch(() => undefined),
	});
	setInterval(() => void prompt.tick().catch(() => undefined), POLL_MS);
	return prompt;
}

/** Фон: открыть страницу отзывов. */
export function serveRate(): void {
	browser.runtime.onMessage.addListener((msg) => {
		if ((msg as { channel?: string } | undefined)?.channel !== RATE_CHANNEL)
			return;
		void browser.tabs.create({ url: storeReviews(browser.runtime.id) });
	});
}
