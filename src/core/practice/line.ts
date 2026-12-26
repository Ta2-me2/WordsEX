import { wordRange } from "../asr";
import type { TranslationControl } from "../translate-runner";
import {
	type CueTranslation,
	type TranslationView,
	translationView,
} from "../translation";

// Перевод фразы игры (F16).

/** Что игре нужно от переводчика вкладки. */
export type PracticeTranslation = Pick<
	TranslationControl,
	"status" | "translations" | "answer" | "gesture"
> &
	Partial<Pick<TranslationControl, "settled">>;

/**
 * Перевод реплики. Фразы замерли на «Start», а нарезка LLM могла прийти позже: тогда перевод —
 * у её фраз, которые вместе накрывают слова реплики.
 */
export function lineTranslation(
	cueId: string,
	translations: ReadonlyMap<string, CueTranslation>,
): CueTranslation | null {
	const own = translations.get(cueId);
	if (own?.ru.trim()) return own;
	const range = wordRange(cueId);
	if (!range) return null;
	const [first, last] = range;
	const found = [...translations]
		.flatMap(([id, translation]) => {
			const other = wordRange(id);
			if (!other || !translation.ru.trim()) return [];
			const [from, to] = other;
			return from <= last && first <= to ? [{ from, to, translation }] : [];
		})
		.sort((a, b) => a.from - b.from);
	// Частичный перевод хуже никакого: он выглядел бы целым.
	let covered = first - 1;
	for (const { from, to } of found) {
		if (from > covered + 1) return null;
		covered = Math.max(covered, to);
	}
	if (covered < last) return null;
	// Длинную фразу LLM режем на части с одним и тем же переводом.
	const texts = found
		.map(({ translation }) => translation.ru)
		.filter((ru, i, all) => ru !== all[i - 1]);
	const fallback = found.find(({ translation }) => translation.fallback)
		?.translation.fallback;
	return { ru: texts.join(" "), idioms: [], ...(fallback && { fallback }) };
}

/** Строка перевода; `asked` — по «What It Means»: тогда вместо перевода пояснение. */
export function lineView(
	cueId: string,
	control: Pick<PracticeTranslation, "status" | "translations" | "settled">,
	asked: boolean,
): TranslationView | null {
	const found = lineTranslation(cueId, control.translations.value);
	const status = control.status.value;
	return translationView({
		mode: "always",
		display: "open",
		reveal: asked,
		ru: found?.ru,
		pack: status.kind,
		fallback: found?.fallback,
		vendor: "vendor" in status ? status.vendor : undefined,
		setup: "setup" in status ? status.setup : undefined,
		cloud: status.kind === "ready" ? status.name : undefined,
		settled: control.settled?.value,
	});
}
