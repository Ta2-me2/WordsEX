import { sniffFormat } from "../../../core/formats/sniff";
import { decodeSubtitleBytes } from "../../../core/formats/text";

// Ответы с субтитрами, которые получает сам плеер (живая проверка myflixerz 28.11.2026, DECISIONS
// п. 247). Скрипт MAIN-мира кадра смотрит ответы `fetch` и `XMLHttpRequest`: похожие на субтитры по
// содержимому (WebVTT, SRT, ASS, TTML) передаются скрипту сайта событием вместе с текстом. Так
// ловятся файлы, которые повторно не скачать: одноразовые адреса («404 Removed» на втором запросе),
// прокси с непрозрачным адресом без расширения. Без `#imports`: функции проверяют модульные тесты.

/** Событие на `document`: `detail` — JSON `{ url, text }` (между мирами проходят только строки). */
export const SUBTITLE_EVENT = "words-ex:subtitle-response";
/** Скрипт сайта просит повторить пойманное до его запуска. */
export const REPLAY_EVENT = "words-ex:subtitle-replay";

/** Больше субтитры не бывают; больше — сегмент видео или мусор, не смотрим. */
export const MAX_HOOK_BYTES = 5 * 1024 * 1024;
/** Сколько текста смотреть, чтобы узнать формат. */
const HEAD_CHARS = 1024;
/** Сколько пойманного держать для повтора. */
const KEEP = 20;

const SUBTITLE_FORMATS = new Set(["vtt", "srt", "ass", "ttml"]);

/** Начало ответа похоже на файл субтитров. */
export function isSubtitleText(head: string): boolean {
	return SUBTITLE_FORMATS.has(sniffFormat(head));
}

/** Тип ответа, который точно не субтитры: видео, звук, картинки, шрифты. */
export function skipContentType(type: string): boolean {
	return /^(video|audio|image|font)\//i.test(type.trim());
}

interface Caught {
	url: string;
	text: string;
}

type HookWindow = Window & typeof globalThis & { __wordsExHook?: boolean };

export function installSubtitleHook(win: HookWindow = window as HookWindow) {
	if (win.__wordsExHook) return;
	win.__wordsExHook = true;
	const doc = win.document;
	const kept: Caught[] = [];
	const seen = new Set<string>();

	const emit = (item: Caught) =>
		doc.dispatchEvent(
			new CustomEvent(SUBTITLE_EVENT, { detail: JSON.stringify(item) }),
		);

	const report = (url: string, text: string) => {
		if (!url || text.length > MAX_HOOK_BYTES) return;
		if (!isSubtitleText(text.slice(0, HEAD_CHARS * 4))) return;
		const key = `${url}\n${text.length}`;
		if (seen.has(key)) return;
		seen.add(key);
		const item = { url, text };
		kept.push(item);
		if (kept.length > KEEP) kept.shift();
		emit(item);
	};

	doc.addEventListener(REPLAY_EVENT, () => {
		for (const item of kept) emit(item);
	});

	// ── fetch: копия ответа читается до первых байт; не субтитры — чтение отменяется ──
	const nativeFetch = win.fetch;
	if (typeof nativeFetch === "function") {
		const inspect = async (res: Response, url: string) => {
			if (skipContentType(res.headers.get("content-type") ?? "")) return;
			if (Number(res.headers.get("content-length") ?? 0) > MAX_HOOK_BYTES)
				return;
			const reader = res.clone().body?.getReader();
			if (!reader) return;
			const chunks: Uint8Array[] = [];
			let size = 0;
			let checked = false;
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				chunks.push(value);
				size += value.byteLength;
				if (size > MAX_HOOK_BYTES) return void reader.cancel();
				if (!checked && size >= HEAD_CHARS) {
					checked = true;
					const head = decodeSubtitleBytes(joinBytes(chunks, size));
					if (!isSubtitleText(head)) return void reader.cancel();
				}
			}
			report(res.url || url, decodeSubtitleBytes(joinBytes(chunks, size)));
		};
		const wrapped = function (
			this: unknown,
			...args: Parameters<typeof fetch>
		) {
			const pending = nativeFetch.apply(this, args);
			const input = args[0];
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: (input?.url ?? "");
			pending.then(
				(res) => void inspect(res, url).catch(() => undefined),
				() => undefined,
			);
			return pending;
		};
		// Сайты сверяют `fetch.toString()` с родным: обёртка выглядит так же.
		Object.defineProperty(wrapped, "toString", {
			value: () => Function.prototype.toString.call(nativeFetch),
		});
		win.fetch = wrapped as typeof fetch;
	}

	// ── XMLHttpRequest: текст или буфер уже в памяти, смотрим после `load` ──
	const proto = win.XMLHttpRequest?.prototype;
	if (proto) {
		const nativeOpen = proto.open;
		const urls = new WeakMap<XMLHttpRequest, string>();
		proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
			// Один объект открывают заново для следующего запроса: слушатель — один раз.
			if (!urls.has(this)) {
				this.addEventListener("load", () => {
					try {
						inspectXhr(this, urls.get(this) ?? "");
					} catch {}
				});
			}
			urls.set(this, String(args[1] ?? ""));
			return (nativeOpen as (...a: unknown[]) => void).apply(this, args);
		} as typeof proto.open;
		Object.defineProperty(proto.open, "toString", {
			value: () => Function.prototype.toString.call(nativeOpen),
		});
	}

	const inspectXhr = (xhr: XMLHttpRequest, url: string) => {
		const where = xhr.responseURL || url;
		const type = xhr.responseType;
		if (type === "" || type === "text") {
			report(where, xhr.responseText);
			return;
		}
		if (type === "arraybuffer" && xhr.response instanceof ArrayBuffer) {
			const buffer = xhr.response;
			if (buffer.byteLength > MAX_HOOK_BYTES) return;
			const head = decodeSubtitleBytes(buffer.slice(0, HEAD_CHARS));
			if (isSubtitleText(head)) report(where, decodeSubtitleBytes(buffer));
		}
	};
}

function joinBytes(chunks: Uint8Array[], size: number): Uint8Array {
	const out = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		out.set(chunk, at);
		at += chunk.byteLength;
	}
	return out;
}
