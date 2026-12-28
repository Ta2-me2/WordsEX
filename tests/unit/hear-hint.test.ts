// @vitest-environment happy-dom
import { type Signal, signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { Cue } from "../../src/core/cues";
import { createHeard, diaryCue } from "../../src/core/diary";
import {
	holdMs,
	IDLE,
	type Mode,
	type NavKey,
	type NavState,
	OFF,
	onCues,
	onExternal,
	onFrame,
	onKey,
	onMode,
	onPower,
	onRelease,
	onReset,
	type Step,
} from "../../src/core/navigation";
import type { SubtitleSource } from "../../src/core/ports";
import type { PowerState } from "../../src/core/power-state";
import { startSession } from "../../src/core/session";

// Этап 35: «на слух» без перемотки — подсказка по ↑, повтор без паузы, `<` и `>`.

const cue = (text: string, startMs: number, endMs: number): Cue => ({
	id: text,
	startMs,
	endMs,
	text,
});
const cues = [
	cue("a", 1000, 3000),
	cue("b", 5000, 7000),
	// Быстрый диалог: реплики встык.
	cue("c", 10000, 11000),
	cue("d", 11000, 12000),
	cue("e", 12000, 14000),
	cue("f", 30000, 32000),
];
// Перепалка: десять реплик по секунде.
const quick = Array.from({ length: 10 }, (_, i) =>
	cue(String(i), i * 1000 - 100, i * 1000 + 900),
);
const FRAME_MS = 40;

/** Фильм и зритель: кадры идут, нажатия и перемотки сайта — между ними. */
function film(list: readonly Cue[] = cues, pause = true) {
	let state: NavState = IDLE;
	let now = 0;
	let paused = false;
	let text: string | null = null;
	let translation = false;
	let live: string | null = null;
	const turns: string[] = [];
	let mouse = false;
	let pauses = 0;
	let seeks = 0;
	const heard = createHeard();
	const diary: Record<string, number> = {};
	const run = (step: Step) => {
		state = step.state;
		for (const effect of step.effects)
			if (effect.type === "seek") {
				seeks++;
				now = effect.ms;
			} else if (effect.type === "play") paused = false;
			else if (effect.type === "pause") {
				pauses++;
				paused = true;
			} else if (effect.type === "show") {
				if (text !== effect.cue.text) translation = false;
				text = effect.cue.text;
				live = null;
			} else if (effect.type === "hint") {
				text = effect.asked.text;
				translation = true;
				live = effect.live?.text ?? null;
				if (effect.turn) turns.push(effect.turn);
			} else if (effect.type === "hide") {
				text = null;
				translation = false;
				live = null;
			} else if (effect.type === "reveal" && text) translation = !translation;
	};
	const frame = (ms = now) => {
		heard.frame(ms);
		run(onFrame(state, ms, list, mouse));
	};
	return {
		/** Смотрим до `ms` времени видео; на паузе время стоит. */
		watch(ms: number) {
			while (!paused && now < ms) {
				now = Math.min(ms, now + FRAME_MS);
				frame();
			}
		},
		press(...keys: NavKey[]) {
			let last: string[] = [];
			for (const key of keys) {
				const step = onKey(state, key, now, list, paused, pause);
				const hit = diaryCue(key, step, list, heard);
				if (hit) diary[hit.text] = (diary[hit.text] ?? 0) + 1;
				run(step);
				last = step.effects.map((effect) => effect.type);
			}
			return last;
		},
		/** Сайт сам: ползунок, J/L, Пробел, клик по видео. */
		site: {
			seek(ms: number) {
				now = ms;
				run(onExternal(state));
				frame();
			},
			pause() {
				paused = true;
			},
			play() {
				paused = false;
				run(onExternal(state));
			},
		},
		frame,
		run,
		mouse(on: boolean) {
			mouse = on;
		},
		get now() {
			return now;
		},
		get state() {
			return state;
		},
		/** Что на экране: фраза, с переводом — «фраза + ru»; под ней, через « / », — что говорят сейчас. */
		get screen() {
			const shown = text && translation ? `${text} + ru` : text;
			return live ? `${shown} / ${live}` : shown;
		},
		get paused() {
			return paused;
		},
		get pauses() {
			return pauses;
		},
		get seeks() {
			return seeks;
		},
		diary,
		/** Куда ездила карусель. */
		turns,
	};
}

describe("Э35, ↑: прошлая фраза с переводом, под ней — что говорят сейчас", () => {
	it.each([
		[
			"звучит следующая — прошлая, под ней — та, что звучит",
			5700,
			"a + ru / b",
		],
		["её ещё не договорили (меньше 80 %)", 6560, "a + ru / b"],
		["договорили — уже она", 6600, "b + ru"],
		["тишина после фразы — она", 9000, "b + ru"],
		["быстрый диалог: нажатие опоздало на фразу", 11200, "c + ru / d"],
		["начало фильма: прошлой нет — та, что звучит", 1200, "a + ru"],
		[
			"новая сцена: прошлая — из другой, поэтому та, что звучит",
			30400,
			"f + ru",
		],
	])("%s", (_name, ms, screen) => {
		const v = film();
		v.watch(ms);
		expect(v.press("ArrowUp")).toEqual(["hint"]);
		expect(v.screen).toBe(screen);
		expect([v.pauses, v.seeks]).toEqual([0, 0]);
	});

	it("новая сцена — тишина дольше 5 с: ровно 5 с — ещё та же", () => {
		for (const [start, screen] of [
			[8000, "x + ru / y"],
			[8040, "y + ru"],
		] as const) {
			const v = film([cue("x", 1000, 3000), cue("y", start, start + 2000)]);
			v.watch(start + 400);
			v.press("ArrowUp");
			expect(v.screen).toBe(screen);
		}
	});

	it("следующая появляется под прошлой, прошлая остаётся; ни перемотки, ни паузы", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		expect(v.screen).toBe("a + ru");
		v.watch(4960);
		expect(v.screen).toBe("a + ru");
		v.watch(5000);
		expect(v.screen).toBe("a + ru / b");
		// 4 с прошли, а вторую договорили только что: текст ещё дочитывают.
		v.watch(7960);
		expect(v.screen).toBe("a + ru / b");
		v.watch(8000);
		expect(v.screen).toBeNull();
		expect([v.pauses, v.seeks]).toEqual([0, 0]);
	});

	it("быстрый диалог: на экране всё время две фразы — прошлая и та, что звучит", () => {
		const v = film(quick);
		v.watch(1000);
		v.press("ArrowUp");
		// Не больше 10 с фильма: встал бы он — тест упадёт, а не зависнет.
		for (let frame = 0; v.screen !== null && frame < 250; frame++) {
			const now = quick.findLast((cue) => cue.startMs <= v.now);
			expect(v.screen).toBe(`0 + ru / ${now?.text}`);
			v.watch(v.now + FRAME_MS);
		}
		expect(v.screen).toBeNull();
		// Прошлую читают не меньше 4 с, а после — до конца той, что звучала.
		expect(v.now).toBeGreaterThanOrEqual(5000);
		expect(v.now).toBeLessThan(5900 + FRAME_MS);
		expect([v.pauses, v.seeks]).toEqual([0, 0]);
	});

	it("ещё раз ↑ — фраза раньше вместо этой, строк не прибавляется; срок заново", () => {
		const v = film();
		v.watch(11400);
		v.press("ArrowUp");
		expect(v.screen).toBe("c + ru / d");
		v.press("ArrowUp");
		expect(v.screen).toBe("b + ru / d");
		v.watch(12000);
		expect(v.screen).toBe("b + ru / e");
		v.press("ArrowUp");
		expect(v.screen).toBe("a + ru / e");
		v.watch(15960);
		expect(v.screen).toBe("a + ru / e");
		v.watch(16000);
		expect(v.screen).toBeNull();
	});

	it("ещё раз ↑ в тишине: последняя сказанная не пропадает, а уходит в строку ниже", () => {
		const v = film();
		v.watch(9000);
		v.press("ArrowUp", "ArrowUp");
		expect(v.screen).toBe("a + ru / b");
	});

	it("↑ не спеша, новых фраз нет — каждый раз на фразу раньше", () => {
		const v = film();
		v.watch(14200);
		const seen = [1500, 1500, 1500].map((ms) => {
			v.press("ArrowUp");
			const { screen } = v;
			v.watch(v.now + ms);
			return screen;
		});
		expect(seen).toEqual(["e + ru", "d + ru / e", "c + ru / e"]);
	});

	it("с прошлого ↑ договорили новую фразу — ↑ спрашивает её, а не фразу раньше", () => {
		const v = film();
		v.watch(11400);
		v.press("ArrowUp");
		expect(v.screen).toBe("c + ru / d");
		v.watch(13000);
		v.press("ArrowUp");
		expect(v.screen).toBe("d + ru / e");
		expect(v.diary).toEqual({ c: 1, d: 1 });
	});

	it("↑ ↑ подряд — фраза раньше, даже если между нажатиями договорили новую", () => {
		const v = film();
		v.watch(11760);
		v.press("ArrowUp");
		expect(v.screen).toBe("c + ru / d");
		v.watch(11960);
		v.press("ArrowUp");
		expect(v.screen).toBe("b + ru / d");
	});

	it("текст уходит до следующей фразы, а не посреди той, что звучит", () => {
		const v = film([
			cue("x", 1000, 3000),
			cue("y", 3300, 9000),
			cue("z", 9000, 11000),
		]);
		v.watch(3400);
		v.press("ArrowUp");
		v.watch(8960);
		expect(v.screen).toBe("x + ru / y");
		v.watch(9000);
		expect(v.screen).toBeNull();
	});

	it("до первой фразы — ничего, сайту клавиша не уходит", () => {
		const v = film();
		v.watch(400);
		expect(v.press("ArrowUp")).toEqual(["swallow"]);
		expect(v.screen).toBeNull();
	});

	it("длинная реплика: текст не уходит раньше, чем через 1 с после её конца", () => {
		const v = film([cue("long", 1000, 12000), cue("next", 20000, 21000)]);
		v.watch(2000);
		v.press("ArrowUp");
		v.watch(12960);
		expect(v.screen).toBe("long + ru");
		v.watch(13000);
		expect(v.screen).toBeNull();
	});

	it("на первой фразе ↑ ещё раз ничего не меняет и второй раз её не считает", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		expect(v.press("ArrowUp")).toEqual(["swallow"]);
		expect(v.screen).toBe("a + ru");
		expect(v.diary).toEqual({ a: 1 });
	});

	it("на паузе срок стоит: Пробел уходит сайту, текст остаётся", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		v.watch(4000);
		expect(v.press("Space")).toEqual(["passThrough"]);
		v.site.pause();
		v.watch(60000);
		expect(v.screen).toBe("a + ru");
		v.site.play();
		expect(v.screen).toBe("a + ru");
		v.watch(8000);
		expect(v.screen).toBeNull();
	});

	it("правый Shift ставит паузу и снимает её, текст на месте", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		v.press("ShiftRight");
		expect([v.paused, v.screen]).toEqual([true, "a + ru"]);
		v.press("ShiftRight");
		expect([v.paused, v.screen]).toEqual([false, "a + ru"]);
	});

	it.each([
		["назад", 1500],
		["вперёд", 20000],
	])("перемотка сайта %s убирает текст", (_name, ms) => {
		const v = film();
		v.watch(6800);
		v.press("ArrowUp");
		expect(v.screen).toBe("b + ru");
		v.site.seek(ms);
		expect(v.screen).toBeNull();
		expect(v.state).toEqual(IDLE);
	});

	it("не хватило: ← — подсмотр прошлой фразы с паузой в конце, на экране она одна", () => {
		const v = film();
		v.watch(6800);
		v.press("ArrowUp");
		// Уже звучит третья фраза, а спросили вторую.
		v.watch(10400);
		expect(v.screen).toBe("b + ru / c");
		v.press("ArrowLeft");
		v.watch(9000);
		expect([v.now, v.paused, v.screen]).toEqual([7000, true, "b + ru"]);
		// ↑ в подсмотре, как раньше, прячет и открывает перевод.
		v.press("ArrowUp");
		expect(v.screen).toBe("b");
	});

	it("↓ — к той, что говорят сейчас, с переводом: сколько бы раз ни нажали ↑; ни перемотки, ни паузы", () => {
		const v = film();
		v.watch(11300);
		v.press("ArrowUp", "ArrowUp", "ArrowUp");
		expect(v.screen).toBe("a + ru / d");
		v.press("ArrowDown");
		expect(v.screen).toBe("d + ru");
		// Пошла следующая — она снизу, а эту ещё читают.
		v.watch(12100);
		expect(v.screen).toBe("d + ru / e");
		v.press("ArrowDown");
		expect(v.screen).toBe("e + ru");
		// И снова назад.
		v.press("ArrowUp");
		expect(v.screen).toBe("d + ru / e");
		expect([v.seeks, v.pauses]).toEqual([0, 0]);
	});

	it("↓ в тишине — к последней сказанной; ещё раз ↓ — держится дольше и второй раз не считается", () => {
		const v = film();
		v.watch(14200);
		v.press("ArrowUp", "ArrowUp");
		expect(v.screen).toBe("d + ru / e");
		v.press("ArrowDown");
		expect(v.screen).toBe("e + ru");
		v.watch(17000);
		expect(v.press("ArrowDown")).toEqual(["swallow"]);
		v.watch(20900);
		expect(v.screen).toBe("e + ru");
		v.watch(21100);
		expect(v.screen).toBeNull();
		expect(v.diary).toEqual({ e: 2, d: 1 });
	});

	it("↓ без подсказки — как раньше, подсмотр с паузой", () => {
		const v = film();
		v.watch(6500);
		expect(v.press("ArrowDown")).toEqual(["seek", "show", "play"]);
		v.watch(9000);
		expect([v.now, v.paused]).toEqual([7000, true]);
	});

	it("карусель едет только от клавиши: ↑ — к ранней, ↓ и ↑ после новой фразы — к поздней", () => {
		const v = film();
		v.watch(10300);
		v.press("ArrowUp", "ArrowUp");
		expect(v.turns).toEqual(["back", "back"]);
		// Под прошлой сменилась фраза — прошлая стоит.
		v.watch(12100);
		expect(v.screen).toBe("a + ru / e");
		expect(v.turns).toEqual(["back", "back"]);
		v.press("ArrowUp");
		expect(v.screen).toBe("d + ru / e");
		v.press("ArrowDown");
		expect(v.turns).toEqual(["back", "back", "forward", "forward"]);
	});

	it("→ — подсмотр следующей от текущего места", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		v.watch(6000);
		v.press("ArrowRight");
		expect(v.screen).toBe("c");
		expect(v.now).toBe(10000);
	});

	it("мышь на тексте: не уходит и не меняется, пока её не уберут", () => {
		const v = film();
		v.watch(3400);
		v.press("ArrowUp");
		v.mouse(true);
		v.watch(20000);
		expect(v.screen).toBe("a + ru");
		v.mouse(false);
		v.watch(20040);
		expect(v.screen).toBeNull();
	});

	it("дневник: спрошенная фраза — «не расслышал» один раз; та, что под ней, не считается", () => {
		const v = film();
		v.watch(11400);
		v.press("ArrowUp", "ArrowUp");
		v.watch(20000);
		expect(v.diary).toEqual({ c: 1, b: 1 });
	});

	it("смена режима, выключение, другое видео, сбор аудио убирают текст", () => {
		const hint = () => {
			const v = film();
			v.watch(5400);
			v.press("ArrowUp");
			expect(v.screen).toBe("a + ru / b");
			return v;
		};
		const off = hint();
		off.run(onPower(off.state, false, "hear", off.now, cues));
		expect([off.state, off.screen]).toEqual([OFF, null]);
		const always = hint();
		always.run(onMode(always.state, "always", always.now, cues));
		expect([always.state.kind, always.screen]).toEqual(["follow", "b"]);
		const next = hint();
		next.run(onReset(next.state));
		expect([next.state, next.screen]).toEqual([IDLE, null]);
		const audio = hint();
		audio.run(onRelease(audio.state));
		expect([audio.state, audio.screen]).toEqual([IDLE, null]);
	});

	it("пришла нарезка LLM: фразы новые, перевод открыт, срок прежний", () => {
		const v = film();
		v.watch(12800);
		v.press("ArrowUp");
		expect(v.screen).toBe("d + ru / e");
		const { state } = v;
		v.run(
			onCues(
				state,
				cues,
				[
					cue("a b", 1000, 7000),
					cue("c d", 10000, 12000),
					cue("E", 12000, 14000),
				],
				v.now,
			),
		);
		expect(v.screen).toBe("c d + ru / E");
		expect(v.state).toMatchObject({ index: 1, newest: 1, untilMs: 16800 });
		// Прошлая и та, что звучит, слились в одну: второй строки нет.
		v.run(
			onCues(
				state,
				cues,
				[cue("a b", 1000, 7000), cue("c d e", 10000, 14000)],
				v.now,
			),
		);
		expect(v.screen).toBe("c d e + ru");
	});
});

describe("Э35: сколько держать текст", () => {
	it.each([
		["одно слово", 1, 4000],
		["полная строка", 42, 4000],
		["полторы", 63, 5000],
		["две", 84, 6000],
		["длиннее двух — не больше 6 с", 200, 6000],
	])("%s", (_name, length, ms) => {
		expect(holdMs(cue("x".repeat(length), 0, 1000))).toBe(ms);
	});
});

describe("Э35, пауза после фразы выключена: ← — повтор с текстом, фильм не встаёт", () => {
	it("фраза ещё раз с текстом; в конце не встаёт, текст уходит через 1 с после неё", () => {
		const v = film(cues, false);
		v.watch(6500);
		expect(v.press("ArrowLeft")).toEqual(["seek", "show", "play"]);
		expect([v.now, v.screen]).toEqual([5000, "b"]);
		v.watch(7960);
		expect(v.screen).toBe("b");
		v.watch(8000);
		expect(v.screen).toBeNull();
		v.watch(9000);
		expect([v.now, v.pauses]).toEqual([9000, 0]);
	});

	it("← ← ← — текст только у той, к которой пришли; следующие — снова на слух", () => {
		const v = film(cues, false);
		v.watch(12800);
		v.press("ArrowLeft", "ArrowLeft", "ArrowLeft");
		expect([v.now, v.screen]).toEqual([10000, "c"]);
		v.watch(11960);
		expect(v.screen).toBe("c");
		v.watch(12000);
		expect(v.screen).toBeNull();
		while (v.now < 31000) {
			v.watch(v.now + 200);
			expect(v.screen).toBeNull();
		}
		expect(v.pauses).toBe(0);
	});

	it("что бы ни нажимали, фраза на экране меняется только от клавиши", () => {
		const keys = ["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"] as const;
		let seed = 7;
		const random = (n: number) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return Math.floor((seed / 2147483648) * n);
		};
		for (let round = 0; round < 300; round++) {
			const list = round % 2 ? cues : quick;
			const v = film(list, round % 5 > 2);
			for (let step = 0; step < 12; step++) {
				const key = keys[random(keys.length)];
				if (key) v.press(key);
				if (random(6) === 0) v.site.seek(random(14_000));
				if (v.paused && random(2)) {
					v.press("Space");
					v.site.play();
				}
				const asked = v.screen?.split(" ")[0];
				for (let i = random(60); i > 0; i--) {
					v.watch(v.now + FRAME_MS);
					const now = v.screen?.split(" ")[0];
					expect(now === undefined || now === asked, `${round}/${step}`).toBe(
						true,
					);
				}
			}
		}
	});

	it("↓ — та же фраза ещё раз, → — следующая с текстом", () => {
		const v = film(cues, false);
		v.watch(6500);
		v.press("ArrowLeft");
		v.watch(6800);
		v.press("ArrowDown");
		expect([v.now, v.screen]).toEqual([5000, "b"]);
		v.press("ArrowRight");
		expect([v.now, v.screen]).toEqual([10000, "c"]);
		v.watch(12100);
		expect(v.screen).toBeNull();
	});

	it("↑ открывает и прячет перевод показанной фразы, карусель не начинается", () => {
		const v = film(cues, false);
		v.watch(6500);
		v.press("ArrowLeft", "ArrowUp");
		expect(v.screen).toBe("b + ru");
		v.press("ArrowUp");
		expect(v.screen).toBe("b");
	});

	it("кадры старого места до прихода перемотки текст не трогают", () => {
		const v = film(cues, false);
		v.watch(12800);
		v.press("ArrowLeft", "ArrowLeft");
		v.frame(12840);
		v.frame(12880);
		expect(v.screen).toBe("d");
	});

	it("перемотка сайта убирает текст, даже если наша ещё не дошла", () => {
		const v = film(cues, false);
		v.watch(6500);
		v.press("ArrowLeft");
		v.site.seek(20000);
		expect(v.screen).toBeNull();
		v.watch(20400);
		v.press("ArrowLeft");
		v.watch(12400);
		expect(v.screen).toBe("e");
		v.site.seek(1500);
		expect(v.screen).toBeNull();
	});

	it("Пробел уходит сайту: пауза сайта текст не убирает", () => {
		const v = film(cues, false);
		v.watch(6500);
		v.press("ArrowLeft");
		v.watch(6000);
		expect(v.press("Space")).toEqual(["passThrough"]);
		v.site.pause();
		v.site.play();
		expect(v.screen).toBe("b");
	});

	it("дневник: считает нажатия", () => {
		const v = film(cues, false);
		v.watch(12800);
		v.press("ArrowLeft", "ArrowLeft");
		v.watch(20000);
		expect(v.diary).toEqual({ e: 1, d: 1 });
	});

	it("пришла нарезка LLM: текст — той же фразы, срок прежний", () => {
		const v = film(cues, false);
		v.watch(12800);
		v.press("ArrowLeft", "ArrowLeft");
		const cut = [
			cue("a b", 1000, 7000),
			cue("c d", 10000, 12000),
			cue("e f", 12000, 32000),
		];
		v.run(onCues(v.state, cues, cut, v.now));
		expect(v.screen).toBe("c d");
		expect(v.state).toMatchObject({ kind: "replay", index: 1, untilMs: 13000 });
	});
});

// ───────────────────────── сессия ─────────────────────────

const track = {
	videoKey: "youtube:abc",
	trackKey: "youtube:abc:en.human",
	cues,
};

function start({
	mode = "hear",
	hoverPause = true,
	phrasePause,
	on = true,
}: {
	mode?: Mode;
	hoverPause?: boolean;
	phrasePause?: Signal<boolean>;
	on?: boolean;
} = {}) {
	let now = 3400;
	let paused = false;
	let frame: (ms: number) => void = () => {};
	let external: () => void = () => {};
	let hover: (inside: boolean) => void = () => {};
	let play: (videoKey: string) => void = () => {};
	const player = {
		currentMs: () => now,
		durationMs: () => 60_000,
		paused: () => paused,
		seek: vi.fn((ms: number) => {
			now = ms;
		}),
		play: vi.fn(() => {
			paused = false;
		}),
		pause: vi.fn(() => {
			paused = true;
		}),
		onFrame: (cb: (ms: number) => void) => {
			frame = cb;
		},
		onExternal: (cb: () => void) => {
			external = cb;
		},
	};
	const overlay = {
		show: vi.fn(),
		showHint: vi.fn(),
		hide: vi.fn(),
		toggleReveal: vi.fn(),
		setNative: vi.fn(),
		onHover: (cb: (inside: boolean) => void) => {
			hover = cb;
		},
	};
	const enabled = signal(on);
	const modeNow = signal(mode);
	const notePeek = vi.fn(async () => {});
	const onSkip = vi.fn();
	const session = startSession({
		player,
		onSkip,
		source: {
			onTrack: (cb: Parameters<SubtitleSource["onTrack"]>[0]) => {
				play = (videoKey) => cb({ ...track, videoKey }, "abc");
				cb(track, "abc");
			},
			onReset: () => {},
			setActive: () => {},
		} as SubtitleSource,
		overlay,
		tab: {
			enabled,
			mode: modeNow,
			cycleVideo: vi.fn(),
		} as unknown as PowerState,
		label: "тест",
		hoverPause: signal(hoverPause),
		...(phrasePause && { phrasePause }),
		diary: { notePeek } as never,
	});
	return {
		session,
		player,
		onSkip,
		overlay,
		enabled,
		mode: modeNow,
		notePeek,
		/** Сайт перешёл к другому видео. */
		play: (videoKey: string) => play(videoKey),
		frame(ms: number) {
			now = ms;
			frame(ms);
		},
		external: () => external(),
		hover: (inside: boolean) => hover(inside),
	};
}

describe("Э35: сессия", () => {
	it("↑ — текст с переводом и запись в дневник; плеер не тронут", () => {
		const s = start();
		expect(s.session.press("ArrowUp")).toBe(true);
		expect(s.overlay.showHint.mock.calls).toEqual([
			[{ cue: cues[0], raw: "a", times: [1000] }, null, "back"],
		]);
		s.frame(5000);
		expect(s.overlay.showHint.mock.lastCall).toEqual([
			{ cue: cues[0], raw: "a", times: [1000] },
			{ cue: cues[1], raw: "b", times: [5000] },
			undefined,
		]);
		s.frame(7900);
		expect(s.overlay.showHint).toHaveBeenCalledTimes(2);
		expect(s.overlay.hide).not.toHaveBeenCalled();
		s.frame(8000);
		expect(s.overlay.hide).toHaveBeenCalledTimes(1);
		for (const command of ["seek", "play", "pause"] as const)
			expect(s.player[command]).not.toHaveBeenCalled();
		expect(s.notePeek).toHaveBeenCalledTimes(1);
		expect(s.notePeek).toHaveBeenCalledWith(
			expect.objectContaining({ text: "a", videoKey: track.videoKey }),
		);
	});

	it("мышь на подсказке — пауза, ушла — играет", () => {
		const s = start();
		s.session.press("ArrowUp");
		s.hover(true);
		expect(s.player.pause).toHaveBeenCalledTimes(1);
		s.hover(false);
		expect(s.player.play).toHaveBeenCalledTimes(1);
	});

	it("пауза при наведении выключена: видео идёт, текст под мышью не уходит", () => {
		const s = start({ hoverPause: false });
		s.session.press("ArrowUp");
		s.hover(true);
		s.frame(9000);
		expect(s.player.pause).not.toHaveBeenCalled();
		expect(s.overlay.hide).not.toHaveBeenCalled();
		s.hover(false);
		s.frame(9040);
		expect(s.overlay.hide).toHaveBeenCalledTimes(1);
	});

	it("настройка «пауза после фразы»: снята — ← и «Проиграть» в панели повторяют без паузы; меняется на лету", () => {
		const phrasePause = signal(false);
		const s = start({ phrasePause });
		for (const play of [
			() => s.session.press("ArrowLeft"),
			() => s.session.replay(track.videoKey, 1000),
		]) {
			play();
			expect(s.player.seek).toHaveBeenLastCalledWith(1000);
			s.frame(1000);
			s.frame(3100);
			expect(s.player.pause).not.toHaveBeenCalled();
		}
		phrasePause.value = true;
		s.session.press("ArrowLeft");
		s.frame(1000);
		s.frame(3100);
		expect(s.player.pause).toHaveBeenCalledTimes(1);
	});

	it("сбор аудио забирает плеер — подсказка уходит", () => {
		const s = start();
		s.session.press("ArrowUp");
		s.session.release();
		expect(s.overlay.hide).toHaveBeenCalledTimes(1);
	});
});

describe("< и >: перемотка на 5 с", () => {
	it("назад и вперёд от текущего места; не раньше начала и не в самый конец", () => {
		const s = start();
		expect(s.session.press("Period")).toBe(true);
		expect(s.player.seek).toHaveBeenLastCalledWith(8400);
		s.frame(8400);
		s.session.press("Comma");
		expect(s.player.seek).toHaveBeenLastCalledWith(3400);
		s.frame(3400);
		s.session.press("Comma");
		expect(s.player.seek).toHaveBeenLastCalledWith(0);
		s.external();
		s.frame(57_000);
		s.session.press("Period");
		expect(s.player.seek).toHaveBeenLastCalledWith(59_000);
		// Ближе к концу — уже никуда, и точно не назад.
		s.external();
		s.frame(59_500);
		s.session.press("Period");
		expect(s.player.seek).toHaveBeenLastCalledWith(59_500);
		expect(s.player.play).not.toHaveBeenCalled();
	});

	it("быстрые нажатия складываются, пока перемотка не дошла; на экране — сумма", () => {
		const s = start();
		// Как на Netflix: время плеера ещё старое.
		s.player.seek.mockImplementation(() => {});
		for (let i = 0; i < 3; i++) s.session.press("Period");
		expect(s.player.seek.mock.calls).toEqual([[8400], [13_400], [18_400]]);
		expect(s.onSkip.mock.calls).toEqual([[5], [10], [15]]);
		s.session.press("Comma");
		expect(s.player.seek).toHaveBeenLastCalledWith(13_400);
		expect(s.onSkip).toHaveBeenLastCalledWith(-5);
	});

	it("убирает текст: подсказку, подсмотр и повтор; в дневник не пишет", () => {
		for (const key of ["ArrowUp", "ArrowLeft"] as const) {
			const s = start();
			s.session.press(key);
			s.notePeek.mockClear();
			s.session.press("Period");
			expect(s.overlay.hide).toHaveBeenCalledTimes(1);
			expect(s.notePeek).not.toHaveBeenCalled();
		}
	});

	it("стояли после фразы — фильм идёт дальше; паузу зрителя не снимает", () => {
		const s = start();
		s.session.press("ArrowLeft");
		s.frame(1000);
		s.frame(3000);
		expect(s.player.paused()).toBe(true);
		s.session.press("Comma");
		expect(s.player.paused()).toBe(false);
		s.frame(0);
		s.session.press("ShiftRight");
		expect(s.player.paused()).toBe(true);
		s.session.press("Period");
		expect(s.player.paused()).toBe(true);
	});

	it("«всегда» — тоже; выключено — клавиша сайту", () => {
		const always = start({ mode: "always" });
		expect(always.session.press("Period")).toBe(true);
		expect(always.player.seek).toHaveBeenCalledWith(8400);
		const off = start({ on: false });
		expect(off.session.press("Period")).toBe(false);
		expect(off.player.seek).not.toHaveBeenCalled();
	});
});
