import type { AudioLine } from "../core/audio-plan";
import type { PeekRow } from "../core/diary";
import type { ExportDraft } from "../core/export";
import { phraseCards } from "../core/export";
import { type LangCode, langOfTrackKey } from "../core/languages";
import type { AddRow, OutboxRow, PackRow } from "../core/outbox";
import { draftOf, getVideo, peeksOf, wordsOf } from "./library";
import type { WordsDb } from "./schema";

// Очередь отправки в Words (этап М4). Порядок — по `seq`: «добавил → отменил» уходит так же.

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
	phrases?: { peekKeys: string[]; deck: string; wordIds: string[] },
): Promise<void> {
	await db.transaction("rw", db.outbox, db.words, db.peeks, async () => {
		if (row.seq !== undefined) await db.outbox.delete(row.seq);
		if (row.kind === "add")
			await db.words.where("id").equals(row.wordId).modify({ exportedAt: at });
		if (row.kind === "pack" && phrases) {
			if (phrases.peekKeys.length)
				await db.peeks
					.where("key")
					.anyOf(phrases.peekKeys)
					.modify({ exportedAt: at, sentDeck: phrases.deck });
			// Голос слова ушёл: запоминаем, какой именно клип.
			await db.words
				.where("id")
				.anyOf(phrases.wordIds)
				.modify((word) => {
					word.clipSentKey = word.audioKey;
				});
		}
	});
}

export async function dropTask(db: WordsDb, row: OutboxRow): Promise<void> {
	if (row.seq !== undefined) await db.outbox.delete(row.seq);
}

/**
 * После «Собрать аудио» (М4b): клипы слов серии и фразы-карточки — пакетом за ранее поставленными.
 * Пусто — записи нет.
 */
export async function enqueuePack(
	db: WordsDb,
	videoKey: string,
	lines: readonly AudioLine[],
	/** Язык значений сейчас (27h): пакет уходит в профиль этого языка, слова — только его. */
	lang: LangCode = "ru",
): Promise<boolean> {
	const words = await wordsOf(db, videoKey);
	const peeks = await peeksOf(db, videoKey);
	const plannedPeeks = new Set(lines.flatMap((line) => line.peekKeys));
	// Все слова серии, чей клип ещё не уходил: потерянный пакет догоняется следующим сбором.
	const pending = words.filter(
		(word) =>
			word.audioKey &&
			word.audioKey !== word.clipSentKey &&
			(word.lang ?? "ru") === lang,
	);
	const cards = phraseCards(peeks, words).filter(
		(peek) => !peek.sentDeck || (plannedPeeks.has(peek.key) && peek.audioKey),
	);
	// Пачка на изучаемый язык (Я7a): слово — в профиль своего `learning`, фраза — языка дорожки.
	const peekLang = (peek: PeekRow): LangCode =>
		langOfTrackKey(peek.trackKey) ?? "en";
	const learnings = [
		...new Set([
			...pending.map((word) => word.learning),
			...cards.map(peekLang),
		]),
	];
	for (const learning of learnings)
		await db.outbox.add({
			kind: "pack",
			videoKey,
			wordIds: pending
				.filter((word) => word.learning === learning)
				.map((word) => word.id),
			peekKeys: cards
				.filter((peek) => peekLang(peek) === learning)
				.map((peek) => peek.key),
			...(lang !== "ru" && { lang }),
			...(learning !== "en" && { learning }),
		});
	return learnings.length > 0;
}

/** Что уходит пакетом сбора по свежей БД; нечего отправлять — `null`. */
export async function packDraft(
	db: WordsDb,
	row: PackRow,
): Promise<ExportDraft | null> {
	const video = await getVideo(db, row.videoKey);
	if (!video) return null;
	const all = await wordsOf(db, row.videoKey);
	const words = all
		.filter(
			(word) =>
				row.wordIds.includes(word.id) &&
				word.sentDeck &&
				word.sentTerm &&
				word.audioKey &&
				// Голос — к слову в профиле той же пары (27h, Я7a).
				(word.lang ?? "ru") === (row.lang ?? "ru") &&
				word.learning === (row.learning ?? "en"),
		)
		.map((word) => ({ ...word, term: word.sentTerm as string }));
	const peeks = phraseCards(await peeksOf(db, row.videoKey), all).filter(
		(peek) => row.peekKeys.includes(peek.key),
	);
	if (!words.length && !peeks.length) return null;
	return draftOf(db, video, words, peeks, row.lang ?? "ru");
}
