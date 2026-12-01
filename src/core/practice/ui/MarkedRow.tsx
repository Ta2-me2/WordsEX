import type { ComponentChildren } from "preact";
import { plural, t } from "../../i18n";
import { isPerfect, isRight, mistakes, type Result } from "../marking";
import type { Phrase } from "../phrases";
import type { PracticeRunner } from "../runner";
import { soundsOf } from "../sounds";
import { MuteWord } from "./MuteWord";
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
	...flags
}: {
	phrase: Phrase;
	result: Result;
	runner: PracticeRunner;
	/** Перевод фразы. */
	meaning: ComponentChildren;
	revealed: boolean;
	wordGiven: boolean;
	forgiven: boolean;
}) {
	const sounds = soundsOf(phrase.words);
	return (
		<>
			<div class="words" data-testid="practice-marked">
				{phrase.words.map((word, i) => {
					const marked = result.words.find(({ index }) => index === i);
					if (!marked)
						return (
							<div
								class={sounds.has(i) ? "word given sound" : "word given"}
								key={i}
							>
								<span class="text">{word}</span>
							</div>
						);
					const { typed, expected, mark } = marked;
					const wide = typed.length > expected.length ? typed : expected;
					return (
						<div
							class="word"
							key={i}
							data-mark={mark}
							style={{ minWidth: `${boxWidth(wide)}px` }}
						>
							<span class="text">{typed || "—"}</span>
							<span class="expected">{mark === "right" ? "" : expected}</span>
							<MuteWord index={i} runner={runner} />
						</div>
					);
				})}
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
