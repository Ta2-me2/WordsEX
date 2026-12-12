import type { ComponentChildren, TargetedPointerEvent } from "preact";
import { plural, t } from "../../i18n";
import { isPerfect, isRight, mistakes, type Result } from "../marking";
import type { Phrase } from "../phrases";
import type { PracticeRunner } from "../runner";
import { soundsOf } from "../sounds";
import { MuteWord } from "./MuteWord";
import { PopupAt, type PracticePopup } from "./popup";
import { boxWidth } from "./WordBox";

function verdict(
	result: Result,
	flags: { revealed: boolean; wordGiven: boolean; forgiven: boolean },
): string {
	if (flags.revealed)
		return t(
			"Shown to you — it will come round again",
			"Подсмотрено — спросим ещё раз",
		);
	const n = mistakes(result);
	const text = flags.forgiven
		? t("Counted as right", "Засчитано")
		: isPerfect(result)
			? t("Every word", "Все слова")
			: isRight(result)
				? t("Right — mind the spelling", "Верно, но есть опечатка в буквах")
				: t(
						`${n} ${plural(n, ["word", "words"], ["", "", ""])} to catch next time`,
						`Ошибок: ${n}`,
					);
	return flags.wordGiven && isRight(result)
		? text + t(" · it will come round again", " · спросим ещё раз")
		: text;
}

/** Проверенная фраза: набранное — на месте клетки, под ним — как надо. */
export function MarkedRow({
	phrase,
	result,
	runner,
	meaning,
	popup,
	...flags
}: {
	phrase: Phrase;
	result: Result;
	runner: PracticeRunner;
	/** Перевод фразы. */
	meaning: ComponentChildren;
	popup?: PracticePopup;
	revealed: boolean;
	wordGiven: boolean;
	forgiven: boolean;
}) {
	const sounds = soundsOf(phrase.words, phrase.lang);
	const lit = popup?.lit.value;
	// Попап знает слово номером в исходной реплике.
	const hoverOf = (i: number) => {
		if (!popup) return {};
		const { hover } = popup;
		const token = phrase.firstToken + i;
		// ✕ на слове — не само слово.
		const ours = (e: PointerEvent) =>
			e.button === 0 && !(e.target as Element).closest(".mute");
		return {
			"data-i": token,
			"data-lit": lit?.has(token) || undefined,
			onPointerDown: (e: PointerEvent) => {
				if (ours(e)) hover.down?.(token);
			},
			onPointerEnter: (e: TargetedPointerEvent<HTMLElement>) =>
				hover.enter(token, e.currentTarget, (e.buttons & 1) === 1, {
					x: e.clientX,
					y: e.clientY,
				}),
			onPointerUp: (e: TargetedPointerEvent<HTMLElement>) => {
				if (ours(e)) hover.click?.(token, e.currentTarget);
			},
			onPointerLeave: () => hover.leave(),
		};
	};
	return (
		<>
			<div
				class="words heard"
				data-testid="practice-marked"
				onPointerUp={(e) => {
					if (e.button === 0) popup?.hover.up?.(e.currentTarget);
				}}
			>
				{phrase.words.map((word, i) => {
					const marked = result.words.find(({ index }) => index === i);
					if (!marked)
						return (
							<div
								class={sounds.has(i) ? "word w given sound" : "word w given"}
								key={i}
								{...hoverOf(i)}
							>
								<span class="text">{word}</span>
							</div>
						);
					const { typed, expected, mark } = marked;
					const wide = typed.length > expected.length ? typed : expected;
					return (
						<div
							class="word w"
							key={i}
							{...hoverOf(i)}
							data-mark={mark}
							style={{ minWidth: `${boxWidth(wide)}px` }}
						>
							<span class="text">{typed || "—"}</span>
							<span class="expected">{mark === "right" ? "" : expected}</span>
							<MuteWord index={i} runner={runner} />
						</div>
					);
				})}
				{popup && <PopupAt popup={popup} />}
			</div>
			{result.extra.length > 0 && (
				<p class="extra">
					{t("Nothing was said after that: ", "После этого ничего не было: ")}
					{result.extra.join(" ")}
				</p>
			)}
			{meaning}
			<p class="verdict" data-testid="practice-verdict">
				{verdict(result, flags)}
			</p>
		</>
	);
}
