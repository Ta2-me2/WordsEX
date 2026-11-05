import { browser } from "#imports";
import { createOutboxDrain } from "../../core/outbox-drain";
import { getVideo } from "../../db/library";
import {
	beginTask,
	dropTask,
	finishTask,
	nextDue,
	packDraft,
	retryTask,
} from "../../db/outbox";
import type { WordsDb } from "../../db/schema";
import { peeksChanged, wordsChanged } from "../../db/serve";
import { createNativeOutbound, sendTransport } from "./native-bridge";
import { createWordspackSink } from "./wordspack-writer";

/**
 * В фоне: очередь отправки в Words (этап М4). Возвращает «разобрать очередь сейчас»: зовётся после
 * `wordReady`, после отмены, после удачной сверки с мостом и при старте.
 */
export function serveOutbox(db: WordsDb): () => void {
	const { drain } = createOutboxDrain({
		store: {
			next: (now) => nextDue(db, now),
			wordPack: async (wordId) => {
				const word = await db.words.get(wordId);
				const video = word && (await getVideo(db, word.videoKey));
				return word && video ? { video, word } : null;
			},
			begin: (row, sent) => beginTask(db, row, sent),
			retry: (row, maybeDelivered) => retryTask(db, row, maybeDelivered),
			packDraft: (row) => packDraft(db, row),
			finish: async (row, at, phrases) => {
				await finishTask(db, row, at, phrases);
				await Promise.all([wordsChanged(), peeksChanged()]);
			},
			drop: (row) => dropTask(db, row),
		},
		out: createNativeOutbound(
			sendTransport((host, message) =>
				browser.runtime.sendNativeMessage(host, message as object),
			),
		),
		sink: createWordspackSink({
			version: browser.runtime.getManifest().version,
		}),
	});
	return () =>
		void drain().catch((error: unknown) =>
			console.warn("[Words EX] очередь отправки в Words", error),
		);
}
