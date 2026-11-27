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
// `keys.put` (27i-c). `features` в `hello` — из `features.json` папки данных, если он есть.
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

	// Ключи (27i-c): настоящий Words кладёт их в Keychain; подделка — в `keys.json` для тестов.
	if (op === "keys.put") {
		if (!validKeys(req.items))
			return fail(id, "bad-request", "Нужен items: 1–10 ключей");
		const file = join(dataDir, "keys.json");
		const old = existsSync(file)
			? (JSON.parse(readFileSync(file, "utf8")) as unknown[])
			: [];
		writeFileSync(file, JSON.stringify([...old, ...req.items]));
		return done(id, { saved: req.items.length });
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
				typeof key === "string" &&
				key !== "" &&
				key === key.trim() &&
				(item.model === undefined ||
					(typeof item.model === "string" && item.model !== ""))
			);
		})
	);
}
