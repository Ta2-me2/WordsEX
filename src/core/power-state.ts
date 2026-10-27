import { computed, effect, type ReadonlySignal, signal } from "@preact/signals";
import type { Mode } from "./navigation";

// Вкл/выкл и режим (F2, этап 3c, DECISIONS п. 108). Кнопка в плеере включает навсегда: все
// вкладки и видео, пока не выключишь. Клавиша E — только это видео, в последнем режиме.

/** Состояние: включено ли и в каком режиме. У выключенного `mode` — последний выбранный. */
export interface Power {
	on: boolean;
	mode: Mode;
}

export interface PowerState {
	enabled: ReadonlySignal<boolean>;
	mode: ReadonlySignal<Mode>;
	/** Состояние этого видео отличается от общего: включили или выключили клавишей E. */
	temporary: ReadonlySignal<boolean>;
	/** Сколько раз состояние меняли кнопкой и клавишами: по нему — подсказка поверх плеера. */
	touched: ReadonlySignal<number>;
	/** Кнопка в плеере: выкл → «всегда» → «на слух» → выкл. Навсегда, временное снимается. */
	cycle(): void;
	/** Клавиша E: включить это видео в последнем режиме или выключить его. */
	toggleVideo(): void;
	/** Крестик на вопросе о цене: выключить только это видео. */
	offForVideo(): void;
	/** H: режим того, что сейчас действует; запоминается как последний. */
	setMode(mode: Mode): void;
}

/** Общее состояние: в расширении — `chrome.storage.local`, его видят все вкладки. */
export interface PowerStore {
	load(): Promise<unknown>;
	/** `at` — когда записано: по нему вкладка отличает чужую запись от эха своей старой. */
	save(power: Power & { at: number }): Promise<void>;
	/** Состояние сменили в другой вкладке. */
	onChange(cb: (value: unknown) => void): void;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** `sessionStorage` страницы: он ровно «на вкладке» и общий для SPA-переходов (DECISIONS п. 30). */
export function pageSessionStorage(): Store | null {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
}

/** Временное состояние видео: только на этой вкладке, переживает перезагрузку. */
interface VideoPower extends Power {
	videoId: string;
}

const OFF: Power = { on: false, mode: "hear" };
const VIDEO_KEY = "words-ex:video";

function parsePower(raw: unknown): Power | null {
	if (!raw || typeof raw !== "object") return null;
	const { on, mode } = raw as Record<string, unknown>;
	return { on: on === true, mode: mode === "always" ? "always" : "hear" };
}

function readVideo(store: Store | null): VideoPower | null {
	try {
		const raw = JSON.parse(store?.getItem(VIDEO_KEY) ?? "null") as unknown;
		const power = parsePower(raw);
		const videoId = (raw as { videoId?: unknown } | null)?.videoId;
		return power && typeof videoId === "string" ? { ...power, videoId } : null;
	} catch {
		return null;
	}
}

const writtenAt = (raw: unknown) => {
	const at = (raw as { at?: unknown } | null)?.at;
	return typeof at === "number" ? at : 0;
};

const same = (a: Power, b: Power) => a.on === b.on && a.mode === b.mode;

/**
 * Состояние вкладки. `videoId` — открытое видео (по адресу страницы): временное включение
 * держится, пока оно то же. Пока общее состояние не прочиталось — выключено.
 */
export function createPowerState(deps: {
	store: PowerStore | null;
	/** `sessionStorage` страницы: временное состояние видео. */
	session: Store | null;
	videoId: ReadonlySignal<string | null>;
	now?: () => number;
}): PowerState {
	const { store, session, videoId, now = Date.now } = deps;
	const global = signal<Power>(OFF);
	const video = signal<VideoPower | null>(readVideo(session));
	let changed = false;
	// Время последней записи, которую знает вкладка. Своя запись возвращается и сюда через
	// `onChange`: два быстрых нажатия — эхо первого пришло бы после второго и откатило его.
	let lastAt = 0;
	const touched = signal(0);
	const touch = () => {
		touched.value++;
	};

	const ownVideo = computed(() => {
		const v = video.value;
		return v && v.videoId === videoId.value ? v : null;
	});
	const current = computed<Power>(() => ownVideo.value ?? global.value);

	const saveGlobal = (next: Power) => {
		changed = true;
		global.value = next;
		lastAt = Math.max(now(), lastAt + 1);
		store?.save({ ...next, at: lastAt }).catch((error: unknown) => {
			console.warn("[Words EX] состояние не сохранилось", error);
		});
	};
	// Временное, совпавшее с общим, не нужно: видео просто живёт по общему.
	const setVideo = (next: Power) => {
		const id = videoId.peek();
		if (!id) return;
		video.value = same(next, global.peek()) ? null : { ...next, videoId: id };
	};

	// Открыли другое видео — временное снимается: оно было только для того видео.
	effect(() => {
		const id = videoId.value;
		const v = video.peek();
		if (v && id && v.videoId !== id) video.value = null;
	});
	effect(() => {
		const v = video.value;
		try {
			if (v) session?.setItem(VIDEO_KEY, JSON.stringify(v));
			else session?.removeItem(VIDEO_KEY);
		} catch {}
	});
	store
		?.load()
		.catch(() => undefined)
		.then((raw) => {
			// Нажали раньше, чем прочиталось сохранённое, — нажатие главнее.
			const saved = parsePower(raw);
			if (changed || !saved) return;
			global.value = saved;
			lastAt = Math.max(lastAt, writtenAt(raw));
		});
	store?.onChange((raw) => {
		const saved = parsePower(raw);
		const at = writtenAt(raw);
		// Эхо своей записи или запись старше уже известной — не откатываемся к ней.
		if (!saved || at <= lastAt) return;
		lastAt = at;
		if (!same(saved, global.peek())) global.value = saved;
	});

	return {
		enabled: computed(() => current.value.on),
		mode: computed(() => current.value.mode),
		temporary: computed(() => ownVideo.value !== null),
		touched,
		cycle() {
			const { on, mode } = current.peek();
			video.value = null;
			saveGlobal(
				!on
					? { on: true, mode: "always" }
					: mode === "always"
						? { on: true, mode: "hear" }
						: { on: false, mode },
			);
			touch();
		},
		toggleVideo() {
			const { on, mode } = current.peek();
			setVideo(
				on ? { on: false, mode } : { on: true, mode: global.peek().mode },
			);
			touch();
		},
		offForVideo() {
			setVideo({ on: false, mode: current.peek().mode });
			touch();
		},
		setMode(mode) {
			const own = ownVideo.peek();
			if (own) video.value = { ...own, mode };
			if (global.peek().mode !== mode) saveGlobal({ ...global.peek(), mode });
			touch();
		},
	};
}
