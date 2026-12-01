import {
	ANTHROPIC_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	GEMINI_KEY,
} from "../settings";
import { hostOf, normalizeBase } from "../translators/openai";
import type { KeyItem, KeyKnown } from "./native-bridge";

// Отметки ключей API (М9, BRIDGE.md «Ключи API», DECISIONS п. 259): когда ключ ввели, сменили или
// удалили и чей он. Правила — чистыми функциями: значения хранилища → что записать. Модуль без
// `#imports`: хранилище и замок даёт вызывающий.

/** Ключи, общие с Words. */
export const SYNCED_KEYS = [ANTHROPIC_KEY, GEMINI_KEY, CUSTOM_KEY] as const;
export type KeyName = (typeof SYNCED_KEYS)[number];

/** Какие правки ещё не ушли в Words: имена ключей хранилища, а не сами ключи. */
export const KEYS_PENDING_KEY = "words-ex:keys-pending";

/** Отметка ключа лежит рядом с ним и пишется одной записью с ним. */
export const markKey = (name: KeyName) => `${name}-at`;

export interface KeyMark {
	/** Миллисекунды с 1970 года; 0 — ключ введён до М9. */
	at: number;
	/** Custom API: адрес, для которого введён ключ. Пусто — адреса ещё не было. */
	address: string;
	/** Ключ удалён: отметка остаётся, чтобы Words не заполнил место снова. */
	removed?: true;
	/** В Words не слать: пришло оттуда или его не касается. */
	quiet?: true;
	/** Пришло из Words. */
	fromWords?: true;
}

export type Values = Record<string, unknown>;

/** Всё, что нужно правилам. */
export const KEY_VALUES: string[] = [
	KEYS_PENDING_KEY,
	...SYNCED_KEYS,
	...SYNCED_KEYS.map(markKey),
	CUSTOM_URL_KEY,
	CUSTOM_MODEL_KEY,
];

// Адреса Claude и Gemini — `defaultAddress` из Words (`APIConnection.swift`).
const FIXED = {
	[ANTHROPIC_KEY]: {
		provider: "anthropic",
		address: "https://api.anthropic.com",
	},
	[GEMINI_KEY]: {
		provider: "gemini",
		address: "https://generativelanguage.googleapis.com/v1beta",
	},
} as const;

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const isName = (v: unknown): v is KeyName =>
	(SYNCED_KEYS as readonly unknown[]).includes(v);

export function markOf(values: Values, name: KeyName): KeyMark | null {
	const raw = values[markKey(name)] as Partial<KeyMark> | null | undefined;
	if (typeof raw?.at !== "number") return null;
	return { ...raw, at: raw.at, address: text(raw.address) };
}

export function pendingOf(values: Values): KeyName[] {
	const raw = values[KEYS_PENDING_KEY];
	return Array.isArray(raw) ? raw.filter(isName) : [];
}

const withPending = (values: Values, name: KeyName) => [
	...new Set([...pendingOf(values), name]),
];

const sameHost = (a: string, b: string) => hostOf(a) === hostOf(b);

/**
 * Ключ, который Words примет (BRIDGE.md «Проверка»): один негодный ключ отверг бы всю отправку.
 * `controlCharacters` в Swift — это и Cf (невидимые знаки).
 */
const isSendable = (key: string) =>
	key !== "" && key.length <= 4096 && !/[\p{Cc}\p{Cf}]/u.test(key);

/**
 * Ключи, введённые до М9, получают отметку с временем 0 и нынешним адресом; очереди ещё не было —
 * встают в неё.
 */
export function adopt(values: Values): Values {
	const patch: Values = {};
	const saved = SYNCED_KEYS.filter((name) => text(values[name]));
	for (const name of saved)
		if (!markOf(values, name))
			patch[markKey(name)] = {
				at: 0,
				address: name === CUSTOM_KEY ? customBase(values) : "",
			} satisfies KeyMark;
	if (!(KEYS_PENDING_KEY in values)) patch[KEYS_PENDING_KEY] = saved;
	return patch;
}

const customBase = (values: Values) =>
	normalizeBase(text(values[CUSTOM_URL_KEY])) ?? "";

/**
 * Человек ввёл, сменил или удалил (пустая строка) ключ. Время — позже всего, что известно о
 * ключе, даже если часы перевели назад.
 */
export function edited(
	values: Values,
	name: KeyName,
	raw: string,
	now: number,
): Values {
	const patch = adopt(values);
	const old = { ...values, ...patch };
	const key = raw.trim();
	if (!key && !text(old[name])) return patch;
	const before = markOf(old, name);
	const base = name === CUSTOM_KEY ? customBase(old) : "";
	const owner = before?.address ?? "";
	// Адрес уже сменили на другой хост, а ключ остался от прежнего: удаляют его отсюда, а не из
	// Words, где под новым хостом — другой ключ, а под прежним этот ещё может быть нужен.
	const foreign = !key && base !== "" && owner !== "" && !sameHost(base, owner);
	const mark: KeyMark = {
		at: Math.max(now, (before?.at ?? 0) + 1),
		address: key || foreign ? base : owner || base,
		...(!key && { removed: true as const }),
		...(foreign && { quiet: true as const }),
	};
	return {
		...patch,
		[name]: key,
		[markKey(name)]: mark,
		[KEYS_PENDING_KEY]: foreign
			? pendingOf(old).filter((n) => n !== name)
			: withPending(old, name),
	};
}

/**
 * Ключ Custom API ввели раньше адреса: первый годный адрес становится его адресом. Адрес с
 * прежним ключом сменили — ничего: ключ принадлежит своему хосту.
 */
export function bound(values: Values): Values {
	const mark = markOf(values, CUSTOM_KEY);
	const base = customBase(values);
	if (!mark || mark.address || mark.removed || !base) return {};
	if (!text(values[CUSTOM_KEY])) return {};
	return {
		[markKey(CUSTOM_KEY)]: { ...mark, address: base },
		[KEYS_PENDING_KEY]: withPending(values, CUSTOM_KEY),
	};
}

/** Запись для `keys.put`; слать нечего — `null`. */
export function keyItem(name: KeyName, values: Values): KeyItem | null {
	const mark = markOf(values, name);
	if (!mark || mark.quiet) return null;
	const key = text(values[name]);
	let head: Pick<KeyItem, "provider" | "address" | "model">;
	if (name === CUSTOM_KEY) {
		const owner = normalizeBase(mark.address);
		if (!owner) return null;
		// Адрес уже другого хоста — ключ уходит под своим, и модель там не его.
		const base = customBase(values);
		const here = base !== "" && sameHost(base, owner);
		const model = text(values[CUSTOM_MODEL_KEY]);
		head = {
			provider: "openai",
			address: here ? base : owner,
			...(here && model && !mark.removed && { model }),
		};
	} else head = FIXED[name];
	if (mark.removed) return { ...head, removed: true, changedAt: mark.at };
	if (!isSendable(key)) return null;
	return { ...head, key, changedAt: mark.at };
}

/**
 * Место Custom API. `address` — чьё оно: адрес из настроек, а без него — адрес ключа. `at` — время
 * ключа, если он от этого хоста, иначе 0.
 */
function customPlace(values: Values) {
	const url = text(values[CUSTOM_URL_KEY]);
	const key = text(values[CUSTOM_KEY]);
	const mark = markOf(values, CUSTOM_KEY);
	const owner = normalizeBase(mark?.address ?? "") ?? "";
	const address = customBase(values) || (url ? "" : owner);
	const own = address !== "" && owner !== "" && sameHost(address, owner);
	return { url, key, mark, owner, address, own, at: own ? (mark?.at ?? 0) : 0 };
}

/** Хост места Custom API: сменился — Words спрашиваем заново. */
export function customHost(values: Values): string {
	const { address } = customPlace(values);
	return address && hostOf(address);
}

/** Что лежит в расширении — для `keys.get`, без самих ключей; удалённые — тоже. */
export function knownKeys(values: Values): KeyKnown[] {
	const out: KeyKnown[] = [];
	for (const name of [ANTHROPIC_KEY, GEMINI_KEY] as const) {
		const mark = markOf(values, name);
		if (text(values[name]) || mark?.removed)
			out.push({ ...FIXED[name], changedAt: mark?.at ?? 0 });
	}
	// Место — первым: по первой записи `openai` Words решает, чей ключ отдать.
	const place = customPlace(values);
	if (place.address)
		out.push({
			provider: "openai",
			address: place.address,
			changedAt: place.at,
		});
	if (place.mark?.removed && place.owner && !place.own)
		out.push({
			provider: "openai",
			address: place.owner,
			changedAt: place.mark.at,
		});
	return out;
}

/** Какому ключу хранилища предназначена запись Words; чужой хост Claude и Gemini — никакому. */
export function nameOf(item: KeyItem): KeyName | null {
	const base = normalizeBase(item.address);
	if (!base) return null;
	if (item.provider === "openai") return CUSTOM_KEY;
	const name = item.provider === "anthropic" ? ANTHROPIC_KEY : GEMINI_KEY;
	return sameHost(base, FIXED[name].address) ? name : null;
}

/**
 * Запись Words → что записать в хранилище. Пусто — не применяется: не новее своего, чужой хост на
 * занятом месте, негодный ключ. Отметка тихая: в очередь на отправку пришедшее не встаёт.
 */
export function received(values: Values, item: KeyItem): Values {
	const name = nameOf(item);
	const base = normalizeBase(item.address);
	const at = item.changedAt;
	if (!name || !base) return {};
	const key = item.removed ? "" : text(item.key);
	if (!item.removed && (key !== item.key || !isSendable(key))) return {};
	const put = (extra: Values = {}): Values => ({
		...extra,
		[name]: key,
		[markKey(name)]: {
			at,
			address: name === CUSTOM_KEY ? base : "",
			quiet: true,
			fromWords: true,
			...(item.removed && { removed: true as const }),
		} satisfies KeyMark,
	});

	if (name !== CUSTOM_KEY) {
		const mark = markOf(values, name);
		const has = text(values[name]) !== "";
		const own = has || mark?.removed ? (mark?.at ?? 0) : 0;
		if (at <= own || (item.removed && !has)) return {};
		return put();
	}

	const place = customPlace(values);
	if (place.address) {
		if (!sameHost(place.address, base) || at <= place.at) return {};
		// Удаление — только ключа этого хоста: там может лежать ключ прежнего адреса.
		if (item.removed && !(place.own && place.key)) return {};
		if (!place.key && !place.url)
			return put({
				[CUSTOM_URL_KEY]: base,
				...(text(item.model) && { [CUSTOM_MODEL_KEY]: text(item.model) }),
			});
		return put();
	}
	// Совсем пустое место: ни адреса (даже недописанного), ни ключа.
	if (item.removed || place.url || place.key || at <= 0) return {};
	return put({
		[CUSTOM_URL_KEY]: base,
		...(text(item.model) && { [CUSTOM_MODEL_KEY]: text(item.model) }),
	});
}

/** Имя провайдера для журнала: значения ключей в консоль не попадают. */
export const providerOf = (name: KeyName) =>
	name === CUSTOM_KEY ? "custom" : FIXED[name].provider;

/** Хранилище ключей: правка — под замком, общим у панели и фона. */
export interface KeyStore {
	get(keys: string[]): Promise<Values>;
	set(values: Values): Promise<void>;
	/** Прочитать и записать без чужой записи между ними. */
	lock<T>(job: () => Promise<T>): Promise<T>;
}

/** Правка ключа человеком: ключ, отметка и очередь — одной записью. */
export function saveKey(
	store: KeyStore,
	name: KeyName,
	raw: string,
	now = Date.now,
): Promise<void> {
	return store.lock(async () => {
		const patch = edited(await store.get(KEY_VALUES), name, raw, now());
		if (Object.keys(patch).length) await store.set(patch);
	});
}
