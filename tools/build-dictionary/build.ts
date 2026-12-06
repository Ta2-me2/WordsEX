// Сборка словаря из статей wiktextract (kaikki.org): чистая логика без файлов и сети.
import {
	type DictBundle,
	type DictEntry,
	type DictSense,
	dictKey,
} from "../../src/core/dictionary.ts";

/** Поля статьи wiktextract, которые нужны словарю. */
export interface WiktEntry {
	word?: string;
	lang_code?: string;
	pos?: string;
	sounds?: { ipa?: string; tags?: string[] }[];
	forms?: { form?: string; tags?: string[] }[];
	translations?: WiktTranslation[];
	senses?: {
		form_of?: { word?: string }[];
		tags?: string[];
		translations?: WiktTranslation[];
	}[];
}

interface WiktTranslation {
	lang_code?: string;
	code?: string;
	sense?: string;
	word?: string;
}

// Размер словаря (цель ≤ 10 МБ сжатым): значений на лемму и русских слов на значение.
export const MAX_SENSES = 8;
export const MAX_RU = 4;
const MAX_WORDS = 4;

// Форма — словоизменение (runs, ran, running, bigger), а не вариант написания или диалект.
const INFLECTION = new Set([
	"plural",
	"past",
	"participle",
	"present",
	"third-person",
	"comparative",
	"superlative",
]);
export const NOT_FORM = new Set([
	"alternative",
	"obsolete",
	"archaic",
	"dialectal",
	"nonstandard",
	"misspelling",
	"pronunciation-spelling",
	"rare",
	"dated",
	"table-tags",
	"inflection-template",
	"canonical",
	"romanization",
]);
const isInflection = (tags: string[] = []) =>
	tags.some((tag) => INFLECTION.has(tag)) &&
	!tags.some((tag) => NOT_FORM.has(tag));

// Американское произношение первым: сериалы и YouTube — в основном оно.
const US = new Set(["US", "General-American"]);

/** Ударения Викисловаря (`слова́рь`) убираем: в переводах фраз и в Words их нет. */
export const plainRu = (word: string) =>
	word.replace(/[̀́]/g, "").normalize("NFC").trim();

// Слово или выражение до 4 слов; приставки и суффиксы (`-ing`, `un-`) — не слова субтитров.
const usable = (word: string) =>
	word.length <= 40 &&
	!word.startsWith("-") &&
	!word.endsWith("-") &&
	word.split(" ").length <= MAX_WORDS;

function ipaOf(entry: WiktEntry): string | undefined {
	const sounds = (entry.sounds ?? []).filter((s) => s.ipa);
	return (
		sounds.find((s) => s.tags?.some((tag) => US.has(tag)))?.ipa ??
		sounds[0]?.ipa
	);
}

// Значения, которые в субтитрах не встречаются: буквы, порядковые символы, ноты, пометки кроссвордов
// (этап 13b: у `a` первым шло «Т», у `i` — «ай»).
const NOT_A_MEANING =
	/\bletter\b|ordering symbol|crossword|phoneme|playing card|\bmajor scale\b|musical note/i;

/**
 * Русский перевод, а не мусор таблицы переводов: без латиницы («We sat on the bench» у would),
 * без точки или «!» в конце (кусок примера «что скоро вернётся.»), не суффикс (`-ать` у to).
 */
export const russianWord = (ru: string) =>
	!/[A-Za-z]/.test(ru) &&
	!/[.!?…]$/.test(ru) &&
	!ru.startsWith("-") &&
	!ru.endsWith("-");

function sensesOf(entry: WiktEntry, pos: string): DictSense[] {
	const all = [
		...(entry.translations ?? []),
		...(entry.senses ?? []).flatMap((s) => s.translations ?? []),
	];
	const byGloss = new Map<string, string[]>();
	// Значение с мусором — пример, разрезанный по запятым («Выключите», «пожалуйста», «телевизор.»
	// у would): выбрасываем его целиком, а не только хвост с точкой.
	const spoiled = new Set<string>();
	for (const t of all) {
		if ((t.lang_code ?? t.code) !== "ru" || !t.word) continue;
		const ru = plainRu(t.word);
		const gloss = t.sense?.trim() ?? "";
		if (!ru || NOT_A_MEANING.test(gloss)) continue;
		if (!russianWord(ru)) {
			spoiled.add(gloss);
			continue;
		}
		const list = byGloss.get(gloss) ?? [];
		if (!list.includes(ru)) list.push(ru);
		byGloss.set(gloss, list);
	}
	for (const gloss of spoiled) byGloss.delete(gloss);
	return [...byGloss].map(([gloss, ru]) => ({
		pos,
		gloss,
		ru: ru.slice(0, MAX_RU),
	}));
}

/** Первые значения каждой части речи по очереди: глагол `run` не вытесняет существительное. */
export function firstSenses<T extends { pos: string }>(
	senses: T[],
	max = MAX_SENSES,
): T[] {
	const byPos = Map.groupBy(senses, (sense) => sense.pos);
	const out: T[] = [];
	for (let i = 0; out.length < max && out.length < senses.length; i++)
		for (const list of byPos.values()) {
			const sense = list[i];
			if (sense && out.length < max) out.push(sense);
		}
	return out;
}

/**
 * Собирает словарь по статьям в любом порядке: форма может прийти раньше своей леммы,
 * поэтому формы копятся все, а отсекаются в `finish` — остаются только на леммы с переводом.
 */
export function createCollector() {
	const lemmas = new Map<string, Omit<DictEntry, "lemma">>();
	const forms = new Map<string, Set<string>>();
	const addForm = (form: string, lemma: string) => {
		const key = dictKey(form);
		// `more free` — описательная степень, а не форма слова `free`.
		if (!key || key === lemma || !usable(key)) return;
		if (key.includes(" ") && !lemma.includes(" ")) return;
		const set = forms.get(key) ?? new Set();
		set.add(lemma);
		forms.set(key, set);
	};

	return {
		add(entry: WiktEntry) {
			if (entry.lang_code !== "en" || !entry.word) return;
			const lemma = dictKey(entry.word);
			if (!usable(lemma)) return;
			for (const sense of entry.senses ?? [])
				if (isInflection(sense.tags))
					for (const target of sense.form_of ?? [])
						if (target.word) addForm(entry.word, dictKey(target.word));

			const pos = entry.pos ?? "";
			const senses = sensesOf(entry, pos);
			if (!senses.length) return;
			for (const f of entry.forms ?? [])
				if (f.form && isInflection(f.tags)) addForm(f.form, lemma);
			const old = lemmas.get(lemma);
			lemmas.set(lemma, {
				ipa: old?.ipa ?? ipaOf(entry),
				pos: [...new Set([...(old?.pos ?? []), pos])],
				senses: [...(old?.senses ?? []), ...senses],
			});
		},

		finish(): DictBundle {
			const sorted = [...lemmas].sort(([a], [b]) => (a < b ? -1 : 1));
			return {
				lemmas: Object.fromEntries(
					sorted.map(([lemma, { ipa, pos, senses }]) => [
						lemma,
						{ ...(ipa ? { ipa } : {}), pos, senses: firstSenses(senses) },
					]),
				),
				forms: Object.fromEntries(
					[...forms]
						.map(([form, set]): [string, string[]] => [
							form,
							[...set].filter((lemma) => lemmas.has(lemma)),
						])
						.filter(([, list]) => list.length)
						.sort(([a], [b]) => (a < b ? -1 : 1)),
				),
			};
		},
	};
}
