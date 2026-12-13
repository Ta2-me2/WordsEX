import type { WordRow } from "./collection";
import type { ExportDraft } from "./export";
import {
	deckFullName,
	type OutboxRow,
	type PackRow,
	PERMANENT_CODES,
	UNCERTAIN_CODES,
} from "./outbox";
import type { WordsOutbound, WordsSink } from "./ports";
import type { VideoMeta } from "./video";

// Разбор очереди отправки в Words (этап М4): по порядку, пока не упрёмся в связь или в неготовое слово.

export interface OutboxStore {
	next(now: number): Promise<OutboxRow | null>;
	wordPack(wordId: string): Promise<{ video: VideoMeta; word: WordRow } | null>;
	/** `false` — запись или слово уже сняты отменой: `push` не нужен. */
	begin(
		row: OutboxRow & { kind: "add" },
		sent: { term: string; deck: string },
	): Promise<boolean>;
	retry(row: OutboxRow, maybeDelivered: boolean): Promise<void>;
	packDraft(row: PackRow): Promise<ExportDraft | null>;
	finish(
		row: OutboxRow,
		at: number,
		phrases?: { peekKeys: string[]; deck: string; wordIds: string[] },
	): Promise<void>;
	drop(row: OutboxRow): Promise<void>;
}

export interface DrainResult {
	sent: number;
	/** Код ошибки, на которой проход остановился; запись осталась в очереди. */
	stopped?: string;
}

export function createOutboxDrain(deps: {
	store: OutboxStore;
	out: WordsOutbound;
	sink: WordsSink;
	now?: () => number;
}): { drain(): Promise<DrainResult> } {
	const now = deps.now ?? Date.now;
	const { store, out, sink } = deps;

	async function once(): Promise<DrainResult> {
		let sent = 0;
		for (
			let row = await store.next(now());
			row;
			row = await store.next(now())
		) {
			let res: Awaited<ReturnType<WordsOutbound["remove"]>>;
			let phrases:
				| { peekKeys: string[]; deck: string; wordIds: string[] }
				| undefined;
			try {
				if (row.kind === "add") {
					const data = await store.wordPack(row.wordId);
					if (!data) {
						await store.drop(row);
						continue;
					}
					const file = sink.write({
						video: data.video,
						words: [data.word],
						phrases: [],
						clips: new Map(),
						nativeCode: data.word.lang ?? "ru",
						learningCode: data.word.learning,
					});
					const go = await store.begin(row, {
						term: data.word.term,
						deck: deckFullName(data.video),
					});
					if (!go) continue;
					res = await out.push(file.name, file.bytes);
				} else if (row.kind === "pack") {
					const draft = await store.packDraft(row);
					if (!draft) {
						await store.drop(row);
						continue;
					}
					const file = sink.write({
						video: draft.video,
						words: draft.words,
						phrases: draft.phrases,
						clips: new Map(Object.entries(draft.clips)),
						nativeCode: row.lang ?? "ru",
						learningCode: row.learning ?? "en",
					});
					phrases = {
						peekKeys: draft.peekKeys,
						deck: deckFullName(draft.video, true),
						wordIds: draft.words.map((word) => word.id),
					};
					res = await out.push(file.name, file.bytes);
				} else res = await out.remove([row.item]);
			} catch (error) {
				// Не дошли до отправки (например, «Нечего экспортировать»): повтор не поможет.
				console.warn("[Words EX] отправка в Words не собрана", error);
				await store.retry(row, false);
				await store.drop(row);
				continue;
			}
			if (res.ok) {
				await store.finish(row, now(), phrases);
				sent++;
				continue;
			}
			if (PERMANENT_CODES.includes(res.code)) {
				console.warn("[Words EX] Words отказал", res);
				await store.retry(row, false);
				await store.drop(row);
				continue;
			}
			await store.retry(row, UNCERTAIN_CODES.includes(res.code));
			return { sent, stopped: res.code };
		}
		return { sent };
	}

	// Один проход за раз; просьбы во время прохода сливаются в один следующий.
	let running: Promise<DrainResult> | null = null;
	let queued: Promise<DrainResult> | null = null;
	const start = () => {
		running = once().finally(() => {
			running = null;
		});
		return running;
	};
	return {
		drain() {
			if (!running) return start();
			if (!queued)
				queued = running.then(() => {
					queued = null;
					return start();
				});
			return queued;
		},
	};
}
