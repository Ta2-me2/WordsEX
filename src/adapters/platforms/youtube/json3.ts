import type { Cue } from "../../../core/cues";

interface Json3Event {
	tStartMs?: number;
	dDurationMs?: number;
	aAppend?: number;
	segs?: { utf8?: string }[];
}

// Ответ timedtext в формате json3 → фразы. Только дорожки от людей: пословные ASR-события сюда не идут (этап 11).
export function parseJson3(json: unknown): Cue[] {
	const events = (json as { events?: Json3Event[] } | null)?.events;
	if (!Array.isArray(events)) return [];
	const cues: Cue[] = [];
	for (const event of events) {
		if (event.aAppend || !event.segs) continue;
		const startMs = event.tStartMs ?? 0;
		const endMs = startMs + (event.dDurationMs ?? 0);
		if (endMs <= startMs) continue;
		const text = event.segs
			.map((seg) => seg.utf8 ?? "")
			.join("")
			.replace(/\s*\n\s*/g, " ")
			.trim();
		if (text) cues.push({ id: "", startMs, endMs, text });
	}
	cues.sort((a, b) => a.startMs - b.startMs);
	return cues.map((cue, i) => ({ ...cue, id: String(i) }));
}
