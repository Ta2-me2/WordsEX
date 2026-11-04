import type { OutboxRow } from "../core/outbox";
import type { WordsDb } from "./schema";

// Очередь отправки в Words (этап М4). Порядок — по `seq`: «добавил → отменил» уходит так же.

type AddRow = Extract<OutboxRow, { kind: "add" }>;

export async function enqueueAdd(
	db: WordsDb,
	wordId: string,
	readyAt: number,
): Promise<void> {
	await db.transaction("rw", db.outbox, async () => {
		const exists = await db.outbox
			.where("wordId")
			.equals(wordId)
			.filter((row) => row.kind === "add")
			.count();
		if (!exists) await db.outbox.add({ kind: "add", wordId, readyAt });
	});
}

/** Слово готово (значение уточнено): уходит сейчас. */
export async function markReady(
	db: WordsDb,
	wordId: string,
	now: number,
): Promise<void> {
	await db.outbox
		.where("wordId")
		.equals(wordId)
		.filter((row) => row.kind === "add")
		.modify((row) => {
			if (row.kind === "add" && row.readyAt > now) row.readyAt = now;
		});
}

/** Первая запись очереди; неготовое слово в голове стоит всей очереди. */
export async function nextDue(
	db: WordsDb,
	now: number,
): Promise<OutboxRow | null> {
	const first = await db.outbox.orderBy("seq").first();
	if (!first) return null;
	if (first.kind === "add" && !first.sending && first.readyAt > now)
		return null;
	return first;
}

/**
 * Перед `push`: запись помечена, слово помнит, с чем уйдёт. Пакет мог дойти, даже если ответа не
 * будет, и `remove` должен назвать то написание и колоду, что лежат в Words.
 */
export async function beginTask(
	db: WordsDb,
	row: AddRow,
	sent: { term: string; deck: string },
): Promise<void> {
	await db.transaction("rw", db.outbox, db.words, async () => {
		if (row.seq !== undefined)
			await db.outbox
				.where("seq")
				.equals(row.seq)
				.modify((task) => {
					if (task.kind === "add") task.sending = true;
				});
		await db.words
			.where("id")
			.equals(row.wordId)
			.modify({ sentTerm: sent.term, sentDeck: sent.deck });
	});
}

/** Отправка не удалась, запись остаётся. Пакет точно не дошёл — слово забывает `sent*`. */
export async function retryTask(
	db: WordsDb,
	row: OutboxRow,
	maybeDelivered: boolean,
): Promise<void> {
	if (row.kind !== "add") return;
	await db.transaction("rw", db.outbox, db.words, async () => {
		if (row.seq !== undefined)
			await db.outbox
				.where("seq")
				.equals(row.seq)
				.modify((task) => {
					if (task.kind === "add") task.sending = false;
				});
		if (!maybeDelivered)
			await db.words
				.where("id")
				.equals(row.wordId)
				.modify((word) => {
					delete word.sentTerm;
					delete word.sentDeck;
				});
	});
}

export async function finishTask(
	db: WordsDb,
	row: OutboxRow,
	at: number,
): Promise<void> {
	await db.transaction("rw", db.outbox, db.words, async () => {
		if (row.seq !== undefined) await db.outbox.delete(row.seq);
		if (row.kind === "add")
			await db.words.where("id").equals(row.wordId).modify({ exportedAt: at });
	});
}

export async function dropTask(db: WordsDb, row: OutboxRow): Promise<void> {
	if (row.seq !== undefined) await db.outbox.delete(row.seq);
}
