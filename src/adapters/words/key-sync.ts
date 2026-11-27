import type { BridgeResult } from "../../core/ports";
import {
	ANTHROPIC_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	GEMINI_KEY,
} from "../settings";
import { normalizeBase } from "../translators/openai";
import type { KeyItem } from "./native-bridge";

// Ключи API из «Settings» — и в Words (27i-c, BRIDGE.md «Ключи из расширения», DECISIONS п. 242).
// Words кладёт их в Keychain и сам не включает. Модуль без `#imports`: браузер даёт вызывающий.

/**
 * Какие ключи ещё не ушли в Words: имена ключей хранилища, а не сами ключи. Нет значения —
 * очередь ещё не заводили: при первом запуске в неё встают уже сохранённые ключи.
 */
export const KEYS_PENDING_KEY = "words-ex:keys-pending";

/** Ключи, что уходят в Words. */
export const SYNCED_KEYS = [ANTHROPIC_KEY, GEMINI_KEY, CUSTOM_KEY];

// Адреса Claude и Gemini — `defaultAddress` из Words (`APIConnection.swift`).
const ANTHROPIC_ADDRESS = "https://api.anthropic.com";
const GEMINI_ADDRESS = "https://generativelanguage.googleapis.com/v1beta";

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Запись для Words по имени ключа; ключа нет или Custom API без адреса — `null`. */
export function keyItem(
	name: string,
	values: Record<string, unknown>,
): KeyItem | null {
	const key = text(values[name]);
	if (!key) return null;
	if (name === ANTHROPIC_KEY)
		return { provider: "anthropic", address: ANTHROPIC_ADDRESS, key };
	if (name === GEMINI_KEY)
		return { provider: "gemini", address: GEMINI_ADDRESS, key };
	if (name === CUSTOM_KEY) {
		const base = normalizeBase(text(values[CUSTOM_URL_KEY]));
		if (!base) return null;
		const model = text(values[CUSTOM_MODEL_KEY]);
		return { provider: "openai", address: base, ...(model && { model }), key };
	}
	return null;
}

/** Мост к Words умеет принимать ключи: последняя сверка — связь и `"keys"` в `features`. */
export function canSendKeys(link: unknown): boolean {
	const l = link as { link?: unknown; features?: unknown } | null | undefined;
	return (
		l?.link === "linked" &&
		Array.isArray(l.features) &&
		l.features.includes("keys")
	);
}

/** Имя провайдера для журнала: значения ключей в консоль не попадают. */
const providerOf = (name: string) =>
	name === ANTHROPIC_KEY
		? "anthropic"
		: name === GEMINI_KEY
			? "gemini"
			: "custom";

export interface KeySyncDeps {
	get(keys: string[]): Promise<Record<string, unknown>>;
	set(values: Record<string, unknown>): Promise<void>;
	/** Последнее состояние моста (`BRIDGE_KEY`). */
	link(): Promise<unknown>;
	put(items: KeyItem[]): Promise<BridgeResult<{ saved: number }>>;
	log?: (message: string) => void;
}

const VALUE_KEYS = [...SYNCED_KEYS, CUSTOM_URL_KEY, CUSTOM_MODEL_KEY];

export function createKeySync(deps: KeySyncDeps) {
	const log = deps.log ?? ((message: string) => console.info(message));

	const pendingOf = (values: Record<string, unknown>): string[] => {
		const raw = values[KEYS_PENDING_KEY];
		return Array.isArray(raw)
			? raw.filter((n): n is string => SYNCED_KEYS.includes(n))
			: [];
	};

	// Один проход за раз: смена ключа посреди отправки не теряется.
	let chain: Promise<void> = Promise.resolve();
	const serial = (job: () => Promise<void>) => {
		chain = chain
			.then(job, job)
			.catch((error: unknown) =>
				console.warn("[Words EX] ключи в Words", error),
			);
		return chain;
	};

	const add = async (names: string[]) => {
		const values = await deps.get([KEYS_PENDING_KEY]);
		const pending = pendingOf(values);
		const next = [...new Set([...pending, ...names])];
		if (next.length !== pending.length || !(KEYS_PENDING_KEY in values))
			await deps.set({ [KEYS_PENDING_KEY]: next });
	};

	const flushNow = async () => {
		if (!canSendKeys(await deps.link())) return;
		const values = await deps.get([KEYS_PENDING_KEY, ...VALUE_KEYS]);
		const pending = pendingOf(values);
		if (!pending.length) return;
		const sent: { name: string; item: KeyItem }[] = [];
		for (const name of pending) {
			const item = keyItem(name, values);
			if (item) sent.push({ name, item });
		}
		// Ключа уже нет (или у Custom API нет адреса) — отправлять нечего.
		const empty = pending.filter((n) => !sent.some((s) => s.name === n));
		let done = empty;
		if (sent.length) {
			const result = await deps.put(sent.map((s) => s.item));
			if (!result.ok) {
				log(`[Words EX] ключи не ушли в Words: ${result.code}`);
				if (empty.length) await drop(empty, values);
				return;
			}
			log(
				`[Words EX] ключи ушли в Words: ${sent.map((s) => providerOf(s.name)).join(", ")}`,
			);
			done = [...empty, ...sent.map((s) => s.name)];
		}
		await drop(done, values);
	};

	/** Убрать из очереди отправленное, если ключ не сменили, пока шла отправка. */
	const drop = async (names: string[], before: Record<string, unknown>) => {
		const now = await deps.get([KEYS_PENDING_KEY, ...VALUE_KEYS]);
		const same = (name: string) =>
			JSON.stringify(keyItem(name, now)) ===
			JSON.stringify(keyItem(name, before));
		const left = pendingOf(now).filter((n) => !(names.includes(n) && same(n)));
		await deps.set({ [KEYS_PENDING_KEY]: left });
	};

	return {
		/**
		 * Первый запуск: очереди ещё нет — в неё встают уже сохранённые ключи, чтобы ключ,
		 * введённый до 27i-c, тоже оказался в Words.
		 */
		start: () =>
			serial(async () => {
				const values = await deps.get([KEYS_PENDING_KEY, ...SYNCED_KEYS]);
				if (KEYS_PENDING_KEY in values) return;
				await add(SYNCED_KEYS.filter((n) => text(values[n])));
			}).then(() => serial(flushNow)),
		/**
		 * Изменились настройки: новый ключ — в очередь. Смена адреса или модели Custom API при
		 * сохранённом ключе — тоже: в Words ключ лежит под хостом адреса.
		 */
		changed: (changes: Record<string, { newValue?: unknown }>) => {
			const names = new Set<string>();
			for (const name of SYNCED_KEYS)
				if (name in changes && text(changes[name]?.newValue)) names.add(name);
			if (CUSTOM_URL_KEY in changes || CUSTOM_MODEL_KEY in changes)
				names.add(CUSTOM_KEY);
			if (!names.size) return chain;
			return serial(() => add([...names])).then(() => serial(flushNow));
		},
		/** Мост сверился: можно отправить то, что ждёт. */
		flush: () => serial(flushNow),
	};
}
