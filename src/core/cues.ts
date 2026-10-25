// Субтитр — шаг навигации (F1). Для субтитров от людей id — порядковый номер в дорожке.
export interface Cue {
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	speaker?: string;
}

/** Фраза по индексу, который гарантированно есть в списке. */
export function cueAt(cues: readonly Cue[], index: number): Cue {
	const cue = cues[index];
	if (!cue) throw new RangeError(`нет фразы с индексом ${index}`);
	return cue;
}

/** Индекс фразы, которая идёт в момент `ms` (`startMs ≤ ms < endMs`), или -1. Фразы отсортированы по началу. */
export function findCueAt(cues: readonly Cue[], ms: number): number {
	const i = lastStartedAtOrBefore(cues, ms);
	return i >= 0 && ms < cueAt(cues, i).endMs ? i : -1;
}

/** Индекс последней фразы, закончившейся к моменту `ms` (`endMs ≤ ms`), или -1. */
export function lastEndedBefore(cues: readonly Cue[], ms: number): number {
	for (let i = lastStartedAtOrBefore(cues, ms); i >= 0; i--) {
		if (cueAt(cues, i).endMs <= ms) return i;
	}
	return -1;
}

// Бинарный поиск: последняя фраза с `startMs ≤ ms`.
function lastStartedAtOrBefore(cues: readonly Cue[], ms: number): number {
	let lo = 0;
	let hi = cues.length - 1;
	let found = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (cueAt(cues, mid).startMs <= ms) {
			found = mid;
			lo = mid + 1;
		} else {
			hi = mid - 1;
		}
	}
	return found;
}
