import { LANG_CODES, type LangCode } from "./languages";

// Выбор дорожки по языку (блок Я, F17, этап Я2a): язык из панели → язык звука среди изучаемых →
// дорожка от людей → автосубтитры. Площадку не знает: YouTube, а с Я2b Netflix и сайты дают
// свои дорожки и язык звука.

export interface LangTrack<T> {
	lang: LangCode;
	/** От людей, CC (Netflix: с пометками звуков), автосубтитры — в этом порядке. */
	kind: "human" | "cc" | "asr";
	ref: T;
}

/** Почему выбран этот язык или почему дорожки нет. */
export type PickReason =
	/** Язык выбран в панели для этого видео. */
	| "chosen"
	/** Язык звука среди изучаемых. */
	| "speech"
	/** Язык звука неизвестен: первый изучаемый, у которого есть дорожка. */
	| "guess"
	/** Звучит язык не из изучаемых — как видео без субтитров (DECISIONS п. 262). */
	| "not-mine"
	/** Ни одной дорожки на изучаемых языках (или вовсе). */
	| "no-tracks";

export interface TrackPick<T> {
	track: T | null;
	/** Язык выбранной дорожки; нет её — `null`. */
	lang: LangCode | null;
	reason: PickReason;
	/** Языки дорожек видео для панели: изучаемые сверху, дальше — порядок каталога. */
	options: LangCode[];
}

/** Что знает пользователь: изучаемые языки и выбор в панели для этого видео (F17). */
export interface LangPrefs {
	learning: readonly LangCode[];
	/** «Авто» — `null`. */
	chosen: LangCode | null;
}

export const ENGLISH_PREFS: LangPrefs = { learning: ["en"], chosen: null };

export interface PickInput<T> {
	tracks: readonly LangTrack<T>[];
	/** Язык звука; не узнать — `null`. */
	speech: LangCode | null;
	learning: readonly LangCode[];
	/** Выбор в панели для этого видео; «Авто» — `null`. */
	chosen: LangCode | null;
}

/** Дорожка языка: от людей, иначе CC, иначе автосубтитры. */
function trackOf<T>(tracks: readonly LangTrack<T>[], lang: LangCode) {
	const same = tracks.filter((track) => track.lang === lang);
	return (
		same.find((track) => track.kind === "human") ??
		same.find((track) => track.kind === "cc") ??
		same.find((track) => track.kind === "asr") ??
		null
	);
}

export function pickTrack<T>(input: PickInput<T>): TrackPick<T> {
	const { tracks, speech, learning, chosen } = input;
	const has = new Set(tracks.map((track) => track.lang));
	const mine = new Set(learning);
	const options = [
		...LANG_CODES.filter((code) => has.has(code) && mine.has(code)),
		...LANG_CODES.filter((code) => has.has(code) && !mine.has(code)),
	];
	const found = (lang: LangCode, reason: PickReason): TrackPick<T> | null => {
		const track = trackOf(tracks, lang);
		return track ? { track: track.ref, lang, reason, options } : null;
	};
	const none = (reason: PickReason): TrackPick<T> => ({
		track: null,
		lang: null,
		reason,
		options,
	});
	if (chosen) {
		const pick = found(chosen, "chosen");
		if (pick) return pick;
	}
	if (speech) {
		if (!mine.has(speech)) return none("not-mine");
		return found(speech, "speech") ?? none("no-tracks");
	}
	for (const lang of LANG_CODES) {
		if (!mine.has(lang)) continue;
		const pick = found(lang, "guess");
		if (pick) return pick;
	}
	return none("no-tracks");
}
