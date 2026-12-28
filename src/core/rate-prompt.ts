import { type ReadonlySignal, signal } from "@preact/signals";

// Просьба оценить расширение (этап 37c, DECISIONS п. 316): после 10 разных видео с готовым
// переводом — звёздочка справа, когда видео кончилось. Счётчик живёт только в этом браузере.

/** Через сколько разных видео спрашивать; «Later» — ещё через столько же. */
export const RATE_EVERY = 10;
/** Звёздочку не тронули на стольких видео подряд — считаем это «Later». */
export const RATE_SHOWS = 3;
/** Перевод готов: пара фраз без перевода (сбой пачки) видео не отменяет. */
export const RATE_SHARE = 0.9;

export interface RateState {
	/** Разные видео с готовым переводом; после ответа «навсегда» — пусто. */
	videos: readonly string[];
	/** Спросить, когда видео станет столько. */
	next: number;
	/** Сколько видео подряд звёздочку показали, а ответа нет. */
	shown: number;
	/** «Rate» или «Don’t ask again»: больше не спрашиваем и не считаем. */
	done: boolean;
}

export const RATE_START: RateState = {
	videos: [],
	next: RATE_EVERY,
	shown: 0,
	done: false,
};

/** Значение из `chrome.storage.local`; чужое или битое — с начала. */
export function rateState(raw: unknown): RateState {
	const v = raw as Partial<RateState> | null | undefined;
	if (!v || typeof v !== "object" || !Array.isArray(v.videos))
		return RATE_START;
	return {
		videos: v.videos.filter((key) => typeof key === "string"),
		next: typeof v.next === "number" ? v.next : RATE_EVERY,
		shown: typeof v.shown === "number" ? v.shown : 0,
		done: v.done === true,
	};
}

/** Перевод видео готов; то же видео второй раз не считается. */
export const rateCounted = (s: RateState, videoKey: string): RateState =>
	s.done || s.videos.includes(videoKey)
		? s
		: { ...s, videos: [...s.videos, videoKey] };

export const rateDue = (s: RateState) => !s.done && s.videos.length >= s.next;

export const rateLater = (s: RateState): RateState => ({
	...s,
	next: s.videos.length + RATE_EVERY,
	shown: 0,
});

export const rateNever = (): RateState => ({ ...RATE_START, done: true });

/** Звёздочку показали на новом видео. */
export const rateShown = (s: RateState): RateState =>
	s.shown + 1 >= RATE_SHOWS ? rateLater(s) : { ...s, shown: s.shown + 1 };

export interface RatePromptDeps {
	load(): Promise<unknown>;
	save(state: RateState): Promise<void>;
	/** Видео вкладки кончилось, Words EX включён, рекламы и другой плашки нет — его ключ. */
	endedVideo(): string | null;
	/** Мышь над вопросом — видео стоит; `resume: false` — забыть свою паузу. */
	hold(on: boolean, resume?: boolean): void;
	/** Открыть страницу расширения в магазине. */
	open(): void;
}

export function createRatePrompt(deps: RatePromptDeps) {
	/** Сколько видео уже с переводом; `null` — звёздочки нет. */
	const view = signal<number | null>(null);
	/** Видео, где уже спросили; `videos: null` — на нём ответили. */
	let asked: { videoKey: string; videos: number | null } | null = null;
	let busy = false;

	const read = async () => rateState(await deps.load());
	/** Читаем перед каждой записью: счёт мог вырасти в другой вкладке. */
	const change = async (next: (s: RateState) => RateState) => {
		const old = await read();
		const now = next(old);
		if (now !== old) await deps.save(now);
	};
	const answer = (next: (s: RateState) => RateState, resume: boolean) => {
		view.value = null;
		if (asked) asked = { ...asked, videos: null };
		deps.hold(false, resume);
		return change(next);
	};

	return {
		view: view as ReadonlySignal<number | null>,

		/** Проход перевода закончен; `share` — доля фраз с переводом. */
		translated: (videoKey: string, share: number) =>
			share >= RATE_SHARE
				? change((s) => rateCounted(s, videoKey))
				: Promise.resolve(),

		/** Раз в секунду: кончилось видео — звёздочка, началось другое — убрать. */
		async tick() {
			const videoKey = deps.endedVideo();
			// То же видео: реклама после конца или плашка записи прятали звёздочку — вернуть.
			view.value =
				videoKey !== null && asked?.videoKey === videoKey ? asked.videos : null;
			if (busy || videoKey === null || asked?.videoKey === videoKey) return;
			busy = true;
			try {
				const state = await read();
				if (!rateDue(state) || deps.endedVideo() !== videoKey) return;
				asked = { videoKey, videos: state.videos.length };
				view.value = state.videos.length;
				await deps.save(rateShown(state));
			} finally {
				busy = false;
			}
		},

		hover: (inside: boolean) => deps.hold(inside),
		rate() {
			deps.open();
			return answer(rateNever, false);
		},
		later: () => answer(rateLater, true),
		never: () => answer(rateNever, true),
	};
}

export type RatePrompt = ReturnType<typeof createRatePrompt>;
