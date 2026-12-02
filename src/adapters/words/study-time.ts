import type { BridgeResult } from "../../core/ports";
import { localDay, type PracticeTime } from "../../core/practice/time";
import type { TimeItem } from "./native-bridge";

// Время Practice для Words (М10, BRIDGE.md «Время Practice»): суммы по дням и их отправка.
// Words получает сумму дня, а не прибавку: повтор и потерянный ответ счёт не портят.

export const STUDY_TIME_KEY = "words-ex:study-time";

/** Отправленные дни старше этого стираем: у Words они уже есть. */
const KEEP_DAYS = 30;
/** Чаще не шлём. */
export const PAUSE_MS = 60_000;
/** Записей в одной `time.put`. */
export const MAX_ITEMS = 400;
const DAY_SECONDS = 86_400;

interface Day extends Omit<PracticeTime, "nativeCode" | "learningCode"> {
	learningCode: string;
	nativeCode: string;
	/** Секунды, которые Words уже принял. */
	sent?: number;
}

interface State {
	device?: string;
	/** Когда отправляли в последний раз: фон MV3 засыпает, в памяти это не удержать. */
	triedAt?: number;
	days: Day[];
}

/** Одно значение хранилища; правка — под замком: вкладок с игрой бывает две. */
export interface TimeStore {
	read(): Promise<unknown>;
	write(value: State): Promise<void>;
	lock<T>(job: () => Promise<T>): Promise<T>;
}

const isDay = (v: unknown): v is string => {
	if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
	const date = new Date(`${v}T12:00:00Z`);
	// 30 февраля `Date` молча переносит на март.
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === v;
};
const isCount = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= 0;
const isCode = (v: unknown): v is string => typeof v === "string" && v !== "";

function isTime(raw: unknown): raw is Day {
	const item = (raw ?? {}) as Record<string, unknown>;
	return (
		isCode(item.learningCode) &&
		isCode(item.nativeCode) &&
		isDay(item.day) &&
		isCount(item.ms) &&
		(item.sent === undefined || isCount(item.sent))
	);
}

/** Негодное отбрасываем: из-за одной записи Words отверг бы всю отправку. */
function stateOf(raw: unknown): State {
	const { device, triedAt, days } = (raw ?? {}) as Record<string, unknown>;
	return {
		...(isCode(device) && device.length <= 64 && { device }),
		...(isCount(triedAt) && { triedAt }),
		days: Array.isArray(days) ? days.filter(isTime) : [],
	};
}

const secondsOf = (ms: number) => Math.min(DAY_SECONDS, Math.round(ms) / 1000);
const isNews = ({ ms, sent = 0 }: Day) => secondsOf(ms) > sent;

const sameDay = (
	a: Pick<Day, "learningCode" | "nativeCode" | "day">,
	b: typeof a,
) =>
	a.day === b.day &&
	a.learningCode === b.learningCode &&
	a.nativeCode === b.nativeCode;

function recent(days: readonly Day[], now: number): Day[] {
	const from = new Date(now);
	from.setDate(from.getDate() - KEEP_DAYS);
	const oldest = localDay(from.getTime());
	return days.filter((day) => day.day >= oldest || isNews(day));
}

/** Прибавить время ответа к его дню. */
export function addTime(
	store: TimeStore,
	time: unknown,
	newDevice: () => string = () => crypto.randomUUID(),
	now: () => number = Date.now,
): Promise<void> {
	return store.lock(async () => {
		if (!isTime(time)) throw new Error("время Practice не по форме");
		const { learningCode, nativeCode, day, ms } = time;
		const state = stateOf(await store.read());
		const days = recent(state.days, now());
		const old = days.find((other) => sameDay(other, time));
		await store.write({
			...state,
			device: state.device ?? newDevice(),
			days: old
				? days.map((d) => (d === old ? { ...d, ms: d.ms + ms } : d))
				: [...days, { learningCode, nativeCode, day, ms }],
		});
	});
}

export function createTimeSync(deps: {
	store: TimeStore;
	put(
		device: string,
		items: TimeItem[],
	): Promise<BridgeResult<{ queued: string }>>;
	now?: () => number;
	log?: (message: string) => void;
}): {
	/** `hello` ответил: `features` — что Words умеет. */
	hello(features: readonly string[] | undefined): Promise<void>;
} {
	const { store } = deps;
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((message: string) => console.info(message));

	/** Что отправить; нечего или рано — `null`. */
	const take = () =>
		store.lock(async () => {
			const state = stateOf(await store.read());
			const { device, triedAt, days } = state;
			const at = now();
			const news = days.filter(isNews);
			if (!device || !news.length) return null;
			// Часы перевели назад — не ждём.
			if (triedAt !== undefined && at >= triedAt && at - triedAt < PAUSE_MS)
				return null;
			await store.write({ ...state, triedAt: at, days: recent(days, at) });
			const items = news.map(
				({ learningCode, nativeCode, day, ms }): TimeItem => ({
					learningCode,
					nativeCode,
					day,
					seconds: secondsOf(ms),
				}),
			);
			return { device, items };
		});

	/** Принято. Ответ, записанный во время отправки, остаётся новостью: отмечаем то, что ушло. */
	const mark = (items: readonly TimeItem[]) =>
		store.lock(async () => {
			const state = stateOf(await store.read());
			const days = state.days.map((day) => {
				const item = items.find((one) => sameDay(one, day));
				return item ? { ...day, sent: item.seconds } : day;
			});
			await store.write({ ...state, days: recent(days, now()) });
		});

	const flush = async () => {
		const out = await take();
		if (!out) return;
		for (let i = 0; i < out.items.length; i += MAX_ITEMS) {
			const items = out.items.slice(i, i + MAX_ITEMS);
			const result = await deps.put(out.device, items);
			if (!result.ok) {
				log(`[Words EX] время Practice не ушло в Words: ${result.code}`);
				return;
			}
			await mark(items);
		}
		log(`[Words EX] время Practice ушло в Words, дней: ${out.items.length}`);
	};

	// Один проход за раз.
	let chain: Promise<void> = Promise.resolve();
	return {
		hello(features) {
			if (!features?.includes("time")) return chain;
			chain = chain
				.then(flush)
				.catch((error: unknown) =>
					console.warn("[Words EX] время Practice", error),
				);
			return chain;
		},
	};
}
