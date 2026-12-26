// Привязка страницы (этап Л5, F15): выбранная дорожка, свой файл и сдвиг у видео на этой странице.
// Ключ видео `web:<хеш>` для этого не годится: он зависит от выбранной дорожки, а у видео без
// английских субтитров его нет вовсе. Поэтому ключ — сайт, адрес страницы и длина видео.
// Хранится в `storage.local`; без `#imports`, чтобы модуль брали тесты.

export const PINS_KEY = "words-ex:web-pins";
/** Сколько привязок храним: лишние — самые старые. */
export const PINS_MAX = 300;

export interface Pin {
	/** `contentKey` выбранной дорожки: адреса файлов у kinogo и Alloha меняются при каждой загрузке. */
	pick?: string;
	/** Язык выбранной дорожки, если он не изучается (этап 32): по нему фон держит словарь. */
	pickLang?: string;
	/**
	 * Свой файл: реплики лежат в `tracks` под `web:<hash>:<lang>.file`. `lang` — язык файла (Я2b-2);
	 * у привязок до него его нет — английский.
	 */
	file?: { hash: string; name: string; cues: number; lang?: string };
	/** Сдвиг субтитров, мс (`core/offset.ts`). */
	offsetMs?: number;
	/** Когда менялась, мс. */
	at: number;
}

export type PinBody = Omit<Pin, "at">;

/** `site|адрес без #…|длина в секундах`; длина неизвестна — привязки нет. */
export function pinKey(
	site: string,
	pageUrl: string,
	durationMs: number,
): string | null {
	if (!(durationMs > 0)) return null;
	return `${site}|${pageUrl.split("#")[0]}|${Math.round(durationMs / 1000)}`;
}

/** Выбор дорожки из привязки — для новой записи. */
export const pickOf = (
	pin: Pick<Pin, "pick" | "pickLang"> | null | undefined,
): Pick<Pin, "pick" | "pickLang"> =>
	pin?.pick
		? { pick: pin.pick, ...(pin.pickLang && { pickLang: pin.pickLang }) }
		: {};

/** Языки, которые человек сам выбрал на сайтах: чужая дорожка или свой файл (этап 32). */
export function pinnedLangs(v: unknown): string[] {
	if (!isObject(v)) return [];
	return [
		...new Set(
			Object.values(v).flatMap((pin) =>
				[pin?.pickLang, pin?.file?.lang].filter((l) => typeof l === "string"),
			),
		),
	];
}

const isEmpty = (body: PinBody) => !body.pick && !body.file && !body.offsetMs;

/** Новый объект привязок: пустая запись удаляется, лишние старые — тоже. Исходный не меняется. */
export function putPin(
	all: Record<string, Pin>,
	key: string,
	body: PinBody,
	at: number,
): Record<string, Pin> {
	const next = { ...all };
	if (isEmpty(body)) delete next[key];
	else
		next[key] = {
			...pickOf(body),
			...(body.file && { file: body.file }),
			...(body.offsetMs && { offsetMs: body.offsetMs }),
			at,
		};
	const keys = Object.keys(next);
	if (keys.length > PINS_MAX) {
		const oldest = keys
			.sort((a, b) => (next[a]?.at ?? 0) - (next[b]?.at ?? 0))
			.slice(0, keys.length - PINS_MAX);
		for (const old of oldest) delete next[old];
	}
	return next;
}

export interface PinStore {
	get(key: string): Promise<Pin | null>;
	/** Заменяет привязку целиком: чего нет в `body`, того нет и в записи. */
	set(key: string, body: PinBody): Promise<void>;
}

interface Area {
	get(key: string): Promise<Record<string, unknown>>;
	set(values: Record<string, unknown>): Promise<void>;
}

const isObject = (v: unknown): v is Record<string, Pin> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** Привязки в `storage.local` (или подделке в тестах). */
export function createPinStore(
	area: Area,
	now: () => number = Date.now,
): PinStore {
	const readAll = async () => {
		const stored = (await area.get(PINS_KEY))[PINS_KEY];
		return isObject(stored) ? stored : {};
	};
	return {
		async get(key) {
			return (await readAll())[key] ?? null;
		},
		async set(key, body) {
			const next = putPin(await readAll(), key, body, now());
			await area.set({ [PINS_KEY]: next });
		},
	};
}
