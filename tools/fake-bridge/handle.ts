import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";

// Поддельный посредник по контракту docs/BRIDGE.md: `hello`, `snapshot`, `push`, `remove`,
// `keys.put` и `keys.get` (27i-c, М9), `time.put` (М10). `features` в `hello` — из `features.json` папки данных,
// если он есть; `"keys-get"` там — выключатель «Share API keys with Words EX». Ключи «Words» —
// `words-keys.json`, по записи на сервис.
// `page-size.json` (число записей) — `snapshot` страницами (М8); без него — одной, как Words 1.x.

const MAX_PACK = 60 * 1024 * 1024;

type Reply = Record<string, unknown>;

const fail = (id: string, code: string, error: string): Reply => ({
	v: 1,
	id,
	ok: false,
	code,
	error,
});
const done = (id: string, value: unknown): Reply => ({
	v: 1,
	id,
	ok: true,
	value,
});

/** Имя файла `Inbox`: время записи (13 цифр) и uuid — Words берёт файлы по порядку имени. */
export const inboxName = () =>
	`${String(Date.now()).padStart(13, "0")}-${randomUUID()}`;

export function handle(
	raw: unknown,
	dataDir: string,
	newName: () => string = inboxName,
): Reply {
	const req = (typeof raw === "object" && raw !== null ? raw : {}) as Record<
		string,
		unknown
	>;
	const id = typeof req.id === "string" ? req.id : "";
	const op = typeof req.op === "string" ? req.op : "";
	mkdirSync(dataDir, { recursive: true });
	appendFileSync(
		join(dataDir, "log.jsonl"),
		`${JSON.stringify({ at: Date.now(), op, id, bytes: JSON.stringify(raw ?? null).length })}\n`,
	);
	if (!id || !op) return fail(id, "bad-request", "Запрос не разобран");
	if (req.v !== 1)
		return fail(id, "version", `Незнакомая версия протокола: ${req.v}`);

	if (op === "hello" || op === "snapshot") {
		const file = join(dataDir, "snapshot.json");
		if (!existsSync(file))
			return fail(id, "no-library", "Words ещё не запускали");
		const snapshot = JSON.parse(readFileSync(file, "utf8")) as {
			changedAt: string;
			entries: unknown[];
		};
		if (op === "snapshot")
			return snapshotPage(id, req.cursor, snapshot, dataDir);
		const featuresFile = join(dataDir, "features.json");
		const features = existsSync(featuresFile)
			? (JSON.parse(readFileSync(featuresFile, "utf8")) as string[])
			: undefined;
		return done(id, {
			bridge: "fake-1",
			words: "fake",
			libraryID: "fake-library",
			changedAt: snapshot.changedAt,
			...(features && { features }),
			...(features?.includes("keys-get") && {
				keysChangedAt: latestChange(readKeys(dataDir)),
			}),
		});
	}

	if (op === "push") {
		if (typeof req.name !== "string" || typeof req.pack !== "string")
			return fail(id, "bad-request", "Нужны name и pack");
		const bytes = Buffer.from(req.pack, "base64");
		if (bytes.length > MAX_PACK)
			return fail(id, "too-big", "Пакет больше 60 МБ");
		try {
			const files = unzipSync(new Uint8Array(bytes));
			if (!files["words.json"]) throw new Error("нет words.json");
		} catch {
			return fail(id, "bad-request", "Это не пакет Words");
		}
		const inbox = join(dataDir, "Inbox");
		mkdirSync(inbox, { recursive: true });
		const name = `${newName()}.wordspack`;
		writeFileSync(join(inbox, `${name}.tmp`), bytes);
		renameSync(join(inbox, `${name}.tmp`), join(inbox, name));
		return done(id, { queued: name });
	}

	if (op === "remove") {
		const items = req.items;
		const text = (v: unknown) => typeof v === "string" && v !== "";
		const ok =
			Array.isArray(items) &&
			items.length > 0 &&
			items.length <= 200 &&
			items.every(
				(item) =>
					typeof item === "object" &&
					item !== null &&
					text((item as Record<string, unknown>).learningCode) &&
					text((item as Record<string, unknown>).nativeCode) &&
					text((item as Record<string, unknown>).deck) &&
					text((item as Record<string, unknown>).term),
			);
		if (!ok) return fail(id, "bad-request", "Нужен items: 1–200 записей");
		const inbox = join(dataDir, "Inbox");
		mkdirSync(inbox, { recursive: true });
		const name = `${newName()}.wordsremove`;
		writeFileSync(join(inbox, `${name}.tmp`), JSON.stringify({ v: 1, items }));
		renameSync(join(inbox, `${name}.tmp`), join(inbox, name));
		return done(id, { queued: name });
	}

	// Ключи (27i-c): настоящий Words кладёт их в Keychain; подделка пишет присланное в `keys.json`,
	// а применённое — в `words-keys.json`, по правилам `APIKeySync.take`.
	if (op === "keys.put") {
		if (!validKeys(req.items))
			return fail(id, "bad-request", "Нужен items: 1–10 ключей");
		const file = join(dataDir, "keys.json");
		const old = existsSync(file)
			? (JSON.parse(readFileSync(file, "utf8")) as unknown[])
			: [];
		writeFileSync(file, JSON.stringify([...old, ...req.items]));
		return done(id, {
			saved: takeKeys(dataDir, req.items as KeyRecord[], sharing(dataDir)),
		});
	}

	if (op === "keys.get") {
		if (!validKnown(req.known))
			return fail(id, "bad-request", "known — до 10 записей");
		if (!sharing(dataDir))
			return fail(id, "keys-off", "Обмен ключами не включён");
		const records = readKeys(dataDir);
		return done(id, {
			items: giveKeys(records, req.known ?? []),
			keysChangedAt: latestChange(records),
		});
	}

	// Время Practice (М10): файл `.wordstime` в `Inbox`, как у `BridgeHandler.time`.
	if (op === "time.put") {
		const { device, items } = req;
		if (
			typeof device !== "string" ||
			!device ||
			Buffer.byteLength(device) > 64 ||
			!validTimes(items)
		)
			return fail(id, "bad-request", "Нужны device и items: 1–400 дней");
		const inbox = join(dataDir, "Inbox");
		mkdirSync(inbox, { recursive: true });
		const name = `${newName()}.wordstime`;
		writeFileSync(
			join(inbox, `${name}.tmp`),
			JSON.stringify({ v: 1, device, items }),
		);
		renameSync(join(inbox, `${name}.tmp`), join(inbox, name));
		return done(id, { queued: name });
	}

	return fail(id, "bad-request", `Неизвестная операция: ${op}`);
}

/** Страница по `cursor` (номер первой записи строкой); плохой `cursor` — `bad-request`. */
function snapshotPage(
	id: string,
	cursor: unknown,
	snapshot: { entries: unknown[] },
	dataDir: string,
): Reply {
	const sizeFile = join(dataDir, "page-size.json");
	const size = existsSync(sizeFile)
		? Number(JSON.parse(readFileSync(sizeFile, "utf8")))
		: Number.POSITIVE_INFINITY;
	const total = snapshot.entries.length;
	let from = 0;
	if (cursor !== undefined) {
		if (typeof cursor !== "string" || !/^\d+$/.test(cursor))
			return fail(id, "bad-request", "cursor — номер записи строкой");
		from = Number(cursor);
		if (from >= Math.max(total, 1))
			return fail(id, "bad-request", "cursor за концом списка");
	}
	if (!Number.isFinite(size) && cursor === undefined) return done(id, snapshot);
	const to = Math.min(total, from + size);
	return done(id, {
		...snapshot,
		entries: snapshot.entries.slice(from, to),
		...(to < total && { next: String(to) }),
	});
}

function validTimes(items: unknown): boolean {
	const text = (value: unknown) => typeof value === "string" && value !== "";
	const isDay = (value: unknown) => {
		if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
			return false;
		const date = new Date(`${value}T12:00:00Z`);
		return (
			!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
		);
	};
	return (
		Array.isArray(items) &&
		items.length >= 1 &&
		items.length <= 400 &&
		items.every(
			(item) =>
				text(item?.learningCode) &&
				text(item.nativeCode) &&
				isDay(item.day) &&
				typeof item.seconds === "number" &&
				item.seconds >= 0 &&
				item.seconds <= 86_400,
		)
	);
}

const PROVIDERS = new Set(["anthropic", "gemini", "openai"]);

/** `https`, а `http` — только для этого Mac (BRIDGE.md «Ключи из расширения»). */
function validAddress(address: unknown): boolean {
	if (typeof address !== "string") return false;
	try {
		const url = new URL(address);
		if (url.protocol === "https:") return true;
		const host = url.hostname;
		return (
			url.protocol === "http:" &&
			(host === "localhost" ||
				host === "127.0.0.1" ||
				host === "[::1]" ||
				host.endsWith(".localhost"))
		);
	} catch {
		return false;
	}
}

const validTime = (at: unknown) =>
	typeof at === "number" && at >= 0 && at < 9e15;

function validKnown(known: unknown): known is KeyRecord[] | undefined {
	return (
		known === undefined ||
		(Array.isArray(known) &&
			known.length <= 10 &&
			known.every(
				(k) =>
					PROVIDERS.has(String(k?.provider)) &&
					validAddress(k.address) &&
					(k.changedAt === undefined || validTime(k.changedAt)),
			))
	);
}

/** Запись ключа «Words»: `key` или `removed`. */
export interface KeyRecord {
	provider: string;
	address: string;
	model?: string;
	key?: string;
	removed?: true;
	changedAt?: number;
}

const account = (r: KeyRecord) =>
	`${r.provider}@${new URL(r.address).hostname.toLowerCase()}`;
const timeOf = (r: KeyRecord | undefined) => r?.changedAt ?? 0;
const latestChange = (records: KeyRecord[]) =>
	Math.max(0, ...records.map(timeOf));

const json = (file: string): unknown =>
	existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
const sharing = (dataDir: string) =>
	((json(join(dataDir, "features.json")) as string[]) ?? []).includes(
		"keys-get",
	);
const readKeys = (dataDir: string) =>
	(json(join(dataDir, "words-keys.json")) as KeyRecord[]) ?? [];

/** Как `APIKeySync.take`: новее — применить, ключ с неизвестным временем ничего не затирает. */
function takeKeys(dataDir: string, items: KeyRecord[], shared: boolean) {
	const records = new Map(readKeys(dataDir).map((r) => [account(r), r]));
	let saved = 0;
	for (const item of items) {
		const own = records.get(account(item));
		let at = Math.min(timeOf(item), Date.now());
		if (at > 0) {
			if (own && timeOf(own) >= at) continue;
		} else {
			if (item.removed || own) continue;
			at = Date.now();
		}
		if (item.removed && (!shared || !own?.key)) continue;
		const model = item.model ?? own?.model;
		records.set(account(item), {
			provider: item.provider,
			address: item.address,
			...(model && { model }),
			...(item.removed ? { removed: true as const } : { key: item.key ?? "" }),
			changedAt: at,
		});
		saved++;
	}
	writeFileSync(
		join(dataDir, "words-keys.json"),
		JSON.stringify([...records.values()]),
	);
	return saved;
}

/** Как `APIKeySync.give`: три места, только новее, удаление — только если место есть в `known`. */
function giveKeys(records: KeyRecord[], known: KeyRecord[]): KeyRecord[] {
	const theirs = new Map<string, number>();
	for (const k of known)
		theirs.set(account(k), Math.max(timeOf(k), theirs.get(account(k)) ?? 0));
	const place = known.find((k) => k.provider === "openai");
	const last = records
		.filter(
			(r) =>
				r.provider === "openai" &&
				r.key &&
				new URL(r.address).protocol === "https:",
		)
		.sort((a, b) => timeOf(b) - timeOf(a))[0];
	const openai = place ?? last;
	const accounts = new Set([
		"anthropic@api.anthropic.com",
		"gemini@generativelanguage.googleapis.com",
		...(openai ? [account(openai)] : []),
	]);
	return records.filter((r) => {
		if (!accounts.has(account(r))) return false;
		const at = theirs.get(account(r));
		return at === undefined ? !r.removed : timeOf(r) > at;
	});
}

function validKeys(items: unknown): items is unknown[] {
	return (
		Array.isArray(items) &&
		items.length >= 1 &&
		items.length <= 10 &&
		items.every((raw) => {
			const item = (raw ?? {}) as Record<string, unknown>;
			const key = item.key;
			return (
				PROVIDERS.has(String(item.provider)) &&
				validAddress(item.address) &&
				(item.changedAt === undefined || validTime(item.changedAt)) &&
				(item.removed === true
					? key === undefined && item.changedAt !== undefined
					: typeof key === "string" &&
						key !== "" &&
						key.length <= 4096 &&
						key === key.trim() &&
						!/[\p{Cc}\p{Cf}]/u.test(key)) &&
				(item.model === undefined ||
					(typeof item.model === "string" && item.model !== ""))
			);
		})
	);
}
