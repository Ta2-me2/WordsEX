import type { BridgeResult } from "../../core/ports";
import { CUSTOM_URL_KEY } from "../settings";
import {
	adopt,
	bound,
	customHost,
	KEY_VALUES,
	KEYS_PENDING_KEY,
	type KeyMark,
	type KeyName,
	type KeyStore,
	keyItem,
	knownKeys,
	markKey,
	markOf,
	nameOf,
	pendingOf,
	providerOf,
	received,
	SYNCED_KEYS,
	type Values,
} from "./key-marks";
import type { KeyItem, KeyKnown } from "./native-bridge";

// Ключи API — общие с Words (27i-c, М9; BRIDGE.md «Ключи API», DECISIONS пп. 242, 259): свои
// правки уходят `keys.put`, чужие приходят `keys.get`. Сами ключи ни одна программа не включает.

/** Что видели в Words в прошлый раз: `keysChangedAt` и хост места Custom API тогда. */
export const KEYS_SEEN_KEY = "words-ex:keys-seen";

interface LinkState {
	link?: unknown;
	features?: unknown;
	keysChangedAt?: unknown;
}

const hasFeature = (link: unknown, feature: string) => {
	const l = link as LinkState | null | undefined;
	return (
		l?.link === "linked" &&
		Array.isArray(l.features) &&
		l.features.includes(feature)
	);
};

/** Мост к Words умеет принимать ключи: последняя сверка — связь и `"keys"` в `features`. */
export const canSendKeys = (link: unknown) => hasFeature(link, "keys");

/** Обмен в обе стороны включён в Words: `"keys-get"` в `features`. */
export const canGetKeys = (link: unknown) => hasFeature(link, "keys-get");

export interface KeySyncDeps {
	store: KeyStore;
	/** Последнее состояние моста (`BRIDGE_KEY`). */
	link(): Promise<unknown>;
	put(items: KeyItem[]): Promise<BridgeResult<{ saved: number }>>;
	pull(
		known: KeyKnown[],
	): Promise<BridgeResult<{ items: KeyItem[]; keysChangedAt: number }>>;
	log?: (message: string) => void;
}

export function createKeySync(deps: KeySyncDeps) {
	const { store } = deps;
	const log = deps.log ?? ((message: string) => console.info(message));

	// Один проход за раз. Правка посреди отправки не теряется: в очередь её ставит `saveKey`.
	let chain: Promise<void> = Promise.resolve();
	const serial = (job: () => Promise<void>) => {
		chain = chain.then(job, job).catch((error: unknown) =>
			// Только имя ошибки: в тексте чужой ошибки мог бы оказаться ключ.
			log(
				`[Words EX] ключи: сбой ${error instanceof Error ? error.name : "unknown"}`,
			),
		);
		return chain;
	};

	/** Прочитать, решить и записать под замком. */
	const change = (rule: (values: Values) => Values) =>
		store.lock(async () => {
			const patch = rule(await store.get([...KEY_VALUES, KEYS_SEEN_KEY]));
			if (Object.keys(patch).length) await store.set(patch);
		});

	/** Свои правки — в Words. */
	const flushNow = async () => {
		const link = await deps.link();
		if (!canSendKeys(link)) return;
		const values = await store.get(KEY_VALUES);
		const done: KeyName[] = [];
		const sent: { name: KeyName; item: KeyItem }[] = [];
		for (const name of pendingOf(values)) {
			const item = keyItem(name, values);
			// Слать нечего: ключа нет, он негоден или у Custom API нет адреса.
			if (!item) done.push(name);
			// Удаление без `"keys-get"` Words пропустит — ждёт в очереди.
			else if (!item.removed || canGetKeys(link)) sent.push({ name, item });
		}
		if (sent.length) {
			const result = await deps.put(sent.map((s) => s.item));
			if (!result.ok) log(`[Words EX] ключи не ушли в Words: ${result.code}`);
			else {
				// `saved` не смотрим: пропущенное Words старше того, что там, — придёт по `keys.get`.
				done.push(...sent.map((s) => s.name));
				log(
					`[Words EX] ключи ушли в Words: ${sent.map((s) => providerOf(s.name)).join(", ")}`,
				);
			}
		}
		if (!done.length) return;
		// Из очереди — если ключ не правили, пока шла отправка.
		const same = (name: KeyName, now: Values) =>
			JSON.stringify(keyItem(name, now)) ===
			JSON.stringify(keyItem(name, values));
		await change((now) => ({
			[KEYS_PENDING_KEY]: pendingOf(now).filter(
				(name) => !(done.includes(name) && same(name, now)),
			),
		}));
	};

	/** Правки из Words — сюда. Только когда своя очередь ушла. */
	const pullNow = async () => {
		const link = await deps.link();
		if (!canGetKeys(link)) return;
		const { keysChangedAt } = link as LinkState;
		const before = await store.get([...KEY_VALUES, KEYS_SEEN_KEY]);
		if (pendingOf(before).length) return;
		const host = customHost(before);
		const seen = before[KEYS_SEEN_KEY] as
			| { at?: unknown; host?: unknown }
			| undefined;
		if (seen && seen.at === keysChangedAt && seen.host === host) return;
		const result = await deps.pull(knownKeys(before));
		if (!result.ok) {
			if (result.code !== "keys-off")
				log(`[Words EX] ключи из Words не пришли: ${result.code}`);
			return;
		}
		const { items, keysChangedAt: at } = result.value;
		const taken: string[] = [];
		await change((now) => {
			let patch: Values = {};
			let raced = false;
			for (const item of items) {
				const name = nameOf(item);
				if (!name) continue;
				// Пока ждали ответ, ключ правили здесь: эта правка новее. Спросим в следующий раз.
				if (
					JSON.stringify(markOf(now, name)) !==
					JSON.stringify(markOf(before, name))
				) {
					raced = true;
					continue;
				}
				const one = received({ ...now, ...patch }, item);
				if (!Object.keys(one).length) continue;
				patch = { ...patch, ...one };
				taken.push(providerOf(name));
			}
			if (raced) return patch;
			// Пустое место заполнилось — хост уже новый; сменил человек — спросим заново.
			const nowHost = customHost({ ...now, ...patch });
			const seenHost = customHost(now) === host ? nowHost : host;
			return { ...patch, [KEYS_SEEN_KEY]: { at, host: seenHost } };
		});
		if (taken.length)
			log(`[Words EX] ключи пришли из Words: ${taken.join(", ")}`);
	};

	return {
		/** Запуск фона: ключи, введённые до М9, получают отметки; что ждёт — уходит. */
		start: () => serial(() => change(adopt)).then(() => serial(flushNow)),
		/**
		 * Изменилось хранилище. Отправляем только правку ключа человеком — её узнаём по отметке:
		 * тихая пришла из Words. Адрес и модель Custom API правкой ключа не считаются.
		 */
		changed: (changes: Record<string, { newValue?: unknown }>) => {
			if (CUSTOM_URL_KEY in changes) void serial(() => change(bound));
			const own = SYNCED_KEYS.some((name) => {
				const mark = changes[markKey(name)]?.newValue as KeyMark | undefined;
				return mark !== undefined && !mark.quiet;
			});
			return own ? serial(flushNow) : chain;
		},
		/** Мост сверился: своё — в Words, новое — оттуда. */
		flush: () => serial(flushNow).then(() => serial(pullNow)),
	};
}
