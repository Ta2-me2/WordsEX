import { TITLE_BLOCK } from "./meta";

// Разведка метаданных Netflix, только dev-сборка (DECISIONS п. 46, как п. 25): где плеер отдаёт сериал,
// сезон и серию, известно только по догадкам. `copy(__wordsEx.meta())` в консоли — фикстура для 5b.

const KEEP = 5;
const isApi = (url: string) =>
	/netflix\.com\//.test(url) && !/\.nflxvideo\.net\//.test(url);
const looksLikeMeta = (text: string) =>
	/"(seasons|currentEpisode|episodeId|summary)"/.test(text);

// Безопасный снимок: глубина ограничена, циклы и функции — пометками.
function dump(value: unknown, depth: number, seen = new WeakSet()): unknown {
	if (typeof value === "function") return "[function]";
	if (value === null || typeof value !== "object") return value;
	if (seen.has(value)) return "[cycle]";
	if (depth <= 0) return Array.isArray(value) ? "[array]" : "[object]";
	seen.add(value);
	if (Array.isArray(value))
		return value.slice(0, 20).map((v) => dump(v, depth - 1, seen));
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(value).slice(0, 80)) {
		try {
			out[key] = dump((value as Record<string, unknown>)[key], depth - 1, seen);
		} catch {
			out[key] = "[throws]";
		}
	}
	return out;
}

function currentEpisode(metadata: unknown, id: string | null): unknown {
	const video = (
		(metadata as Record<string, unknown> | undefined)?.[id ?? ""] as
			| { _metadataObject?: { video?: Record<string, unknown> } }
			| undefined
	)?._metadataObject?.video;
	const seasons = video?.seasons as { episodes?: unknown[] }[] | undefined;
	for (const season of seasons ?? [])
		for (const episode of season.episodes ?? []) {
			const e = episode as { id?: unknown; episodeId?: unknown };
			if ((e.id ?? e.episodeId) === video?.currentEpisode) return episode;
		}
	return seasons?.[0]?.episodes?.[0] ?? null;
}

export function createMetaRecon(videoId: () => string | null) {
	const responses: { url: string; text: string }[] = [];
	const note = (url: string, text: string) => {
		if (!isApi(url) || !looksLikeMeta(text)) return;
		responses.push({ url, text });
		if (responses.length > KEEP) responses.shift();
		console.info(
			`[Words EX] разведка: ответ с метаданными ${url.slice(0, 120)}`,
		);
	};
	const meta = () => {
		const app = (
			window as unknown as {
				netflix?: {
					appContext?: { state?: { playerApp?: { getState?: () => unknown } } };
				};
			}
		).netflix?.appContext?.state?.playerApp;
		let state: unknown = null;
		try {
			state = app?.getState?.() ?? null;
		} catch {}
		const player = (state as { videoPlayer?: Record<string, unknown> } | null)
			?.videoPlayer;
		const id = videoId();
		return {
			videoId: id,
			stateKeys: state && typeof state === "object" ? Object.keys(state) : null,
			videoPlayerKeys: player ? Object.keys(player) : null,
			videoMetadata: dump(player?.videoMetadata, 6),
			// Серия целиком: в снимке выше списки серий обрезаны глубиной.
			episode: dump(currentEpisode(player?.videoMetadata, id), 3),
			titleBlock: document.querySelector(TITLE_BLOCK)?.outerHTML ?? null,
			responses: responses.map((r) => {
				try {
					return { url: r.url, json: JSON.parse(r.text) as unknown };
				} catch {
					return { url: r.url, text: r.text.slice(0, 20_000) };
				}
			}),
		};
	};
	(window as unknown as { __wordsEx: unknown }).__wordsEx = { meta };
	return { note };
}
