import { browser } from "#imports";
import { lookupWord } from "./dictionary";
import {
	getExplanation,
	getLookup,
	getTrack,
	getTranslation,
	getVideo,
	openVideo,
	putExplanation,
	putLookup,
	putPrepared,
	putTrack,
	putTranslated,
	usageOf,
} from "./library";
import { CHANNEL, type DbRequest, type DbResponse } from "./messages";
import type { WordsDb } from "./schema";

/** Статьи словаря для слов реплики одним запросом (F5): `{ ran: [run] }`. */
export async function lookupWords(db: WordsDb, words: string[]) {
	const unique = [...new Set(words)];
	const found = await Promise.all(unique.map((word) => lookupWord(db, word)));
	return Object.fromEntries(unique.map((word, i) => [word, found[i]]));
}

async function handle(
	db: WordsDb,
	req: DbRequest,
	dictionary: Promise<unknown>,
): Promise<unknown> {
	// Словарь ещё грузится при первом запуске — ждём его, а не отвечаем «нет в словаре».
	if (req.op === "lookupWords") {
		await dictionary;
		return lookupWords(db, req.words);
	}
	if (req.op === "openVideo") return void (await openVideo(db, req.meta));
	if (req.op === "getVideo") return getVideo(db, req.key);
	if (req.op === "usageOf") return usageOf(db, req.videoKey);
	if (req.op === "getTrack") return getTrack(db, req.key);
	if (req.op === "putTrack") return putTrack(db, req.track);
	if (req.op === "getTranslation") return getTranslation(db, req.key);
	if (req.op === "putPrepared") return putPrepared(db, req.head, req.prep);
	if (req.op === "putTranslated")
		return putTranslated(db, req.head, req.byCue, req.batch);
	if (req.op === "getLookup") return getLookup(db, req.key);
	if (req.op === "putLookup") return putLookup(db, req.row);
	if (req.op === "getExplanation") return getExplanation(db, req.key);
	if (req.op === "putExplanation") return putExplanation(db, req.row);
	// Контент-скрипт новее фона (Chrome держит старый service worker): говорим прямо, а не пишем мусор.
	throw new Error(
		`фон не знает операцию «${(req as { op: string }).op}»: перезагрузите расширение`,
	);
}

/** В фоне: отвечает на запросы контент-скриптов. `dictionary` — загрузка словаря в IndexedDB. */
export function serveDb(db: WordsDb, dictionary: Promise<unknown>) {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as DbRequest | undefined;
		if (req?.channel !== CHANNEL) return;
		handle(db, req, dictionary).then(
			(value) => sendResponse({ ok: true, value } satisfies DbResponse),
			(error: unknown) =>
				sendResponse({ ok: false, error: String(error) } satisfies DbResponse),
		);
		return true;
	});
}
