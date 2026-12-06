import {
	batch,
	computed,
	effect,
	type ReadonlySignal,
	signal,
} from "@preact/signals";
import { answersLaterText, t } from "../i18n";
import type { ChatLine, ChatView } from "../overlay/WordPopup";
import type { Scene } from "../scene";
import type { SceneContext } from "../session";
import { EXPLAIN_CONTEXT, neighborsOf } from "../translation";
import { activeStage } from "./active";
import { isPerfect } from "./marking";
import { dictationReport } from "./report";
import type { PracticeRunner } from "./runner";

// ИИ в игре (F16, Д6): «Explain my mistakes» — первый вопрос того же разговора.

export type TalkCommand = "explain" | "ask";

/** ИИ для игры. */
export interface PracticeAi {
	scene: Pick<Scene, "chat">;
	/** Есть ключ. */
	ready: ReadonlySignal<boolean>;
}

/** Разговор о проверенной фразе (F16): живёт, пока она на экране. */
export interface PracticeTalk {
	ready: ReadonlySignal<boolean>;
	/** Показывать нечего — `null`. */
	chat: ReadonlySignal<ChatView | null>;
	explainable: ReadonlySignal<boolean>;
	askable: ReadonlySignal<boolean>;
	explain(): void;
	on: { openChat(): void; ask(question: string): void; closeChat(): void };
	destroy(): void;
}

// «Позже» (Я4a-2) — тоже не ответ: пара «вопрос — пометка» в разговор не идёт.
const failed = (line: ChatLine | undefined) =>
	line?.state === "error" ||
	line?.state === "needs-key" ||
	line?.state === "later";

export function createTalk(deps: {
	runner: Pick<PracticeRunner, "game" | "deck">;
	ai?: PracticeAi;
	context: ReadonlySignal<SceneContext | null>;
}): PracticeTalk {
	const { runner, ai, context } = deps;
	const turns = signal<readonly ChatLine[]>([]);
	const open = signal(false);
	const explained = signal(false);
	// Номер показа фразы: ответ, пришедший к другой, выбрасываем.
	let visit = 0;

	// В рекламе `activeStage` — та же проверенная фраза: разговор не стирается.
	const marked = computed(() => {
		const stage = activeStage(runner.game.value);
		return stage.kind === "marked" ? stage : null;
	});
	const reset = () => {
		visit++;
		batch(() => {
			turns.value = [];
			open.value = false;
			explained.value = false;
		});
	};
	const stop = effect(() => {
		if (marked.value === null) reset();
	});

	const busy = computed(() => turns.value.at(-1)?.state === "streaming");
	const ready = computed(() => ai?.ready.value ?? false);
	const explainable = computed(() => {
		const stage = marked.value;
		return (
			ready.value &&
			!!stage &&
			!stage.turn.revealed &&
			!stage.forgiven &&
			!isPerfect(stage.result) &&
			!explained.value &&
			!busy.value
		);
	});
	const askable = computed(() => ready.value && !!marked.value && !open.value);
	const chat = computed((): ChatView | null =>
		marked.value && (open.value || turns.value.length)
			? { open: open.value, turns: [...turns.value] }
			: null,
	);

	const send = async (question: string): Promise<boolean> => {
		const stage = marked.peek();
		const phrase = stage && runner.deck.peek()?.phrases[stage.turn.index];
		const text = question.trim();
		if (!ai || !ready.peek() || !stage || !phrase || !text || busy.peek())
			return false;
		const was = turns.peek();
		// Неудачная пара «вопрос — ошибка» в разговор не идёт.
		const before = failed(was.at(-1)) ? was.slice(0, -2) : was;
		const asked: ChatLine[] = [
			...before,
			{ role: "user", text, state: "ready" },
		];
		const at = visit;
		const set = (line: ChatLine) => {
			if (visit === at) turns.value = [...asked, line];
		};
		set({ role: "assistant", text: "", state: "streaming" });
		const ctx = context.peek();
		const { cue } = phrase;
		let got = "";
		try {
			// Отмены нет: запрос оплачен, токены должны лечь в `usage`.
			const answer = await ai.scene.chat(
				{
					cue,
					...neighborsOf(ctx?.cues ?? [cue], [cue], EXPLAIN_CONTEXT),
					...(ctx?.videoKey && { videoKey: ctx.videoKey }),
					dictation: dictationReport(phrase.text, stage.result, {
						revealed: stage.turn.revealed,
						forgiven: stage.forgiven,
					}),
					turns: asked
						.filter((line) => line.state === "ready")
						.map(({ role, text }) => ({ role, text })),
				},
				undefined,
				(delta) => {
					got += delta;
					set({ role: "assistant", text: got, state: "streaming" });
				},
			);
			if (answer.kind === "text") {
				set({ role: "assistant", text: answer.text, state: "ready" });
				return true;
			}
			if (answer.kind === "later") {
				set({
					role: "assistant",
					text: answersLaterText(answer.lang),
					state: "later",
				});
				return false;
			}
			set({ role: "assistant", text: "", state: "needs-key" });
			return false;
		} catch (error) {
			console.warn("[Words EX] ответ в игре не пришёл", error);
			set({ role: "assistant", text: got, state: "error" });
			return false;
		}
	};

	return {
		ready,
		chat,
		explainable,
		askable,
		explain() {
			if (!explainable.peek()) return;
			const at = visit;
			explained.value = true;
			void send(t("Explain my mistakes", "Объясни мои ошибки")).then((ok) => {
				if (!ok && visit === at) explained.value = false;
			});
		},
		on: {
			openChat() {
				if (askable.peek()) open.value = true;
			},
			ask(question) {
				void send(question);
			},
			closeChat() {
				open.value = false;
			},
		},
		destroy() {
			stop();
			reset();
		},
	};
}
