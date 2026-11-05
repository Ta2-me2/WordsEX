/** Класс `#movie_player`, пока идёт реклама (F1). */
export const AD_CLASS = "ad-showing";

export const isAdShowing = (el: Element) => el.classList.contains(AD_CLASS);

/** Ждёт конца рекламы (F1). `false` — ожидание отменено (`alive()` стал false). */
export function whenNoAd(
	isAd: () => boolean,
	alive: () => boolean,
	pollMs = 250,
): Promise<boolean> {
	if (!isAd()) return Promise.resolve(alive());
	return new Promise((resolve) => {
		const timer = setInterval(() => {
			if (!alive()) {
				clearInterval(timer);
				resolve(false);
			} else if (!isAd()) {
				clearInterval(timer);
				resolve(true);
			}
		}, pollMs);
	});
}
