import type { Json3Event } from "./json3";

export const TRANSCRIPT_URL = "/youtubei/v1/get_transcript?prettyPrint=false";
export const FALLBACK_CLIENT_VERSION = "2.20261101.00.00";

/** Первое значение ключа `key` в глубину (массивы по порядку), не глубже `maxDepth`. */
export function findKey(data: unknown, key: string, maxDepth = 12): unknown {
	if (maxDepth < 0 || data === null || typeof data !== "object")
		return undefined;
	if (!Array.isArray(data) && key in data)
		return (data as Record<string, unknown>)[key];
	const children = Array.isArray(data) ? data : Object.values(data);
	for (const child of children) {
		const found = findKey(child, key, maxDepth - 1);
		if (found !== undefined) return found;
	}
	return undefined;
}

const asRecord = (value: unknown) =>
	value && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;

/**
 * `params` для get_transcript из ytInitialData или detail `yt-navigate-finish`.
 * Данные чужого видео (`currentVideoEndpoint` с другим `videoId`) — `null`.
 */
export function transcriptParams(
	data: unknown,
	videoId: string,
): string | null {
	const current = asRecord(
		asRecord(findKey(data, "currentVideoEndpoint"))?.watchEndpoint,
	)?.videoId;
	if (typeof current === "string" && current !== videoId) return null;
	const params = asRecord(findKey(data, "getTranscriptEndpoint"))?.params;
	return typeof params === "string" ? params : null;
}

/** Запрос get_transcript (fetch init). */
export function transcriptRequest(
	params: string,
	clientVersion: string,
): RequestInit {
	return {
		method: "POST",
		credentials: "include",
		headers: {
			"content-type": "application/json",
			"x-youtube-client-name": "1",
			"x-youtube-client-version": clientVersion,
		},
		body: JSON.stringify({
			context: { client: { clientName: "WEB", clientVersion, hl: "en" } },
			params,
		}),
	};
}

function collectSegments(
	data: unknown,
	out: Record<string, unknown>[],
	depth = 0,
) {
	if (depth > 20 || data === null || typeof data !== "object") return;
	if (Array.isArray(data)) {
		for (const item of data) collectSegments(item, out, depth + 1);
		return;
	}
	const record = data as Record<string, unknown>;
	for (const [key, value] of Object.entries(record)) {
		const seg = asRecord(value);
		if (key === "transcriptSegmentRenderer" && seg) out.push(seg);
		else collectSegments(value, out, depth + 1);
	}
}

function segmentText(seg: Record<string, unknown>): string {
	const snippet = asRecord(seg.snippet);
	if (typeof snippet?.simpleText === "string") return snippet.simpleText;
	const runs = snippet?.runs;
	return Array.isArray(runs)
		? runs.map((run) => String(asRecord(run)?.text ?? "")).join("")
		: "";
}

/**
 * Ответ get_transcript → json3 того же вида, что у timedtext; сегментов нет — `null`.
 * У автосубтитров меток слов нет: время слов равномерно по сегменту.
 */
export function transcriptToJson3(
	json: unknown,
	asr: boolean,
): { events: Json3Event[] } | null {
	const segments: Record<string, unknown>[] = [];
	collectSegments(json, segments);
	const events: Json3Event[] = [];
	for (const seg of segments) {
		const startMs = Number(seg.startMs);
		const endMs = Number(seg.endMs);
		const text = segmentText(seg).trim();
		if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
		if (endMs <= startMs || !text) continue;
		const dDurationMs = endMs - startMs;
		if (!asr) {
			events.push({ tStartMs: startMs, dDurationMs, segs: [{ utf8: text }] });
			continue;
		}
		const words = text.split(/\s+/).filter(Boolean);
		events.push({
			tStartMs: startMs,
			dDurationMs,
			segs: words.map((word, i) => ({
				utf8: i ? ` ${word}` : word,
				tOffsetMs: Math.round((i * dDurationMs) / words.length),
			})),
		});
	}
	return events.length ? { events } : null;
}
