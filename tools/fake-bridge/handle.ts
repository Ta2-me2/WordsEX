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

// Поддельный посредник по контракту docs/BRIDGE.md: `hello`, `snapshot`, `push`.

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

export function handle(
	raw: unknown,
	dataDir: string,
	newId: () => string = randomUUID,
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
		};
		if (op === "snapshot") return done(id, snapshot);
		return done(id, {
			bridge: "fake-1",
			words: "fake",
			libraryID: "fake-library",
			changedAt: snapshot.changedAt,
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
		const name = `${newId()}.wordspack`;
		writeFileSync(join(inbox, `${name}.tmp`), bytes);
		renameSync(join(inbox, `${name}.tmp`), join(inbox, name));
		return done(id, { queued: name });
	}

	return fail(id, "bad-request", `Неизвестная операция: ${op}`);
}
