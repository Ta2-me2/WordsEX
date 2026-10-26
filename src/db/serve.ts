import { browser } from "#imports";
import {
	getTrack,
	getTranslation,
	getVideo,
	openVideo,
	putPrepared,
	putTrack,
	putTranslated,
	usageOf,
} from "./library";
import { CHANNEL, type DbRequest, type DbResponse } from "./messages";
import type { WordsDb } from "./schema";

async function handle(db: WordsDb, req: DbRequest): Promise<unknown> {
	if (req.op === "openVideo") return void (await openVideo(db, req.meta));
	if (req.op === "getVideo") return getVideo(db, req.key);
	if (req.op === "usageOf") return usageOf(db, req.videoKey);
	if (req.op === "getTrack") return getTrack(db, req.key);
	if (req.op === "putTrack") return putTrack(db, req.track);
	if (req.op === "getTranslation") return getTranslation(db, req.key);
	if (req.op === "putPrepared") return putPrepared(db, req.head, req.prep);
	return putTranslated(db, req.head, req.byCue, req.batch);
}

/** В фоне: отвечает на запросы контент-скриптов. */
export function serveDb(db: WordsDb) {
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as DbRequest | undefined;
		if (req?.channel !== CHANNEL) return;
		handle(db, req).then(
			(value) => sendResponse({ ok: true, value } satisfies DbResponse),
			(error: unknown) =>
				sendResponse({ ok: false, error: String(error) } satisfies DbResponse),
		);
		return true;
	});
}
