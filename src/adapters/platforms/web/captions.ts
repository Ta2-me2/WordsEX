import type { Cue } from "../../../core/cues";

// Чистые функции поиска субтитров плеера (этап Л4, DECISIONS п. 219): элемент, где плеер рисует
// текущую реплику, узнаётся по тексту пойманных дорожек. Без DOM и `#imports`.

/** Текст для сравнения: без тегов, пунктуации и тире диалога, нижний регистр, пробелы сжаты. */
export function normalizeCaption(text: string): string {
	return text
		.replace(/<[^>]*>/g, " ")
		.replace(/\n/g, " ")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** Нормализованные тексты реплик всех дорожек, звучащих в `ms` (с запасом `slackMs`). */
export function activeCueTexts(
	tracks: readonly (readonly Cue[])[],
	ms: number,
	slackMs = 250,
): string[] {
	const out: string[] = [];
	for (const cues of tracks)
		for (const cue of cues) {
			if (cue.startMs - slackMs > ms || ms > cue.endMs + slackMs) continue;
			const text = normalizeCaption(cue.text);
			if (text) out.push(text);
		}
	return out;
}

/** Текст элемента (уже нормализован) — часть звучащей реплики или содержит её. */
export function isCaptionText(
	text: string,
	active: readonly string[],
): boolean {
	return (
		text.length >= 3 && active.some((a) => a.includes(text) || text.includes(a))
	);
}

/** Классы состояния: меняются на лету, в селектор их не берём. */
export const STATE_CLASS =
	/^(is-|has-)?(active|shown?|showing|visible|hidden|hide|on|off|open|closed)$/i;

/** Классы для селектора: без классов состояния и хешей (4+ цифры подряд), не больше трёх. */
export function stableClasses(classes: readonly string[]): string[] {
	return classes
		.filter((c) => c && !STATE_CLASS.test(c) && !/\d{4,}/.test(c))
		.slice(0, 3);
}

/** После стольких секунд без найденной реплики плеера — подсказка «выключите субтитры». */
export const HINT_AFTER_MISSES = 10;

/** Пора ли подсказать выключить субтитры в плеере: спрятать их ничем не вышло. */
export function hintDue(s: {
	ruleCss: boolean;
	tracksHidden: number;
	found: number;
	misses: number;
	hinted: boolean;
}): boolean {
	return (
		!s.hinted &&
		!s.ruleCss &&
		s.tracksHidden === 0 &&
		s.found === 0 &&
		s.misses >= HINT_AFTER_MISSES
	);
}
