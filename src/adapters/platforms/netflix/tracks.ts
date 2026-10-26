import { trackIdOf } from "../../../core/video";

// Дорожка субтитров из `getTimedTextTrackList()` плеера Netflix (разведка 2a).
export interface TextTrack {
	trackId: string;
	bcp47: string | null;
	displayName?: string;
	trackType?: string;
	rawTrackType: string;
	isNoneTrack: boolean;
	isForcedNarrative: boolean;
	isImageBased?: boolean;
}

const isEnglish = (t: TextTrack) =>
	/^en(-|$)/i.test(t.bcp47 ?? "") &&
	!t.isNoneTrack &&
	!t.isForcedNarrative &&
	!t.isImageBased;

/** Английская без CC, иначе английская CC (F1), иначе `null`. */
export function pickTrack(tracks: readonly TextTrack[]): TextTrack | null {
	const english = tracks.filter(isEnglish);
	return (
		english.find((t) => t.rawTrackType === "SUBTITLES") ??
		english.find((t) => t.rawTrackType === "CLOSEDCAPTIONS") ??
		null
	);
}

/** Свой id дорожки (DECISIONS п. 44): `trackId` плеера у каждой серии свой. */
export const netflixTrackId = (track: TextTrack) =>
	trackIdOf(
		track.bcp47 ?? "und",
		track.rawTrackType === "CLOSEDCAPTIONS" ? "cc" : "human",
	);

/** Подходит ли скачанный файл под выбранную дорожку: язык и CC/не CC. */
export function fileMatches(
	track: TextTrack,
	file: { lang: string | null; textType: string | null },
): boolean {
	if (!/^en(-|$)/i.test(file.lang ?? "")) return false;
	const cc = file.textType === "CC";
	return track.rawTrackType === "CLOSEDCAPTIONS" ? cc : !cc;
}

/** Та же дорожка в списке другой серии: `trackId` у серий свой, поэтому ещё по языку и типу. */
export function findSame(
	tracks: readonly TextTrack[],
	track: TextTrack,
): TextTrack | null {
	return (
		tracks.find((t) => t.trackId === track.trackId) ??
		tracks.find((t) =>
			track.isNoneTrack
				? t.isNoneTrack
				: !t.isNoneTrack &&
					t.bcp47 === track.bcp47 &&
					t.rawTrackType === track.rawTrackType &&
					t.isForcedNarrative === track.isForcedNarrative,
		) ??
		null
	);
}

/**
 * Автопереход (живая проверка 3b): Netflix качает субтитры следующей серии ещё до смены адреса
 * и после неё не повторяет. Файлы, пойманные после отправки дорожки прошлой серии (`sentAt`)
 * и не повторяющие её файлов, — это следующая серия: они переходят к ней.
 */
export interface CarriedFile {
	ttml: string;
	at: number;
	/** `/watch/<id>`, на котором файл пойман; `null` — каталог. */
	watch: string | null;
}

export function carryOver<T extends { ttml: string; at: number }>(
	files: readonly T[],
	sentAt: number | null,
): T[] {
	if (sentAt === null) return [];
	const old = files.filter((f) => f.at <= sentAt);
	return files.filter(
		(f) => f.at > sentAt && !old.some((o) => o.ttml === f.ttml),
	);
}

/**
 * Что из пойманного остаётся при смене адреса. Файлы со страниц вне `/watch` (`watch: null`, трейлеры каталога)
 * выбрасываются. Остаются файлы, пойманные уже на новом адресе, и файлы следующей серии,
 * пойманные на прошлой (`carryOver`).
 */
export function keepOnReset<T extends CarriedFile>(
	files: readonly T[],
	prev: string | null,
	next: string | null,
	sentAt: number | null,
): T[] {
	if (next === null) return [];
	const own = files.filter((f) => f.watch === next);
	const carried =
		prev === null
			? []
			: carryOver(
					files.filter((f) => f.watch === prev),
					sentAt,
				);
	return [...carried, ...own.filter((f) => !carried.includes(f))];
}
