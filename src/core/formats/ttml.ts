import { type Cue, normalizeLines } from "../cues";

const TTP = "http://www.w3.org/ns/ttml#parameter";
const NTTM = "http://www.netflix.com/ns/ttml#metadata";

export interface Ttml {
	lang: string | null;
	/** `nttm:textType` Netflix: `CC` у дорожки для глухих. */
	textType: string | null;
	cues: Cue[];
}

// Время TTML: тики (`123t`), секунды (`1.5s`), миллисекунды (`500ms`) или `HH:MM:SS(.fff)`.
export function parseTime(value: string, tickRate: number): number | null {
	const offset = /^([\d.]+)(t|s|ms|m|h)$/.exec(value.trim());
	if (offset) {
		const n = Number(offset[1]);
		const unit = offset[2];
		if (unit === "t") return Math.round((n / tickRate) * 1000);
		if (unit === "ms") return Math.round(n);
		if (unit === "s") return Math.round(n * 1000);
		if (unit === "m") return Math.round(n * 60_000);
		return Math.round(n * 3_600_000);
	}
	const clock = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/.exec(value.trim());
	if (!clock) return null;
	const [, h, m, s] = clock;
	return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
}

const TTS = "http://www.w3.org/ns/ttml#styling";

const rubyOf = (el: Element) =>
	el.getAttributeNS(TTS, "ruby") || el.getAttribute("tts:ruby");

/**
 * Стили фуриганы: японские субтитры Netflix (IMSC 1.1) ставят `tts:ruby="text"` в стиль, а span
 * ссылается на него (`<span style="s4">おやじ</span>`). Чтение над иероглифами — не слова реплики (Я9a).
 */
function rubyTextStyles(doc: Document): Set<string> {
	const ids = new Set<string>();
	for (const el of Array.from(doc.getElementsByTagName("*")))
		if (el.localName === "style" && rubyOf(el) === "text") {
			const id = el.getAttribute("xml:id") ?? el.getAttribute("id");
			if (id) ids.add(id);
		}
	return ids;
}

const isRubyText = (el: Element, rubyStyles: ReadonlySet<string>) =>
	rubyOf(el) === "text" ||
	(el.getAttribute("style") ?? "")
		.split(/\s+/)
		.some((id) => rubyStyles.has(id));

// Текст реплики: `<br/>` — перенос строки (по строкам очистка узнаёт диалог); вложенные span просто
// склеиваются, фуригана выпадает.
function textOf(node: Node, rubyStyles: ReadonlySet<string>): string {
	let out = "";
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === 3) out += child.textContent ?? "";
		else if ((child as Element).localName === "br") out += "\n";
		else if (!isRubyText(child as Element, rubyStyles))
			out += textOf(child, rubyStyles);
	}
	return out;
}

/** TTML Netflix (IMSC 1.1) → фразы. Пустые реплики выпадают, id — порядковый номер. */
export function parseTtml(xml: string): Ttml {
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const tt = doc.documentElement;
	if (tt?.localName !== "tt") return { lang: null, textType: null, cues: [] };
	const tickRate =
		Number(
			tt.getAttributeNS(TTP, "tickRate") || tt.getAttribute("ttp:tickRate"),
		) || 1;
	const meta = Array.from(doc.getElementsByTagName("*")).find(
		(el) => el.localName === "metadata",
	);
	const rubyStyles = rubyTextStyles(doc);
	const cues: Cue[] = [];
	for (const p of Array.from(doc.getElementsByTagName("*"))) {
		if (p.localName !== "p") continue;
		const startMs = parseTime(p.getAttribute("begin") ?? "", tickRate);
		const endMs = parseTime(p.getAttribute("end") ?? "", tickRate);
		if (startMs === null || endMs === null || endMs <= startMs) continue;
		const text = normalizeLines(textOf(p, rubyStyles));
		if (text) cues.push({ id: "", startMs, endMs, text });
	}
	cues.sort((a, b) => a.startMs - b.startMs);
	return {
		lang: tt.getAttribute("xml:lang"),
		textType:
			meta?.getAttributeNS(NTTM, "textType") ||
			meta?.getAttribute("nttm:textType") ||
			null,
		cues: cues.map((cue, i) => ({ ...cue, id: String(i) })),
	};
}

/** Быстрый взгляд на начало файла без DOM: TTML ли это, язык и `nttm:textType`. */
export function sniffTtml(
	text: string,
): { lang: string | null; textType: string | null } | null {
	const head = text.slice(0, 2000);
	if (!/<tt[\s>]/.test(head)) return null;
	return {
		lang: /<tt\b[^>]*\sxml:lang="([^"]*)"/.exec(head)?.[1] ?? null,
		textType: /nttm:textType="([^"]*)"/.exec(head)?.[1] ?? null,
	};
}

/** Конец последней реплики без DOM (MAIN): сколько видео покрывает файл. Не TTML — 0. */
export function ttmlEndMs(text: string): number {
	const tickRate =
		Number(/ttp:tickRate="(\d+)"/.exec(text.slice(0, 2000))?.[1]) || 1;
	let end = 0;
	for (const match of text.matchAll(/\send="([^"]+)"/g))
		end = Math.max(end, parseTime(match[1] ?? "", tickRate) ?? 0);
	return end;
}
