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
