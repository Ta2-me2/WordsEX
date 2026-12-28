import { computed, signal } from "@preact/signals";
import { type Key, keyOf } from "../../core/keys";
import type { createGhost } from "./ghost";
import type { Stage } from "./stage";
import { cueMs, STEPS, type Task } from "./tasks";

// Ход знакомства (этап 37): шаг, задание, выполнено ли. Что рисовать — `App.tsx`.

/** Экраны вне шагов: первый и последний. */
export const HERO = -1;
export const END = STEPS.length;

const KEEP_MS = 300;
const START_MS = 450;
/** Сколько держать галочку с пояснением; длинное — дольше. */
const CHEER_MS = 1800;
const LONG_CHEER_MS = 2700;
const LONG_TEXT = 34;

export type Tour = ReturnType<typeof createTour>;

export function createTour() {
	const step = signal(HERO);
	const done = signal<ReadonlySet<string>>(new Set());
	const task = signal<Task | null>(null);
	/** Задание выполнено, показана галочка. */
	const cheering = signal(false);
	/** Лишняя клавиша или клик: подсказка качает головой. */
	const nudged = signal(0);
	let stage: Stage | null = null;
	let ghost: ReturnType<typeof createGhost> | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const current = computed(() => STEPS[step.value]);
	const allowed = (key: Key) =>
		!cheering.peek() && (task.peek()?.keys?.includes(key) ?? false);
	const nudge = () => {
		if (task.peek() && !cheering.peek()) nudged.value++;
	};

	const later = (ms: number, job: () => void) => {
		clearTimeout(timer);
		timer = setTimeout(job, ms);
	};

	const begin = () => {
		const next = current.peek()?.tasks.find((t) => !done.peek().has(t.id));
		if (!next) return go(step.peek() + 1);
		if (!stage) return;
		cheering.value = false;
		// Окошко прошлого задания закрыто: под подсказкой — только своё.
		if (next.place !== "side") stage.closeAll();
		task.value = next;
		next.ready?.(stage, true);
		const { demo } = next;
		const scene = stage;
		if (demo) void ghost?.play((g) => demo(g, scene));
	};

	const complete = (id: string) => {
		const now = task.peek();
		if (!now || now.id !== id || cheering.peek()) return;
		done.value = new Set([...done.peek(), id]);
		cheering.value = true;
		ghost?.stop();
		if (now.button) return clearTimeout(timer);
		const text = now.more?.() ?? now.done();
		later(
			now.more || text.length > LONG_TEXT ? LONG_CHEER_MS : CHEER_MS,
			begin,
		);
	};

	const go = (n: number) => {
		clearTimeout(timer);
		ghost?.stop();
		task.value = null;
		cheering.value = false;
		const to = Math.min(END, Math.max(HERO, n));
		const next = STEPS[to];
		// К шагу вернулись — он проходится заново.
		const ids = new Set(next?.tasks.map((t) => t.id));
		done.value = new Set([...done.peek()].filter((id) => !ids.has(id)));
		step.value = to;
		if (!stage) return;
		stage.closeAll();
		stage.setMode(next?.mode ?? "off");
		if (next?.cue === undefined) stage.player.play();
		else {
			stage.player.jump(cueMs(next.cue));
			stage.player.pause();
		}
		if (next?.tasks.length) later(START_MS, begin);
	};

	// Раньше слушателя субтитров: он спросит `acceptKey`, когда ответ уже известен.
	let open = false;
	window.addEventListener(
		"keydown",
		(event) => {
			open = false;
			const key = keyOf(event);
			if (!key) return;
			// Пробел на кнопке нажимает её.
			const target = event.target;
			if (key === "Space" && target instanceof HTMLButtonElement) return;
			open = allowed(key);
			const now = task.peek();
			if (!open) {
				if (now && !event.repeat) nudge();
				// Стрелки и пробел не прокручивают страницу, пока идёт показ.
				if (now) event.preventDefault();
				return;
			}
			if (!now || now.check || (now.finish && now.finish !== key)) return;
			// После субтитров: они увидят клавишу следом.
			setTimeout(() => complete(now.id));
		},
		true,
	);

	return {
		step,
		current,
		done,
		task,
		cheering,
		nudged,
		allowed,
		nudge,
		complete,
		go,
		next: () => go(step.peek() + 1),
		/** Кнопка на галочке: следующее задание. */
		proceed: begin,
		acceptKey: () => open,
		/** Каждый кадр: выполнено ли задание с условием. */
		frame() {
			const now = task.peek();
			if (stage && now?.check && !cheering.peek() && now.check(stage))
				complete(now.id);
		},
		attach(nextStage: Stage, nextGhost: ReturnType<typeof createGhost>) {
			stage = nextStage;
			ghost = nextGhost;
			setInterval(() => {
				const now = task.peek();
				if (stage && now && !cheering.peek()) now.ready?.(stage, false);
			}, KEEP_MS);
			go(HERO);
		},
		/** Доля сделанного в шаге. */
		progress: (n: number, keyOk: boolean) => {
			const tasks = STEPS[n]?.tasks ?? [];
			if (!tasks.length) return keyOk ? 1 : 0;
			return tasks.filter((t) => done.value.has(t.id)).length / tasks.length;
		},
	};
}
