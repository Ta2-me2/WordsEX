// Словари других языков (Я6, DECISIONS п. 283): фон грузит словарь языка видео в IndexedDB при
// первом видео на нём и пишет состояние в `storage.local` — попап и панель «Серия» видят прогресс.
import { DICT_LANGS } from "./dictionary";
import { t, uiLang } from "./i18n";
import { type LangCode, langName } from "./languages";

/** Состояние словаря языка. `none` — язык не изучается или своего словаря у него нет. */
export type DictState =
	| { state: "loading"; done: number }
	| { state: "ready" }
	| { state: "error" }
	| { state: "none" };

/** Состояния по языкам в `storage.local`: пишет только фон. */
export type DictStates = Partial<Record<LangCode, DictState>>;

export const DICTS_KEY = "words-ex:dicts";

/** У языка свой словарь (Я5, ja, zh, th — Я9b): английский — отдельный. */
export const hasLangDict = (lang: LangCode) => DICT_LANGS.includes(lang);

/** Состояния из хранилища: чужое и битое отбрасываем. */
export function dictStatesOf(v: unknown): DictStates {
	if (!v || typeof v !== "object") return {};
	const out: DictStates = {};
	for (const [lang, value] of Object.entries(v)) {
		const s = value as Partial<DictState> | null;
		if (!hasLangDict(lang as LangCode) || !s || typeof s !== "object") continue;
		if (s.state === "loading" && typeof s.done === "number")
			out[lang as LangCode] = {
				state: "loading",
				done: Math.min(1, Math.max(0, s.done)),
			};
		else if (s.state === "ready" || s.state === "error" || s.state === "none")
			out[lang as LangCode] = { state: s.state };
	}
	return out;
}

/** Строка прогресса: «German dictionary: 40 %». Не грузится — `null`. */
export function dictProgressText(
	lang: LangCode,
	state: DictState | undefined,
): string | null {
	if (state?.state !== "loading") return null;
	const name = langName(lang, uiLang.value);
	const pct = `${Math.floor(state.done * 100)} %`;
	return t(
		`${name} dictionary: ${pct}`,
		`Словарь (${name.toLowerCase()}): ${pct}`,
	);
}
