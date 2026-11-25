import type { Cue } from "../cues";
import { finalizeCues, normalizeText, parseClock, type RawCue } from "./text";

const DEFAULT_FIELDS = [
	"layer",
	"start",
	"end",
	"style",
	"name",
	"marginl",
	"marginr",
	"marginv",
	"effect",
	"text",
];

/**
 * ASS/SSA → фразы: строки `Dialogue:`, `\N` — перенос, теги `{\…}` убираются, рисунки (`\p1`) пропускаются.
 * Имя из поля `Name` — говорящий каждой строки реплики. Порядок полей — по `Format:` раздела `[Events]`.
 */
export function parseAss(input: string): Cue[] {
	let fields = DEFAULT_FIELDS;
	let section: string | null = null;
	const raw: RawCue[] = [];
	for (const row of normalizeText(input).split("\n")) {
		const line = row.trim();
		const header = /^\[(.+)\]$/.exec(line);
		if (header) {
			section = (header[1] ?? "").toLowerCase();
			continue;
		}
		if (/^Format:/i.test(line)) {
			if (section === null || section === "events")
				fields = line
					.slice("Format:".length)
					.split(",")
					.map((field) => field.trim().toLowerCase());
			continue;
		}
		if (!/^Dialogue:/i.test(line)) continue;
		const parts = line.slice("Dialogue:".length).split(",");
		if (parts.length < fields.length) continue;
		const head = parts.slice(0, fields.length - 1);
		const body = parts.slice(fields.length - 1).join(",");
		const at = (name: string) => head[fields.indexOf(name)]?.trim() ?? "";
		const startMs = parseClock(at("start"));
		const endMs = parseClock(at("end"));
		if (startMs === null || endMs === null || /\\p[1-9]/.test(body)) continue;
		const speaker = at("name") || null;
		raw.push({
			startMs,
			endMs,
			lines: body
				.replace(/\{[^}]*\}/g, "")
				.replace(/\\[Nn]/g, "\n")
				.replace(/\\h/g, " ")
				.split("\n")
				.map((text) => ({ text, speaker })),
		});
	}
	return finalizeCues(raw);
}
