// Спайк Я0b: что английский Викисловарь (kaikki) даёт словарям других языков. Чистая логика, без файлов.
// Статьи не-английских слов в английском Викисловаре: значения — по-английски, формы — отдельными
// статьями (`Häuser` → form_of `Haus`) и таблицей `forms`. Русский — только через таблицы переводов
// английских статей: `house` переводится и как `Haus`, и как `дом` в одном значении.
import { dictKey } from "../../src/core/dictionary.ts";
import {
	MAX_SENSES,
	NOT_FORM,
	type WiktEntry,
} from "../build-dictionary/build.ts";

export interface SpikeEntry extends Omit<WiktEntry, "senses"> {
	senses?: {
		glosses?: string[];
		tags?: string[];
		form_of?: { word?: string }[];
		translations?: Translation[];
	}[];
}

interface Translation {
	lang_code?: string;
	code?: string;
	sense?: string;
	word?: string;
}

/** Прототип словаря языка: тот же вид, что у английского (`DictBundle`), значения — по-английски. */
export interface ProtoBundle {
	lemmas: Record<
		string,
		{
			ipa?: string;
			pos: string[];
			senses: { pos: string; gloss: string; ru: string[] }[];
		}
	>;
	forms: Record<string, string[]>;
}

export interface LangStats {
	/** Статей языка всего. */
	entries: number;
	/** Статей со значением (не только «форма от»). */
	lemmaEntries: number;
	/** Статей «форма от» (`Häuser`). */
	formEntries: number;
	/** Разных лемм (по `dictKey`). */
	lemmas: number;
	/** Доля лемм с IPA. */
	ipa: number;
	/** Значений у лемм, всего. */
	glosses: number;
	/** Разных форм, ведущих к леммам. */
	forms: number;
	/** Доля лемм, у которых есть русские слова через таблицы переводов английских статей. */
	pivotRu: number;
	/** Размер прототипа в gzip — считает вызывающий. */
	gzBytes?: number;
}

const MAX_PIVOT_RU = 4;
const SHARDS = 16;
/** Больше форм — прототип не собираем: такой словарь в расширение не возьмём как есть. */
export const MAX_BUNDLE_FORMS = 3_000_000;
const shardOf = (key: string) => (key.charCodeAt(0) + key.length) % SHARDS;
const MAX_WORDS = 4;

const formTags = (tags: string[] = []) =>
	!tags.some((tag) => NOT_FORM.has(tag));
const isFormOf = (sense: NonNullable<SpikeEntry["senses"]>[number]) =>
	!!sense.form_of?.length || !!sense.tags?.includes("form-of");
const usable = (word: string) =>
	word.length <= 40 &&
	!word.startsWith("-") &&
	!word.endsWith("-") &&
	word.split(" ").length <= MAX_WORDS;
/** Ударения Викисловаря (`до́м`) убираем, как `plainRu`. */
const plain = (word: string) => word.replace(/[̀́]/g, "").normalize("NFC").trim();

interface LangState {
	entries: number;
	lemmaEntries: number;
	formEntries: number;
	glosses: number;
	lemmas: Map<
		string,
		{ ipa?: string; pos: Set<string>; senses: { pos: string; gloss: string }[] }
	>;
	/** Формы по частям: у финского и подобных форм больше, чем влезает в одну `Map` (2^24). Лемма —
	 * строкой, несколько — списком: так меньше памяти. */
	forms: Map<string, string | string[]>[];
}

/** Один проход по дампу: статистика и прототипы словарей языков `langs`. */
export function createKaikkiStats(langs: readonly string[]) {
	const wanted = new Set(langs);
	const state = new Map<string, LangState>(
		langs.map((lang) => [
			lang,
			{
				entries: 0,
				lemmaEntries: 0,
				formEntries: 0,
				glosses: 0,
				lemmas: new Map(),
				forms: Array.from({ length: SHARDS }, () => new Map()),
			},
		]),
	);
	// Слово языка → русские слова из того же значения таблицы переводов английской статьи.
	const pivot = new Map<string, Map<string, Set<string>>>(
		langs.map((lang) => [lang, new Map()]),
	);

	const addForm = (s: LangState, form: string, lemma: string) => {
		const key = dictKey(form);
		if (!key || key === lemma || !usable(key)) return;
		if (key.includes(" ") && !lemma.includes(" ")) return;
		const shard = s.forms[shardOf(key)];
		const old = shard?.get(key);
		if (old === undefined) shard?.set(key, lemma);
		else if (typeof old === "string") {
			if (old !== lemma) shard?.set(key, [old, lemma]);
		} else if (!old.includes(lemma)) old.push(lemma);
	};

	const addPivot = (entry: SpikeEntry) => {
		const all = [
			...(entry.translations ?? []),
			...(entry.senses ?? []).flatMap((sense) => sense.translations ?? []),
		];
		const groups = Map.groupBy(all, (t) => t.sense?.trim() ?? "");
		for (const group of groups.values()) {
			const ru = group
				.filter((t) => (t.lang_code ?? t.code) === "ru" && t.word)
				.map((t) => plain(t.word ?? ""))
				.filter((w) => w && !/[A-Za-z]/.test(w));
			if (!ru.length) continue;
			for (const t of group) {
				const lang = t.lang_code ?? t.code ?? "";
				if (lang === "ru" || !t.word || !wanted.has(lang)) continue;
				const words = pivot.get(lang);
				const key = dictKey(plain(t.word));
				const set = words?.get(key) ?? new Set<string>();
				for (const w of ru) if (set.size < MAX_PIVOT_RU) set.add(w);
				words?.set(key, set);
			}
		}
	};

	return {
		add(entry: SpikeEntry) {
			if (entry.lang_code === "en") addPivot(entry);
			const s = entry.lang_code ? state.get(entry.lang_code) : undefined;
			if (!s || !entry.word) return;
			s.entries++;
			const lemma = dictKey(entry.word);
			const senses = entry.senses ?? [];
			const formOf = senses.filter(isFormOf);
			for (const sense of formOf)
				for (const target of sense.form_of ?? [])
					if (target.word) addForm(s, entry.word, dictKey(target.word));
			const meanings = senses.filter(
				(sense) => !isFormOf(sense) && sense.glosses?.length,
			);
			if (!meanings.length) {
				if (formOf.length) s.formEntries++;
				return;
			}
			if (!usable(lemma)) return;
			s.lemmaEntries++;
			const pos = entry.pos ?? "";
			const old = s.lemmas.get(lemma) ?? { pos: new Set<string>(), senses: [] };
			old.ipa ??= entry.sounds?.find((sound) => sound.ipa)?.ipa;
			old.pos.add(pos);
			for (const sense of meanings) {
				s.glosses++;
				if (old.senses.length < MAX_SENSES)
					old.senses.push({ pos, gloss: sense.glosses?.join("; ") ?? "" });
			}
			s.lemmas.set(lemma, old);
			for (const f of entry.forms ?? [])
				if (f.form && formTags(f.tags)) addForm(s, f.form, lemma);
		},

		finish(): {
			stats: Record<string, LangStats>;
			bundles: Record<string, ProtoBundle>;
		} {
			const stats: Record<string, LangStats> = {};
			const bundles: Record<string, ProtoBundle> = {};
			for (const [lang, s] of state) {
				const ru = pivot.get(lang) ?? new Map();
				let formCount = 0;
				for (const shard of s.forms)
					for (const value of shard.values())
						if (
							(typeof value === "string" ? [value] : value).some((l) =>
								s.lemmas.has(l),
							)
						)
							formCount++;
				const small = formCount <= MAX_BUNDLE_FORMS;
				const forms: [string, string[]][] = [];
				if (small)
					for (const shard of s.forms)
						for (const [form, value] of shard) {
							const list = (typeof value === "string" ? [value] : value).filter(
								(l) => s.lemmas.has(l),
							);
							if (list.length) forms.push([form, list]);
						}
				forms.sort(([a], [b]) => (a < b ? -1 : 1));
				let withIpa = 0;
				let withRu = 0;
				const lemmas: ProtoBundle["lemmas"] = {};
				for (const [lemma, e] of [...s.lemmas].sort(([a], [b]) =>
					a < b ? -1 : 1,
				)) {
					if (e.ipa) withIpa++;
					const words = [...(ru.get(lemma) ?? [])];
					if (words.length) withRu++;
					lemmas[lemma] = {
						...(e.ipa ? { ipa: e.ipa } : {}),
						pos: [...e.pos],
						// Через английский русские слова не привязаны к значению: кладём их к первому.
						senses: e.senses.map((sense, i) => ({
							...sense,
							ru: i === 0 ? words : [],
						})),
					};
				}
				const total = s.lemmas.size;
				stats[lang] = {
					entries: s.entries,
					lemmaEntries: s.lemmaEntries,
					formEntries: s.formEntries,
					lemmas: total,
					ipa: total ? withIpa / total : 0,
					glosses: s.glosses,
					forms: formCount,
					pivotRu: total ? withRu / total : 0,
				};
				// Прототип с миллионами форм в расширение не годится: только счёт, без файла.
				if (small) bundles[lang] = { lemmas, forms: Object.fromEntries(forms) };
				s.forms = [];
			}
			return { stats, bundles };
		},
	};
}

/** Есть ли слово в прототипе: само, как форма или в нижнем регистре (`Haus`). */
export function bundleHas(bundle: ProtoBundle, word: string): boolean {
	const key = dictKey(word);
	return Object.hasOwn(bundle.lemmas, key) || Object.hasOwn(bundle.forms, key);
}

/** Языки, где артикль и местоимение сливаются со словом через апостроф: `l'homme`, `dell'anno`. */
const ELISION = new Set(["fr", "it"]);
const ELIDED = /^\p{L}{1,6}'(\p{L}.*)$/u;

/** Леммы слова в прототипе: само слово, его форма, а во французском и итальянском — без элизии. */
export function protoLemmas(
	bundle: ProtoBundle,
	word: string,
	lang: string,
): string[] {
	const keys = [dictKey(word)];
	const rest = ELISION.has(lang) ? keys[0]?.match(ELIDED)?.[1] : undefined;
	if (rest) keys.push(rest);
	for (const key of keys) {
		const found = [
			...(Object.hasOwn(bundle.lemmas, key) ? [key] : []),
			...(Object.hasOwn(bundle.forms, key) ? (bundle.forms[key] ?? []) : []),
		];
		if (found.length) return [...new Set(found)];
	}
	return [];
}

/**
 * Поиск, как в попапе, плюс отрезанная элизия (прототип для Я5): `tokenize` держит `l'homme` одним
 * словом, а в словаре — `homme`. Само слово с апострофом (`aujourd'hui`) ищется первым.
 */
export const protoHas = (bundle: ProtoBundle, word: string, lang: string) =>
	protoLemmas(bundle, word, lang).length > 0;

/** Есть ли у слова русское значение в прототипе английского издания (через таблицы переводов). */
export const protoHasRu = (bundle: ProtoBundle, word: string, lang: string) =>
	protoLemmas(bundle, word, lang).some(
		(lemma) => (bundle.lemmas[lemma]?.senses[0]?.ru.length ?? 0) > 0,
	);
