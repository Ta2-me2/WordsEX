import { browser } from "#imports";
import { LEARNING_KEY, learningOf, meaningsLang } from "../../core/i18n";
import { isKnownSummary } from "../../core/known";
import { type BridgeLink, createKnownSync } from "../../core/known-sync";
import type { LangCode } from "../../core/languages";
import { forgetGoneFromWords } from "../../db/library";
import type { WordsDb } from "../../db/schema";
import { saveKnown, wordsChanged } from "../../db/serve";
import { BRIDGE_KEY, extensionSettings, KNOWN_KEY } from "../settings";
import { BRIDGE_SYNC } from "./bridge-client";
import { createNativeBridge, sendTransport } from "./native-bridge";

const settings = extensionSettings();

/**
 * В фоне: известные слова из Words через мост. Возвращает «сверить сейчас» для поводов фона
 * (открыли видео); вкладки и панель просят сообщением `BRIDGE_SYNC`.
 */
export function serveBridgeSync(
	db: WordsDb,
	dictionary: Promise<unknown>,
	/** После удачной сверки: связь есть, можно разобрать очередь отправки (М4). */
	afterLinked?: () => void,
	/** После каждого удачного `hello`. */
	onHello?: (features: readonly string[] | undefined) => void,
	/** Словари языков (Я6): леммы известных слов другого языка — по его словарю (Я7b). */
	langDicts?: { ready(lang: LangCode): Promise<boolean> },
): () => void {
	const learnings = async () => learningOf(await settings.get(LEARNING_KEY));
	const bridge = createNativeBridge(
		sendTransport((host, message) =>
			browser.runtime.sendNativeMessage(host, message as object),
		),
	);
	const { sync } = createKnownSync({
		bridge,
		summary: async () => {
			const value = await settings.get(KNOWN_KEY);
			return isKnownSummary(value) ? value : undefined;
		},
		native: () => meaningsLang.peek(),
		learnings,
		onHello: ({ features }) => onHello?.(features),
		apply: async (terms, changedAt, present) => {
			const native = meaningsLang.peek();
			await saveKnown(db, dictionary, terms, "Words", changedAt, native, {
				learnings: await learnings(),
				ready: async (lang) => (await langDicts?.ready(lang)) ?? false,
			});
			// Words — главный: удалённое там уходит и из коллекции (решение 06.11.2026).
			const at = Date.parse(changedAt);
			if (Number.isNaN(at)) return;
			const gone = await forgetGoneFromWords(db, present, at, native);
			if (gone) {
				console.info(
					`[Words EX] удалены в Words — убраны из коллекции: ${gone}`,
				);
				await wordsChanged();
			}
		},
		// Пишем, только если состояние изменилось: ключ слушает панель.
		setLink: async (link: BridgeLink) => {
			const old = await settings.get(BRIDGE_KEY);
			if (JSON.stringify(old) !== JSON.stringify(link))
				await settings.set(BRIDGE_KEY, link);
		},
	});
	const run = () =>
		sync().then((link) => {
			if (link.link === "linked") afterLinked?.();
			return link;
		});
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		if ((msg as { channel?: string } | undefined)?.channel !== BRIDGE_SYNC)
			return;
		run().then(sendResponse);
		return true;
	});
	return () => void run();
}
