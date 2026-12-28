import { computed, effect, type ReadonlySignal, signal } from "@preact/signals";
import { type AsrWord, llmPhrases, phrasesOf } from "./asr";
import { cleanCues } from "./clean";
import type { Cue } from "./cues";
import { createHeard, type DiaryStore, diaryCue } from "./diary";
import type { Subtitles } from "./episode-status";
import {
	CLOCK_START,
	type Clock,
	clockFrame,
	clockSeek,
	guessTimes,
	tokenTimes,
} from "./highlight";
import {
	HOVER_IDLE,
	type HoverStep,
	hoverEnter,
	hoverExternal,
	hoverLeave,
} from "./hover-pause";
import { type Key, listenKeys } from "./keys";
import {
	type Effect,
	isGlance,
	type NavState,
	OFF,
	onCues,
	onExternal,
	onFrame,
	onKey,
	onMode,
	onPower,
	onRelease,
	onReplay,
	onReset,
	type Turn,
} from "./navigation";
import type { PlayerControl, SubtitleSource } from "./ports";
import type { PowerState } from "./power-state";
import type { TranslationControl } from "./translate-runner";

export interface OverlayControl {
	/**
	 * `times` — время начала каждого токена у автосубтитров (этап 11c); нет — без подсветки.
	 * `raw` — текст реплики до очистки: с SDH-пометками (27k).
	 */
	show(cue: Cue, times?: number[] | null, raw?: string): void;
	/** Время видео для подсветки произносимых слов. */
	tick?(ms: number): void;
	hide(): void;
	/** ↑: показать или скрыть перевод показанной фразы (F3). */
	toggleReveal(): void;
	/**
	 * Подсказка по ↑ (этап 35): прошлая фраза с переводом, под ней — что говорят сейчас.
	 * `turn` — перелистнули клавишей: прошлая фраза приезжает сбоку.
	 */
	showHint?(asked: HintCue, live: HintCue | null, turn?: Turn): void;
	/** Родные субтитры сайта: видны, пока расширение выключено. */
	setNative(visible: boolean): void;
	/** Мышь пришла на субтитры (`true`) или ушла с них вместе с попапом. */
	onHover?(cb: (inside: boolean) => void): void;
	/** Мини-чат открыт (27d): видео должно стоять, пока он открыт. */
	onHold?(cb: (holding: boolean) => void): void;
	/** Фразы дорожки и чья она: соседи и `usage` для слоя 2 попапа (этап 15). */
	setContext?(context: SceneContext | null): void;
}

/** Фраза подсказки; `raw` — как у `show`. */
export interface HintCue {
	cue: Cue;
	/** Когда говорят каждое слово: у автосубтитров точно, у остальных — на глаз. */
	times: number[];
	raw?: string;
}

/** Дорожка на вкладке для слоя 2 попапа: фразы после очистки и перенарезки. */
export interface SceneContext {
	cues: readonly Cue[];
	videoKey?: string;
	/** Дорожка фраз: по ней язык слова при «+» (Я1). */
	trackKey?: string;
}

const rawTexts = (cues: readonly Cue[]) =>
	new Map(cues.map((cue) => [cue.id, cue.text]));

/** `<` и `>` перематывают на столько, как стрелки YouTube. */
const SKIP_MS = 5000;
/** Вперёд — не дальше: на самом конце сайт сразу включает следующее видео. */
const SKIP_END_MS = 1000;
/** Нажатия чаще складываются: «+5», «+10», «+15». */
const SKIP_SUM_MS = 1000;

/**
 * Циклы С1 и С2: источник субтитров, плеер и оверлей связываются навигацией. Сайта ядро не знает.
 * Отдаёт, что с субтитрами вкладки: это видит панель «Серия».
 */
export function startSession(deps: {
	player: PlayerControl;
	source: SubtitleSource;
	overlay: OverlayControl;
	/** Вкл/выкл и режим (этап 3c): кнопка, E и H меняют их через методы. */
	tab: PowerState;
	label: string;
	/**
	 * Перевод дорожки в фоне (F4); выключено (F2) — не переводим. У автосубтитров перевод несёт
	 * и нарезку LLM: по ней фразы меняются на лету (этап 11b).
	 */
	translation?: Pick<
		TranslationControl,
		"setTrack" | "translations" | "gesture"
	>;
	/** Пауза при наведении на субтитры в «всегда» (С2 п. 2); нет — включена. */
	hoverPause?: ReadonlySignal<boolean>;
	/** Пауза после фразы, к которой перешли клавишей «на слух» (С1); нет — включена. */
	phrasePause?: ReadonlySignal<boolean>;
	/** Перемотали клавишами `<` `>` (F3): на сколько секунд — показать в плеере. */
	onSkip?: (seconds: number) => void;
	/** Дневник «не расслышал» (F7); нет — ничего не пишем. */
	diary?: DiaryStore;
	/** Брать ли клавиши этого документа; нет — берём всегда (Л4b: кадр перестал быть главным). */
	acceptKey?: () => boolean;
	/**
	 * Страница занята игрой Practice (F16): дорожка нужна и на выключенном расширении, а навигация
	 * и оверлей молчат, как в рекламе. Перевод идёт, как при включённом.
	 */
	practice?: ReadonlySignal<boolean>;
}): {
	subtitles: ReadonlySignal<Subtitles>;
	replay(videoKey: string, startMs: number): void;
	/** Чужое управление плеером (сбор аудио, этап 22): подсмотр и его пауза отменяются. */
	release(): void;
	/** Серия и фразы вкладки сейчас: сбор аудио режет клипы по соседним фразам. */
	context(): {
		videoKey?: string;
		trackKey?: string;
		cues: readonly Cue[];
		/** Поток слов автосубтитров. */
		words?: readonly AsrWord[];
	};
	/** Клавиша из другого кадра (Л4b): true — наша, сайту не уходит. */
	press(key: Key): boolean;
} {
	const { player, source, overlay, tab, label, translation } = deps;
	const practice = deps.practice ?? signal(false);
	// Кому нужна дорожка. `computed`: вход в игру при включённом расширении сайт заново не грузит.
	const holding = computed(() => tab.enabled.value || practice.value);
	// Пауза, поставленная наведением, — её и только её снимает уход мыши.
	let hover = HOVER_IDLE;
	let cues: Cue[] = [];
	// Тексты реплик до очистки по id: галочка «Remove SDH marks» снята — показываем их (27k).
	let raws = new Map<string, string>();
	// Автосубтитры: эвристическая нарезка и поток слов — из них и нарезки LLM строятся фразы.
	let asr: { heuristic: Cue[]; words: AsrWord[] } | null = null;
	const subtitles = signal<Subtitles>({ kind: "waiting" });
	// Реклама сайта (F1): пока идёт, навигация и оверлей выключены.
	const ad = signal(false);
	let state: NavState = OFF;
	// Часы подсветки слов: своя перемотка ставит их на цель сразу (этап 11c).
	let clock: Clock = CLOCK_START;
	// Что уже звучало в этом просмотре: → не пишет в дневник новую фразу (F7).
	const heard = createHeard();
	const tick = (next: Clock) => {
		clock = next;
		overlay.tick?.(clock.ms);
	};

	const hintCue = (cue: Cue): HintCue => ({
		cue,
		times: (asr && tokenTimes(cue, asr.words)) ?? guessTimes(cue),
		raw: raws.get(cue.id),
	});

	const phrasePause = () => deps.phrasePause?.peek() ?? true;

	const apply = (effects: Effect[]): boolean => {
		let ours = false;
		for (const effect of effects) {
			if (effect.type === "passThrough") return false;
			ours = true;
			if (effect.type === "seek") {
				player.seek(effect.ms);
				tick(clockSeek(effect.ms, performance.now()));
			} else if (effect.type === "play") player.play();
			else if (effect.type === "pause") player.pause();
			else if (effect.type === "show") {
				// Показ без своей перемотки (смена режима, включение, перенарезка) — по времени видео сейчас.
				if (!clock.seek) tick({ ms: player.currentMs(), seek: null });
				overlay.show(
					effect.cue,
					asr && tokenTimes(effect.cue, asr.words),
					raws.get(effect.cue.id),
				);
			} else if (effect.type === "hint") {
				// Подсказка идёт поверх фильма: слова светлеют по его времени, а не по прежней перемотке.
				if (!clock.seek) tick({ ms: player.currentMs(), seek: null });
				const { asked, live, turn } = effect;
				overlay.showHint?.(hintCue(asked), live && hintCue(live), turn);
			} else if (effect.type === "hide") overlay.hide();
			else if (effect.type === "reveal") overlay.toggleReveal();
		}
		return ours;
	};
	const run = (step: { state: NavState; effects: Effect[] }) => {
		state = step.state;
		return apply(step.effects);
	};

	let videoKey: string | undefined;
	let trackKey: string | undefined;
	const setCues = (next: Cue[]) => {
		cues = next;
		overlay.setContext?.(
			next.length
				? { cues: next, videoKey, ...(trackKey && { trackKey }) }
				: null,
		);
	};

	// Запись в дневник не держит навигацию: сбой виден только в консоли.
	const note = (cue: Cue | null) => {
		const current = subtitles.peek();
		if (!cue || current.kind !== "track") return;
		deps.diary
			?.notePeek({
				videoKey: current.videoKey,
				trackKey: current.trackKey,
				cueId: cue.id,
				text: cue.text,
				startMs: cue.startMs,
				endMs: cue.endMs,
			})
			.catch((error: unknown) =>
				console.warn("[Words EX] дневник не записался", error),
			);
	};

	source.onReset(() => {
		heard.reset();
		videoKey = undefined;
		trackKey = undefined;
		raws = new Map();
		setCues([]);
		asr = null;
		subtitles.value = { kind: "waiting" };
		translation?.setTrack(null);
		run(onReset(state));
	});
	source.onTrack((track, videoId, missing) => {
		// Очистка — в ядре: одна для всех платформ (F1). В кэше лежит вывод парсера до неё.
		videoKey = track?.videoKey;
		trackKey = track?.trackKey;
		raws = rawTexts(track?.cues ?? []);
		setCues(track ? cleanCues(track.cues) : []);
		asr = track?.words ? { heuristic: cues, words: track.words } : null;
		subtitles.value =
			track && cues.length
				? {
						kind: "track",
						videoKey: track.videoKey,
						trackKey: track.trackKey,
						cues: cues.length,
					}
				: { kind: missing === "broken" ? "broken" : "none" };
		console.info(
			track && cues.length
				? `[Words EX] ${cues.length} фраз для ${videoId} (${track.trackKey})`
				: `[Words EX] нет подходящих субтитров для ${videoId} (${label})${missing === "broken" ? " — сбой загрузки" : ""}`,
		);
		// «Всегда»: дорожка пришла, когда видео стоит (включили кнопкой на паузе) — кадров нет,
		// фразу текущего места показываем сразу.
		if (state.kind === "follow" && cues.length)
			run(onFrame(state, player.currentMs(), cues));
		translation?.setTrack(
			track && cues.length && holding.peek()
				? {
						trackKey: track.trackKey,
						videoKey: track.videoKey,
						cues,
						...(track.words && { words: track.words }),
					}
				: null,
		);
	});

	// Пришла нарезка LLM (из кэша или пачкой) — фразы меняются, навигация переносится на них.
	effect(() => {
		const translations = translation?.translations.value;
		if (!asr || !translations) return;
		const phrases = phrasesOf(
			asr.heuristic,
			asr.words,
			llmPhrases(translations),
		);
		const next = cleanCues(phrases);
		if (
			next.length === cues.length &&
			next.every((cue, i) => cue.id === cues[i]?.id)
		)
			return;
		const old = cues;
		raws = rawTexts(phrases);
		setCues(next);
		const current = subtitles.peek();
		if (current.kind === "track")
			subtitles.value = { ...current, cues: cues.length };
		run(onCues(state, old, next, player.currentMs()));
	});

	const hoverStep = (step: HoverStep) => {
		hover = step.state;
		for (const effect of step.effects)
			if (effect.type === "pause") player.pause();
			else player.play();
	};
	// Мышь на тексте: подсказка под ней не исчезает, даже если пауза при наведении выключена.
	let reading = false;
	overlay.onHover?.((inside) => {
		reading = inside;
		hoverStep(
			inside
				? hoverEnter(hover, {
						// Подсказка (этап 35) — тоже текст поверх идущего фильма, как во «всегда».
						always: state.kind === "follow" || isGlance(state),
						playing: !player.paused(),
						enabled: deps.hoverPause?.peek() ?? true,
					})
				: hoverLeave(hover, { paused: player.paused() }),
		);
	});

	let skipped = { seconds: 0, at: Number.NEGATIVE_INFINITY };
	// Перемотка по времени (F3): текст ведёт себя, как при перемотке сайта.
	const skip = (side: 1 | -1): boolean => {
		if (state.kind === "off") return false;
		// Прошлая перемотка ещё не дошла — считаем от её цели, иначе быстрые нажатия потеряются.
		const from = clock.seek?.ms ?? player.currentMs();
		const end = (player.durationMs?.() ?? Number.NaN) - SKIP_END_MS;
		let to = Math.max(0, from + side * SKIP_MS);
		if (side > 0 && Number.isFinite(end))
			to = Math.min(to, Math.max(from, end));
		// Стоит из-за нашей паузы в конце фразы — фильм идёт дальше. Паузу зрителя не снимаем.
		const resume =
			state.kind === "peek" && !state.awaitingPause && player.paused();
		run(onRelease(state));
		player.seek(to);
		tick(clockSeek(to, performance.now()));
		if (resume) player.play();
		const now = performance.now();
		const goes = now - skipped.at < SKIP_SUM_MS && skipped.seconds * side > 0;
		skipped = {
			seconds: (goes ? skipped.seconds : 0) + (side * SKIP_MS) / 1000,
			at: now,
		};
		deps.onSkip?.(skipped.seconds);
		return true;
	};
	const press = (key: Key): boolean => {
		if (practice.peek()) return false;
		if (key === "Comma") return skip(-1);
		if (key === "Period") return skip(1);
		// Правый Shift трогает видео сам: пауза больше не от наведения.
		if (key === "ShiftRight") hover = hoverExternal();
		// E — цикл режимов только для этого видео (этап 27). Нажатие — жест: пакет Chrome можно качать.
		if (key === "KeyE") {
			tab.cycleVideo();
			translation?.gesture();
			return true;
		}
		const step = onKey(
			state,
			key,
			player.currentMs(),
			cues,
			player.paused(),
			phrasePause(),
		);
		note(diaryCue(key, step, cues, heard));
		return run(step);
	};
	listenKeys((key) => (deps.acceptKey?.() ?? true) && press(key));
	player.onExternal(() => {
		hover = hoverExternal();
		// Перемотал сайт: цель нашей прошлой перемотки больше не в счёт.
		tick({ ms: player.currentMs(), seek: null });
		run(onExternal(state));
	});
	player.onFrame((mediaMs) => {
		heard.frame(mediaMs);
		tick(clockFrame(clock, mediaMs, performance.now()));
		const step = onFrame(state, mediaMs, cues, reading);
		const pausing = step.effects.some((e) => e.type === "pause");
		const cue = state.kind === "peek" ? cues[state.index] : undefined;
		run(step);
		// Задержка паузы: на какой кадр после endMs мы попали (критерий ≤ 100 мс).
		if (import.meta.env.DEV && pausing && cue)
			console.info(
				`[Words EX] пауза +${Math.round(mediaMs - cue.endMs)} мс после конца фразы`,
			);
	});

	// Мини-чат (27d): открыли на идущем видео — ставим паузу и снимаем её, когда чат закроют.
	let heldPlay = false;
	overlay.onHold?.((holding) => {
		if (holding && !player.paused()) {
			player.pause();
			heldPlay = true;
		} else if (!holding && heldPlay) {
			heldPlay = false;
			player.play();
		}
	});

	player.onAd?.((on) => {
		ad.value = on;
	});

	// Кнопка в плеере (F2). Источник включаем после плеера: он сразу просит MAIN прислать дорожку.
	// Родные субтитры сайта видны, пока выключено и пока у видео нет дорожки Words EX (этап 27):
	// расширение можно не выключать — видно то, что выбрано в CC сайта, как зеркало.
	effect(() => {
		const kind = subtitles.value.kind;
		overlay.setNative(
			!tab.enabled.value || kind === "none" || kind === "broken",
		);
	});
	effect(() => {
		const on = tab.enabled.value;
		run(
			onPower(
				state,
				on && !ad.peek() && !practice.peek(),
				tab.mode.peek(),
				player.currentMs(),
				cues,
			),
		);
	});
	// Запускает перевод сам приход дорожки: до него здесь может быть дорожка прежнего видео.
	effect(() => {
		if (!holding.value) translation?.setTrack(null);
	});
	effect(() => source.setActive(holding.value));
	// Реклама (F1): как у выключенного расширения; перевод и источник идут дальше.
	let wasAd = false;
	effect(() => {
		const showing = ad.value;
		if (showing === wasAd) return;
		wasAd = showing;
		hover = hoverExternal();
		console.info(
			showing
				? "[Words EX] реклама: навигация выключена"
				: "[Words EX] реклама кончилась",
		);
		run(
			onPower(
				state,
				tab.enabled.peek() && !showing && !practice.peek(),
				tab.mode.peek(),
				player.currentMs(),
				cues,
			),
		);
	});
	// Practice (F16): навигация выключена тем же путём, что и в рекламе.
	let wasPractice = false;
	effect(() => {
		const playing = practice.value;
		if (playing === wasPractice) return;
		wasPractice = playing;
		hover = hoverExternal();
		run(
			onPower(
				state,
				tab.enabled.peek() && !ad.peek() && !playing,
				tab.mode.peek(),
				player.currentMs(),
				cues,
			),
		);
	});
	effect(() => {
		const mode = tab.mode.value;
		hover = hoverExternal();
		run(onMode(state, mode, player.currentMs(), cues));
	});
	return {
		subtitles,
		// Фраза из дневника (F7). Чужая серия — панель не успела узнать об автопереходе.
		replay(key, startMs) {
			if (practice.peek() || key !== videoKey) return;
			hover = hoverExternal();
			run(onReplay(state, startMs, cues, phrasePause()));
		},
		release() {
			hover = hoverExternal();
			run(onRelease(state));
		},
		context: () => {
			const current = subtitles.peek();
			return {
				...(videoKey && { videoKey }),
				...(current.kind === "track" && { trackKey: current.trackKey }),
				cues,
				...(asr && { words: asr.words }),
			};
		},
		press,
	};
}
