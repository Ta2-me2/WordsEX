import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import type { PublicPath } from "wxt/browser";
import { browser, defineBackground } from "#imports";
import { serveAudioCollect } from "../adapters/audio/collect-background";
import { createLangDictionaries, dictLangsOf } from "../adapters/dictionaries";
import { serveInstall } from "../adapters/install";
import {
	VIDEO_LANGS_KEY,
	videoLangsOf,
} from "../adapters/platforms/video-langs";
import { serveWeb } from "../adapters/platforms/web/background";
import { PINS_KEY, pinnedLangs } from "../adapters/platforms/web/pins";
import { serveWebProbe } from "../adapters/platforms/web/probe-background";
import { serveRate } from "../adapters/rate-prompt-page";
import {
	ANTHROPIC_KEY,
	CUSTOM_KEY,
	CUSTOM_URL_KEY,
	extensionSettings,
	GEMINI_KEY,
	onSettingsChange,
} from "../adapters/settings";
import { serveTabStatus, USAGE_AT_KEY } from "../adapters/tab-status";
import { createClaudeTranslator } from "../adapters/translators/anthropic";
import { LLM_PORT, serveLlmPort } from "../adapters/translators/cloud";
import { createGeminiTranslator } from "../adapters/translators/gemini";
import {
	createOpenAiTranslator,
	isThisMac,
	normalizeBase,
} from "../adapters/translators/openai";
import { loadUiStrings, serveCatalogs } from "../adapters/ui-strings";
import { serveBridgeProbe } from "../adapters/words/bridge-probe";
import { serveOutbox } from "../adapters/words/bridge-push";
import { serveBridgeSync } from "../adapters/words/bridge-sync";
import { serveKeySync } from "../adapters/words/key-push";
import { serveStudyTime } from "../adapters/words/time-push";
import { DICTS_KEY } from "../core/dict-state";
import type { DictBundle, DictMeta } from "../core/dictionary";
import {
	LEARNING_KEY,
	learningOf,
	loadMeanings,
	MEANINGS_KEY,
} from "../core/i18n";
import type { UsageMeta } from "../core/llm/translator";
import type { Translator } from "../core/ports";
import type { TranslatorInfo } from "../core/translation";
import { costOf, type Tokens } from "../core/usage";
import { ensureDictionary } from "../db/dictionary";
import { addUsage } from "../db/library";
import { openDb, type WordsDb } from "../db/schema";
import { serveDb } from "../db/serve";

// БД открывается в `main`: модуль точки входа WXT импортирует ещё и при сборке.
let db: WordsDb | null = null;
const spent = { input: 0, output: 0, usd: 0 };

/**
 * Каждый реальный запрос к облачному провайдеру — строка `usage` (F4): по ней панель считает
 * цену серии. В консоль фона — то же с начала его жизни: для сверки с консолью провайдера.
 */
const recordUsage =
	(info: TranslatorInfo) => (tokens: Tokens, meta: UsageMeta) => {
		const costUsd = info.price ? costOf(tokens, info.price) : 0;
		const tokensIn = tokens.input + tokens.cacheRead + tokens.cacheWrite;
		spent.input += tokensIn;
		spent.output += tokens.output;
		spent.usd += costUsd;
		console.info(
			`[Words EX] ${info.label ?? info.provider} ${meta.kind}: вход ${tokens.input} (кэш ${tokens.cacheRead}/${tokens.cacheWrite}), выход ${tokens.output}; ` +
				`всего вход ${spent.input}, выход ${spent.output}, ≈ $${spent.usd.toFixed(4)}`,
		);
		if (!meta.videoKey || !db) return;
		addUsage(db, {
			videoKey: meta.videoKey,
			kind: meta.kind,
			provider: info.provider,
			model: info.model,
			tokensIn,
			tokensOut: tokens.output,
			costUsd,
			at: Date.now(),
		})
			.then(() => browser.storage.session.set({ [USAGE_AT_KEY]: Date.now() }))
			.catch((error: unknown) =>
				console.warn("[Words EX] usage не записался", error),
			);
	};

// Подготовка и пачка у облачных провайдеров отвечают за секунды — десятки секунд.
const REQUEST_TIMEOUT_MS = 90_000;

// Ключ каждого провайдера — свой.
const KEYS: Record<string, string> = {
	anthropic: ANTHROPIC_KEY,
	gemini: GEMINI_KEY,
};

// Без повторов SDK: лимит и сбой сети повторяет ядро (`core/retry.ts`), потом — запасной Chrome.
// Запрос, повисший на соединении после смены сети, — сбой сети через 90 с, а не через 10 мин
// по умолчанию: его повторит ядро.
function createTranslator(info: TranslatorInfo, key: string): Translator {
	if (info.provider === "gemini")
		return createGeminiTranslator(
			new GoogleGenAI({
				apiKey: key,
				httpOptions: { timeout: REQUEST_TIMEOUT_MS },
			}),
			info,
			recordUsage(info),
		);
	return createClaudeTranslator(
		new Anthropic({
			apiKey: key,
			dangerouslyAllowBrowser: true,
			maxRetries: 0,
			timeout: REQUEST_TIMEOUT_MS,
		}),
		recordUsage(info),
		info,
	);
}

// Переводчики на текущие ключи: ключ читаем на каждый запрос, клиент держим, пока ключ тот же.
const translators = new Map<string, { key: string; translator: Translator }>();

/** Переводчик под `info` запроса: провайдер, модель и тариф — те, под чей кэш ляжет ответ. */
async function translatorFor(info: TranslatorInfo): Promise<Translator | null> {
	if (info.provider === "custom") return customFor(info);
	const name = KEYS[info.provider];
	if (!name) return null;
	const key = (await browser.storage.local.get(name))[name];
	if (typeof key !== "string" || !key) return null;
	const id = JSON.stringify(info);
	const held = translators.get(id);
	if (held?.key === key) return held.translator;
	const translator = createTranslator(info, key);
	translators.set(id, { key, translator });
	return translator;
}

/**
 * Custom API (27i): адрес и ключ — из настроек. Ключ уходит только на адрес из настроек, а не на
 * тот, что прислала вкладка; серверу на этом Mac ключ не нужен.
 */
async function customFor(info: TranslatorInfo): Promise<Translator | null> {
	const s = await browser.storage.local.get([CUSTOM_URL_KEY, CUSTOM_KEY]);
	const url = s[CUSTOM_URL_KEY];
	const base = typeof url === "string" ? normalizeBase(url) : null;
	if (!base || base !== info.endpoint) return null;
	const raw = s[CUSTOM_KEY];
	const key = typeof raw === "string" ? raw.trim() : "";
	if (!key && !isThisMac(base)) return null;
	const id = JSON.stringify(info);
	const held = translators.get(id);
	if (held?.key === key) return held.translator;
	const translator = createOpenAiTranslator(
		{ base, key, timeoutMs: REQUEST_TIMEOUT_MS },
		info,
		recordUsage(info),
	);
	translators.set(id, { key, translator });
	return translator;
}

// Словарь лежит в расширении сжатым (этап 13): разжимаем родным `DecompressionStream`.
async function fetchJson<T>(path: PublicPath, gzip = false): Promise<T> {
	const res = await fetch(browser.runtime.getURL(path));
	if (!res.ok || !res.body) throw new Error(`${path}: ${res.status}`);
	if (!gzip) return res.json();
	return new Response(
		res.body.pipeThrough(new DecompressionStream("gzip")),
	).json();
}

/** Словарь в IndexedDB — при первом запуске и после обновления словаря. Без него всё остальное работает. */
async function loadDictionary(db: WordsDb) {
	const started = Date.now();
	const meta = await fetchJson<DictMeta>("/dictionary.meta.json");
	const loaded = await ensureDictionary(db, meta.version, () =>
		fetchJson<DictBundle>("/dictionary.json.gz", true),
	);
	if (loaded)
		console.info(
			`[Words EX] словарь ${meta.version} загружен за ${Date.now() - started} мс: лемм ${meta.lemmas}, форм ${meta.forms}`,
		);
}

/**
 * Словари других языков (Я6): из `dictionaries/<язык>` расширения — в IndexedDB при первом видео
 * на языке. Словари ненужных языков удаляются при старте и при смене настройки.
 */
function serveLangDictionaries(db: WordsDb) {
	const dicts = createLangDictionaries({
		db,
		// Путь собран из кода языка: в списке `PublicPath` WXT он есть, но литералом его не назвать.
		meta: (lang) =>
			fetchJson<DictMeta>(`/dictionaries/${lang}.meta.json` as PublicPath),
		bundle: (lang) =>
			fetchJson<DictBundle>(
				`/dictionaries/${lang}.json.gz` as PublicPath,
				true,
			),
		// Язык, выбранный в панели для видео, — тоже: дорожка по нему уже на экране (этап 32).
		wanted: async () => {
			const settings = extensionSettings();
			const [learning, chosen, pins] = await Promise.all([
				settings.get(LEARNING_KEY),
				settings.get(VIDEO_LANGS_KEY),
				settings.get(PINS_KEY),
			]);
			return dictLangsOf(
				learningOf(learning),
				videoLangsOf(chosen),
				pinnedLangs(pins),
			);
		},
		publish: (states) => browser.storage.local.set({ [DICTS_KEY]: states }),
		stored: async () => (await browser.storage.local.get(DICTS_KEY))[DICTS_KEY],
		log: (line) => console.info(line),
	});
	dicts
		.start()
		.catch((error: unknown) =>
			console.warn("[Words EX] словари языков: сверка не вышла", error),
		);
	onSettingsChange([LEARNING_KEY, VIDEO_LANGS_KEY, PINS_KEY], () => {
		dicts
			.prune()
			.catch((error: unknown) =>
				console.warn("[Words EX] словари языков: сверка не вышла", error),
			);
	});
	return dicts;
}

export default defineBackground(() => {
	console.info("[Words EX] background");
	// Язык интерфейса (этап 27): ошибки фона видны в панели.
	// Каталоги строк — контент-скриптам (30a): слушатель — до первого `await`.
	serveCatalogs();
	serveInstall();
	serveRate();
	void loadUiStrings("page");
	// Язык значений (27h): пакет сбора и сверка с Words — по профилю этого языка.
	loadMeanings(extensionSettings(), (cb) =>
		onSettingsChange([MEANINGS_KEY], cb),
	);
	browser.sidePanel
		.setPanelBehavior({ openPanelOnActionClick: true })
		.catch(console.error);
	db = openDb();
	const dictionary = loadDictionary(db).catch((error: unknown) =>
		console.warn("[Words EX] словарь не загрузился", error),
	);
	// Мост к Words (этап М3): известные слова. Открытие видео — повод сверить их с Words.
	// Очередь отправки в Words (М4): слово уходит после «+», отмена — после ✓; нет связи — ждёт.
	const drain = serveOutbox(db);
	// Ключи API — и в Words (27i-c): после сверки известно, умеет ли Words их принимать.
	const sendKeys = serveKeySync();
	const afterLinked = () => {
		drain();
		sendKeys();
	};
	// Время Practice — в статистику Words (М10).
	const sendTime = serveStudyTime();
	const langDicts = serveLangDictionaries(db);
	const syncWords = serveBridgeSync(
		db,
		dictionary,
		afterLinked,
		sendTime,
		langDicts,
	);
	// Изучаемые языки сменились (Я7b): известные слова — по профилям новых языков.
	onSettingsChange([LEARNING_KEY], syncWords);
	serveDb(db, dictionary, syncWords, drain, langDicts);
	drain();
	serveTabStatus();
	serveAudioCollect(db, drain);
	// Любые сайты (Л3): включение, регистрация скрипта, вставка в кадры, скачивание субтитров.
	serveWeb();
	if (import.meta.env.DEV || import.meta.env.WXT_E2E) {
		serveBridgeProbe();
		serveWebProbe();
	}
	browser.runtime.onConnect.addListener((port) => {
		if (port.name === LLM_PORT) serveLlmPort(port, translatorFor);
	});
});
