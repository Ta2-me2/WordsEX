// Строчный Markdown объяснения (F13): модель выделяет английские слова `**жирным**`. Только
// жирный, курсив и код — без HTML из ответа: текст модели в DOM попадает лишь текстом.

/** Кусок строки: обычный текст или выделение. */
export type Inline =
	| { kind: "text"; text: string }
	| { kind: "bold" | "italic" | "code"; text: string };

// `**жирный**`, `*курсив*` или `_курсив_`, `` `код` ``; внутри — хотя бы один символ и не пробел по краям.
const MARK =
	/\*\*(?=\S)(.+?)(?<=\S)\*\*|\*(?=\S)([^*]+?)(?<=\S)\*|(?<![\p{L}\p{N}])_(?=\S)([^_]+?)(?<=\S)_(?![\p{L}\p{N}])|`([^`]+)`/gu;

/**
 * Разбор строки. Незакрытая разметка (поток ещё идёт) остаётся текстом: закроется следующим
 * куском — строка разберётся заново.
 */
export function parseInline(text: string): Inline[] {
	const out: Inline[] = [];
	let at = 0;
	for (const m of text.matchAll(MARK)) {
		if (m.index > at) out.push({ kind: "text", text: text.slice(at, m.index) });
		const [, bold, star, under, code] = m;
		if (bold !== undefined) out.push({ kind: "bold", text: bold });
		else if (code !== undefined) out.push({ kind: "code", text: code });
		else out.push({ kind: "italic", text: star ?? under ?? "" });
		at = m.index + m[0].length;
	}
	if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
	return out;
}
