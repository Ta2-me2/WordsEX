import { signal } from "@preact/signals";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AsrWord } from "../../src/core/asr";
import type { Cue } from "../../src/core/cues";
import { buildDeck } from "../../src/core/practice/deck";
import { createPracticeRunner } from "../../src/core/practice/runner";
import { createTalk, type PracticeAi } from "../../src/core/practice/talk";
import type { SceneAnswer } from "../../src/core/scene";
import type { SceneContext } from "../../src/core/session";
import type { ChatRequest } from "../../src/core/translation";

const cuesOf = (texts: string[]): Cue[] =>
	texts.map((text, k) => ({
		id: String(k),
		startMs: 5000 + k * 10_000,
		endMs: 7000 + k * 10_000,
		text,
	}));
const TEXTS = [
	"red cats sleep",
	"blue dogs run",
	"green birds sing",
	"old fish swim",
	"tall trees grow",
];
const tick = () => new Promise((done) => setTimeout(done));

interface Call {
	req: ChatRequest;
	signal: AbortSignal | undefined;
	onText: ((delta: string) => void) | undefined;
	resolve(answer: SceneAnswer): void;
	reject(error: unknown): void;
}

const closing: (() => void)[] = [];
afterEach(() => {
	for (const close of closing.splice(0)) close();
	vi.restoreAllMocks();
});

function setup(
	opts: {
		ai?: boolean;
		ready?: boolean;
		cues?: Cue[];
		words?: AsrWord[];
		trackKey?: string;
	} = {},
) {
	const cues = opts.cues ?? cuesOf(TEXTS);
	let ms = 0;
	let at = 0;
	const runner = createPracticeRunner({
		player: {
			currentMs: () => ms,
			paused: () => false,
			seek: (to) => {
				ms = to;
			},
			play: () => {},
			pause: () => {},
		},
		slow: () => {},
		focus: () => {},
		now: () => at,
	});
	const deck = buildDeck({
		cues,
		...(opts.words && { words: opts.words }),
		repeats: "type",
		level: "all",
		asr: true,
	});
	const calls: Call[] = [];
	const ready = signal(opts.ready ?? true);
	const chat = vi.fn(
		(
			req: ChatRequest,
			signal?: AbortSignal,
			onText?: (delta: string) => void,
		) =>
			new Promise<SceneAnswer>((resolve, reject) => {
				calls.push({ req, signal, onText, resolve, reject });
			}),
	);
	const ai: PracticeAi = { scene: { chat }, ready };
	const context = signal<SceneContext | null>({
		videoKey: "youtube:a",
		cues: [...new Set(deck.phrases.map(({ cue }) => cue))],
		...(opts.trackKey && { trackKey: opts.trackKey }),
	});
	const talk = createTalk({
		runner,
		context,
		...(opts.ai !== false && { ai }),
	});
	closing.push(() => talk.destroy());
	const frame = (to: number) => {
		ms = to;
		at += 2000;
		runner.frame(to);
	};
	runner.begin(deck);
	const hear = (k: number) => {
		const phrase = deck.phrases[k];
		frame((phrase?.fromMs ?? 0) - 100);
		frame((phrase?.toMs ?? 0) + 100);
	};
	const check = (text: string) => {
		runner.fill(0, text.split(" "));
		runner.send("check");
	};
	/** Фразы до `k` — верно, `k` звучит. */
	const reach = (k: number) => {
		for (let i = 0; i < k; i++) {
			hear(i);
			check(deck.phrases[i]?.text ?? "");
			runner.send("next");
		}
		hear(k);
	};
	return {
		runner,
		deck,
		talk,
		calls,
		chat,
		ready,
		hear,
		check,
		reach,
		frame,
		/** Последний запрос. */
		last: () => calls.at(-1),
		turns: () => talk.chat.peek()?.turns ?? [],
	};
}

const text = (answer: string): SceneAnswer => ({
	kind: "text",
	text: answer,
	cached: false,
});

describe("createTalk", () => {
	it("ключа нет — пунктов нет и ничего не уходит; ключ меняется на ходу", () => {
		const s = setup({ ready: false });
		s.hear(0);
		s.check("red dogs sleep");
		expect(s.talk.explainable.value).toBe(false);
		expect(s.talk.askable.value).toBe(false);
		s.talk.explain();
		s.talk.on.openChat();
		s.talk.on.ask("why?");
		expect(s.chat).not.toHaveBeenCalled();
		expect(s.talk.chat.value).toBeNull();
		s.ready.value = true;
		expect(s.talk.explainable.value).toBe(true);
		expect(s.talk.askable.value).toBe(true);
		s.ready.value = false;
		expect(s.talk.explainable.value).toBe(false);
		expect(s.talk.askable.value).toBe(false);
	});

	it("без ИИ вовсе — то же", () => {
		const s = setup({ ai: false });
		s.hear(0);
		s.check("red dogs sleep");
		expect(s.talk.ready.value).toBe(false);
		expect(s.talk.explainable.value).toBe(false);
		expect(s.talk.askable.value).toBe(false);
		s.talk.explain();
		expect(s.talk.chat.value).toBeNull();
	});

	it("до проверки и на проигрыше — ничего", () => {
		const s = setup();
		expect(s.talk.explainable.value).toBe(false);
		expect(s.talk.askable.value).toBe(false);
		s.hear(0);
		expect(s.talk.explainable.value).toBe(false);
		expect(s.talk.askable.value).toBe(false);
		s.talk.explain();
		s.talk.on.openChat();
		s.talk.on.ask("why?");
		expect(s.chat).not.toHaveBeenCalled();
		expect(s.talk.chat.value).toBeNull();
	});

	it("язык дорожки — в запросе: чат игры на паре «он → язык значений» (Я4b)", () => {
		const s = setup({ trackKey: "youtube:a:de.human" });
		s.reach(1);
		s.check("blue cats run");
		s.talk.explain();
		expect(s.last()?.req.from).toBe("de");
		const en = setup({ trackKey: "youtube:a:en.human" });
		en.reach(1);
		en.check("blue cats run");
		en.talk.explain();
		expect(en.last()?.req.from).toBe("en");
	});

	it("ошибка → объяснение: один запрос с отчётом, сценой и вопросом", () => {
		const s = setup();
		s.reach(1);
		s.check("blue cats run");
		s.talk.explain();
		expect(s.calls).toHaveLength(1);
		const req = s.last()?.req;
		expect(req?.cue).toEqual(s.deck.phrases[1]?.cue);
		expect(req?.before.map(({ id }) => id)).toEqual(["0"]);
		expect(req?.after.map(({ id }) => id)).toEqual(["2", "3", "4"]);
		expect(req?.videoKey).toBe("youtube:a");
		expect(req?.term).toBeUndefined();
		expect(req?.dictation).toBe(
			[
				"Dictated phrase: blue dogs run",
				"Compared word by word:",
				"- expected “dogs”, typed “cats”",
			].join("\n"),
		);
		expect(req?.turns).toEqual([{ role: "user", text: "Explain my mistakes" }]);
	});

	it("соседи — по три с каждой стороны", () => {
		const cues = cuesOf([...TEXTS, "six", "seven", "eight", "nine"]);
		const s = setup({ cues });
		s.reach(4);
		s.check("tall trees glow");
		s.talk.explain();
		const req = s.last()?.req;
		expect(req?.before.map(({ id }) => id)).toEqual(["1", "2", "3"]);
		expect(req?.after.map(({ id }) => id)).toEqual(["5", "6", "7"]);
	});

	it("у части автосубтитров — исходная реплика целиком", () => {
		const words = Array.from({ length: 14 }, (_, i) => ({
			text: `w${i}`,
			startMs: 1000 + i * 300 + (i >= 8 ? 2000 : 0),
			endMs: 1250 + i * 300 + (i >= 8 ? 2000 : 0),
		}));
		const cue: Cue = {
			id: "0-13",
			startMs: 1000,
			endMs: 7200,
			text: words.map(({ text }) => text).join(" "),
		};
		const s = setup({ cues: [cue], words });
		expect(s.deck.phrases).toHaveLength(2);
		s.hear(0);
		s.check("x");
		s.talk.explain();
		const req = s.last()?.req;
		expect(req?.cue).toEqual(cue);
		expect(req?.dictation).toContain(
			`Dictated phrase: ${s.deck.phrases[0]?.text}`,
		);
	});

	it("ответ идёт потоком, потом готов", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		expect(s.turns().at(-1)).toEqual({
			role: "assistant",
			text: "",
			state: "streaming",
		});
		s.last()?.onText?.("Слово ");
		expect(s.turns().at(-1)).toEqual({
			role: "assistant",
			text: "Слово ",
			state: "streaming",
		});
		s.last()?.onText?.("**cats**");
		expect(s.turns().at(-1)?.text).toBe("Слово **cats**");
		s.last()?.resolve(text("Слово **cats**."));
		await tick();
		expect(s.turns()).toEqual([
			{ role: "user", text: "Explain my mistakes", state: "ready" },
			{ role: "assistant", text: "Слово **cats**.", state: "ready" },
		]);
		expect(s.talk.chat.value?.open).toBe(false);
	});

	it("почти верное и лишнее — объяснить можно; всё верно, Show me, «I was right» — только вопрос", () => {
		const almost = setup({ cues: cuesOf(["the café is open"]) });
		almost.hear(0);
		almost.check("the cafe is open");
		expect(almost.talk.explainable.value).toBe(true);

		const extra = setup();
		extra.hear(0);
		// Лишнее — после конца фразы в последней клетке.
		extra.runner.fill(0, ["red", "cats", "sleep now"]);
		extra.runner.send("check");
		expect(extra.talk.explainable.value).toBe(true);

		const right = setup();
		right.hear(0);
		right.check("red cats sleep");
		expect(right.talk.explainable.value).toBe(false);
		expect(right.talk.askable.value).toBe(true);

		const shown = setup();
		shown.hear(0);
		shown.runner.send("showMe");
		shown.runner.send("check");
		expect(shown.talk.explainable.value).toBe(false);
		expect(shown.talk.askable.value).toBe(true);

		const forgiven = setup();
		forgiven.hear(0);
		forgiven.check("red dogs sleep");
		forgiven.runner.send("iWasRight");
		expect(forgiven.talk.explainable.value).toBe(false);
		expect(forgiven.talk.askable.value).toBe(true);
		forgiven.runner.send("iWasRight");
		expect(forgiven.talk.explainable.value).toBe(true);
	});

	it("объяснение одно: при потоке и после ответа второго нет", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		expect(s.talk.explainable.value).toBe(false);
		s.talk.explain();
		expect(s.calls).toHaveLength(1);
		s.last()?.resolve(text("Ответ."));
		await tick();
		expect(s.talk.explainable.value).toBe(false);
		s.talk.explain();
		expect(s.calls).toHaveLength(1);
	});

	it("не вышло — можно снова, прежняя пара убрана", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		s.last()?.onText?.("Нача");
		s.last()?.reject(new Error("сеть"));
		await tick();
		expect(warn).toHaveBeenCalled();
		expect(s.turns().at(-1)).toEqual({
			role: "assistant",
			text: "Нача",
			state: "error",
		});
		expect(s.talk.explainable.value).toBe(true);
		s.talk.explain();
		expect(s.calls).toHaveLength(2);
		expect(s.last()?.req.turns).toEqual([
			{ role: "user", text: "Explain my mistakes" },
		]);
		expect(s.turns()).toHaveLength(2);
		s.last()?.resolve({ kind: "needs-key" });
		await tick();
		expect(s.turns().at(-1)).toEqual({
			role: "assistant",
			text: "",
			state: "needs-key",
		});
		expect(s.talk.explainable.value).toBe(true);
		s.talk.explain();
		expect(s.calls).toHaveLength(3);
		expect(s.turns()).toHaveLength(2);
	});

	it("вопрос после объяснения: в разговоре оба; при потоке и пустой — не уходит", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		s.last()?.resolve(text("Слово cats."));
		await tick();
		s.talk.on.openChat();
		expect(s.talk.chat.value?.open).toBe(true);
		expect(s.talk.askable.value).toBe(false);
		s.talk.on.ask("   ");
		expect(s.calls).toHaveLength(1);
		s.talk.on.ask(" А почему? ");
		expect(s.calls).toHaveLength(2);
		expect(s.last()?.req.turns).toEqual([
			{ role: "user", text: "Explain my mistakes" },
			{ role: "assistant", text: "Слово cats." },
			{ role: "user", text: "А почему?" },
		]);
		s.talk.on.ask("Ещё?");
		expect(s.calls).toHaveLength(2);
		s.last()?.resolve(text("Потому."));
		await tick();
		expect(s.turns().map(({ text }) => text)).toEqual([
			"Explain my mistakes",
			"Слово cats.",
			"А почему?",
			"Потому.",
		]);
		s.talk.on.closeChat();
		expect(s.talk.chat.value?.open).toBe(false);
		expect(s.talk.askable.value).toBe(true);
	});

	it("вопрос без объяснения — на верной фразе", () => {
		const s = setup();
		s.hear(0);
		s.check("red cats sleep");
		s.talk.on.openChat();
		expect(s.talk.chat.value).toEqual({ open: true, turns: [] });
		s.talk.on.ask("Что значит sleep?");
		expect(s.last()?.req.dictation).toContain(
			"The learner typed every word right.",
		);
		expect(s.last()?.req.turns).toEqual([
			{ role: "user", text: "Что значит sleep?" },
		]);
	});

	it("«I was right» и ✕ между вопросами меняют отчёт следующего", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs slept");
		s.talk.on.openChat();
		s.talk.on.ask("1");
		expect(s.last()?.req.dictation).toContain("expected “sleep”");
		s.last()?.resolve(text("a"));
		await tick();
		s.runner.muteWord(2);
		s.talk.on.ask("2");
		expect(s.last()?.req.dictation).not.toContain("expected “sleep”");
		expect(s.last()?.req.dictation).toContain("expected “cats”");
		s.last()?.resolve(text("b"));
		await tick();
		s.runner.send("iWasRight");
		s.talk.on.ask("3");
		expect(s.last()?.req.dictation).toContain(
			"The learner says the captions are wrong",
		);
	});

	it("«Next» посреди потока: поздний ответ новую фразу не трогает, отмены нет", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		const call = s.last();
		expect(call?.signal).toBeUndefined();
		s.runner.send("next");
		expect(s.talk.chat.value).toBeNull();
		s.hear(1);
		s.check("blue cats run");
		call?.onText?.("поздно");
		call?.resolve(text("поздно"));
		await tick();
		expect(s.talk.chat.value).toBeNull();
		expect(s.talk.explainable.value).toBe(true);
	});

	it("ошибка после «Next» — тоже мимо", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		const call = s.last();
		s.runner.send("next");
		s.hear(1);
		s.check("blue cats run");
		call?.reject(new Error("сеть"));
		await tick();
		expect(s.talk.chat.value).toBeNull();
		expect(s.talk.explainable.value).toBe(true);
	});

	it("реклама и обратно — разговор цел", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		s.last()?.resolve(text("Ответ."));
		await tick();
		s.runner.setAd(true);
		expect(s.turns()).toHaveLength(2);
		s.runner.setAd(false);
		expect(s.turns().map(({ text }) => text)).toEqual([
			"Explain my mistakes",
			"Ответ.",
		]);
	});

	it("«Skip line», ползунок и итоги — разговора нет", async () => {
		const muted = setup();
		muted.hear(0);
		muted.check("red dogs sleep");
		muted.talk.on.openChat();
		muted.runner.send("muteLine");
		expect(muted.talk.chat.value).toBeNull();

		const jumped = setup();
		jumped.hear(0);
		jumped.check("red dogs sleep");
		jumped.talk.on.openChat();
		jumped.runner.scrub();
		jumped.runner.jump(30_000);
		expect(jumped.talk.chat.value).toBeNull();

		const ended = setup({ cues: cuesOf(["red cats sleep"]) });
		ended.hear(0);
		ended.check("red dogs sleep");
		ended.talk.on.openChat();
		ended.runner.send("next");
		expect(ended.runner.game.peek().stage.kind).toBe("finished");
		expect(ended.talk.chat.value).toBeNull();
		expect(ended.talk.askable.value).toBe(false);
	});

	it("destroy посреди потока — без ошибок", async () => {
		const s = setup();
		s.hear(0);
		s.check("red dogs sleep");
		s.talk.explain();
		const call = s.last();
		s.talk.destroy();
		call?.onText?.("x");
		call?.resolve(text("x"));
		await tick();
		expect(s.talk.chat.peek()).toBeNull();
	});
});
