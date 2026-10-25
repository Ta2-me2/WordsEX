import { defineContentScript } from "#imports";

// Разведка (этап 2a, только dev): что Netflix отдаёт в манифесте и какое у плеера API.
// В 2b этот файл станет настоящим перехватчиком, а данные отсюда лягут в tests/fixtures.
interface Recon {
	manifests: unknown[];
	/** Крупные ответы JSON.parse: откуда что приходит, если манифест не нашёлся. */
	seen: { via: string; size: number; keys: string[]; hits: string[] }[];
	/** Ответы CDN без /range/: кандидаты в файлы субтитров. */
	texts: { url: string; length: number; head: string }[];
	/** Адреса fetch/XHR: откуда плеер берёт субтитры. */
	requests: string[];
	/** Скачивает файл со всем собранным: так не нужно копировать из консоли. */
	save(): void;
	ttml: string | null;
	summary(): unknown[];
	fetchTtml(): Promise<string>;
	probe(): unknown;
}

// Пути к ключам, похожим на субтитры: где в большом ответе искать дорожки.
const HIT = /timed|text|subtitle|ttml|dfxp|download|caption/i;
function hitPaths(value: unknown, path = "$", depth = 0, out: string[] = []) {
	if (!value || typeof value !== "object" || depth > 7 || out.length > 80)
		return out;
	for (const [key, child] of Object.entries(value)) {
		const here = `${path}.${key}`;
		if (HIT.test(key))
			out.push(
				`${here}${Array.isArray(child) ? `[${child.length}]` : typeof child === "object" ? "{}" : `=${String(child).slice(0, 40)}`}`,
			);
		hitPaths(child, here, depth + 1, out);
	}
	return out;
}

// Манифест может лежать в корне, в `result` или глубже (формат Netflix менялся): ищем на глубину до 5.
function findTracks(value: unknown, depth = 0): unknown[] | null {
	if (!value || typeof value !== "object" || depth > 5) return null;
	const obj = value as Record<string, unknown>;
	if (Array.isArray(obj.timedtexttracks)) return obj.timedtexttracks;
	for (const child of Object.values(obj)) {
		const found = findTracks(child, depth + 1);
		if (found) return found;
	}
	return null;
}

// Первая ссылка на файл субтитров в `ttDownloadables`, любой профиль.
function ttUrls(track: unknown): { profile: string; url: string }[] {
	const dl = (track as { ttDownloadables?: Record<string, unknown> })
		.ttDownloadables;
	if (!dl) return [];
	return Object.entries(dl).flatMap(([profile, entry]) => {
		const e = entry as {
			downloadUrls?: Record<string, string>;
			urls?: { url?: string }[];
		};
		const urls = [
			...Object.values(e.downloadUrls ?? {}),
			...(e.urls ?? []).map((u) => u.url ?? ""),
		].filter(Boolean);
		return urls.slice(0, 1).map((url) => ({ profile, url }));
	});
}

function playerApi() {
	const app = (
		window as unknown as {
			netflix?: {
				appContext?: {
					state?: {
						playerApp?: {
							getAPI?: () => {
								videoPlayer?: Record<string, unknown> & {
									getAllPlayerSessionIds?: () => string[];
								};
							};
						};
					};
				};
			};
		}
	).netflix?.appContext?.state?.playerApp;
	return app?.getAPI?.().videoPlayer ?? null;
}

// MAIN world на document_start: отсюда будем перехватывать данные плеера раньше страницы.
export default defineContentScript({
	matches: ["*://*.netflix.com/*"],
	world: "MAIN",
	runAt: "document_start",
	main() {
		console.info("[Words EX] netflix.main");
		if (!import.meta.env.DEV) return;

		const recon: Recon = {
			manifests: [],
			seen: [],
			texts: [],
			requests: [],
			save() {
				const done = new WeakSet<object>();
				const text = JSON.stringify(
					{
						summary: recon.summary(),
						seen: recon.seen,
						requests: recon.requests,
						texts: recon.texts,
						probe: recon.probe(),
						ttml: recon.ttml,
					},
					(_key, value) => {
						if (typeof value === "function") return undefined;
						if (value && typeof value === "object") {
							if (done.has(value)) return "[цикл]";
							done.add(value);
						}
						return value;
					},
					1,
				);
				const link = document.createElement("a");
				link.href = URL.createObjectURL(new Blob([text]));
				link.download = "words-ex-netflix.json";
				link.click();
				console.info(`[Words EX] words-ex-netflix.json: ${text.length} байт`);
			},
			ttml: null,
			summary: () =>
				recon.manifests.map((m) => ({
					movieId: (m as { result?: { movieId?: unknown } }).result?.movieId,
					tracks: (findTracks(m) ?? []).map((t) => {
						const tr = t as Record<string, unknown>;
						return {
							language: tr.language,
							trackType: tr.trackType,
							rawTrackType: tr.rawTrackType,
							isNoneTrack: tr.isNoneTrack,
							isForcedNarrative: tr.isForcedNarrative,
							profiles: ttUrls(t).map((u) => u.profile),
						};
					}),
				})),
			async fetchTtml() {
				const last = recon.manifests.at(-1);
				const en = (findTracks(last) ?? []).find(
					(t) =>
						/^en/i.test(String((t as { language?: string }).language)) &&
						!(t as { isNoneTrack?: boolean }).isNoneTrack &&
						ttUrls(t).length,
				);
				const found = en ? ttUrls(en)[0] : undefined;
				if (!found) throw new Error("нет английской дорожки с URL");
				const text = await (await fetch(found.url)).text();
				recon.ttml = text;
				console.info(
					`[Words EX] TTML (${found.profile}): ${text.length} символов, copy(__wordsEx.ttml)`,
				);
				return text;
			},
			probe() {
				const api = playerApi();
				if (!api) return "playerApp.getAPI().videoPlayer не найден";
				const ids = api.getAllPlayerSessionIds?.() ?? [];
				const sessionFn = api.getVideoPlayerBySessionId as
					| ((id: string) => Record<string, unknown>)
					| undefined;
				const player = ids[0] && sessionFn ? sessionFn.call(api, ids[0]) : null;
				// Методы плеера могут быть своими свойствами или на любом уровне прототипов.
				const methods = new Set<string>();
				for (
					let o: object | null = player;
					o && o !== Object.prototype;
					o = Object.getPrototypeOf(o)
				)
					for (const k of Object.getOwnPropertyNames(o)) methods.add(k);
				const call = (name: string) => {
					try {
						return (player?.[name] as (() => unknown) | undefined)?.call(
							player,
						);
					} catch (e) {
						return `ошибка: ${e}`;
					}
				};
				return {
					apiMethods: Object.keys(api),
					sessionIds: ids,
					playerMethods: [...methods],
					currentTime: call("getCurrentTime"),
					duration: call("getDuration"),
					timedTextTracks: call("getTimedTextTrackList"),
					currentTextTrack: call("getTimedTextTrack"),
				};
			},
		};
		(window as unknown as { __wordsEx: Recon }).__wordsEx = recon;

		const note = (via: string, value: unknown, size: number) => {
			if (value && typeof value === "object" && size > 20_000)
				recon.seen.push({
					via,
					size,
					keys: Object.keys(value),
					hits: hitPaths(value),
				});
			if (findTracks(value)) {
				recon.manifests.push(value);
				console.info(
					`[Words EX] манифест с timedtexttracks (${via}), __wordsEx.summary():`,
					recon.summary().at(-1),
				);
			}
		};
		const noteUrl = (raw: string) => {
			if (recon.requests.length < 400) recon.requests.push(raw.slice(0, 300));
		};
		// Файл субтитров плеер качает с CDN целиком (без /range/): забираем тело, как только оно пришло.
		const maybeSubtitles = (url: string) =>
			/nflxvideo\.net\//.test(url) && !/\/range\//.test(url);
		const keepText = (url: string, text: string) => {
			recon.texts.push({
				url: url.slice(0, 200),
				length: text.length,
				head: text.slice(0, 200),
			});
			if (/<tt[\s>]|<\?xml|WEBVTT/.test(text.slice(0, 400))) recon.ttml = text;
		};
		const nativeFetch = window.fetch;
		window.fetch = function (input, init) {
			noteUrl(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url,
			);
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url;
			const result = nativeFetch.call(this, input, init);
			if (maybeSubtitles(url))
				void result.then((res) =>
					res
						.clone()
						.text()
						.then((text) => keepText(url, text))
						.catch(() => {}),
				);
			return result;
		};
		const nativeOpen = XMLHttpRequest.prototype.open;
		XMLHttpRequest.prototype.open = function (
			this: XMLHttpRequest,
			method: string,
			url: string | URL,
			...rest: [boolean?, string?, string?]
		) {
			noteUrl(String(url));
			if (maybeSubtitles(String(url)))
				this.addEventListener("loadend", () => {
					try {
						const body = this.response as unknown;
						if (typeof body === "string") keepText(String(url), body);
						else if (body instanceof ArrayBuffer)
							keepText(String(url), new TextDecoder().decode(body));
					} catch {}
				});
			return nativeOpen.call(this, method, url, ...(rest as [boolean]));
		} as typeof XMLHttpRequest.prototype.open;

		const nativeParse = JSON.parse;
		JSON.parse = function (text, reviver) {
			const value = nativeParse.call(this, text, reviver);
			note("JSON.parse", value, String(text).length);
			return value;
		};
		const nativeJson = Response.prototype.json;
		Response.prototype.json = async function (this: Response) {
			const value = await nativeJson.call(this);
			note("Response.json", value, 0);
			return value;
		};

		document.addEventListener("fullscreenchange", () => {
			const el = document.fullscreenElement;
			console.info(
				"[Words EX] fullscreenElement:",
				el ? `${el.tagName}.${el.className}#${el.id}` : null,
			);
		});
	},
});
