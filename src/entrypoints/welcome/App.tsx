import { useSignal, useSignalEffect } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	checkGeminiKey,
	GEMINI_KEY_PAGE,
	GEMINI_TERMS_PAGE,
	type KeyCheck,
} from "../../adapters/gemini-key";
import {
	extensionSettings,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	PROVIDER_KEY,
	type Provider,
} from "../../adapters/settings";
import { saveApiKey } from "../../adapters/words/key-store";
import {
	hasCatalog,
	MEANINGS_KEY,
	meaningsLang,
	t,
	UI_LANG_KEY,
	UI_LANGS,
	uiLang,
} from "../../core/i18n";
import { isLangCode, type LangCode, selfName } from "../../core/languages";
import type { Mode } from "../../core/navigation";
import { Companion } from "../../core/overlay/Companion";
import { PANEL_KEY, type PanelState } from "../../core/panel-state";
import { PopupButton } from "../sidepanel/LanguageSheet";
import { createGhost } from "./ghost";
import { FILM_MS } from "./lines";
import { type Box, placeHint } from "./place";
import { Scenery } from "./Scenery";
import { createStage, type Stage } from "./stage";
import { Check, KEY_STEP, STEPS } from "./tasks";
import { createTour, END, HERO, type Tour } from "./tour";

/** Заголовок, который въезжает по словам. */
function Rise({ text }: { text: string }) {
	return (
		<span class="rise" key={text}>
			{text.split(" ").map((word, i) => (
				<span key={i} style={{ "--i": i }}>
					{word}{" "}
				</span>
			))}
		</span>
	);
}

/** Один «мой язык» (DECISIONS п. 314): знакомство, интерфейс и перевод меняются вместе. */
function setMyLang(lang: LangCode) {
	// Каталог ещё не загружен — язык сменит загрузчик, когда каталог придёт.
	if (hasCatalog(lang)) uiLang.value = lang;
	meaningsLang.value = lang;
	void extensionSettings().set(UI_LANG_KEY, lang);
	void extensionSettings().set(MEANINGS_KEY, lang);
}

function LanguagePicker() {
	const ui = uiLang.value;
	return (
		<div class="lang">
			<span>{t("Your language")}</span>
			<PopupButton<LangCode>
				label={t("Your language")}
				testId="welcome-language"
				text={selfName(ui)}
				flags={isLangCode(ui) ? [ui] : []}
				options={UI_LANGS.map((id) => ({ id, label: selfName(id), flag: id }))}
				selected={(id) => id === ui}
				onPick={setMyLang}
			/>
			{meaningsLang.value === "en" && (
				<small>
					{t(
						"Lines are retold in simple English; word meanings and AI answers are in English. Needs a Gemini or Claude key.",
					)}
				</small>
			)}
		</div>
	);
}

function Hero({ tour }: { tour: Tour }) {
	return (
		<section class="layer-screen hero" data-testid="welcome-hero">
			<img class="brand" src="/icon/128.png" alt="Words EX" />
			<h1>
				<Rise text={t("Try it right here")} />
			</h1>
			<p>
				{t(
					"You press everything yourself, and hints show the way. You can skip any step.",
				)}
			</p>
			<div class="acts">
				<button
					type="button"
					class="btn main"
					data-testid="welcome-start"
					onClick={tour.next}
				>
					{t("Start")}
				</button>
				<button
					type="button"
					class="link"
					data-testid="welcome-later"
					onClick={() => tour.go(END)}
				>
					{t("Not now")}
				</button>
			</div>
			<LanguagePicker />
		</section>
	);
}

const MODES = (): { id: Mode | "off"; name: string; about: string }[] => [
	{
		id: "always",
		name: t("Always|mode"),
		about: t("Subtitles stay on the screen"),
	},
	{
		id: "hear",
		name: t("By ear|mode"),
		about: t("The text is hidden, you open it yourself"),
	},
	{ id: "off", name: t("Off|mode"), about: t("The video plays as usual") },
];

/** Какой режим включён: только показывает. */
function Modes({ stage }: { stage: Stage }) {
	const mode = stage.tab.enabled.value ? stage.tab.mode.value : "off";
	const modes = MODES();
	const at = modes.findIndex((m) => m.id === mode);
	return (
		<div class="modes" data-testid="welcome-modes" data-mode={mode}>
			<div class="strip" style={{ "--at": at }}>
				<span class="thumb" />
				{modes.map((m) => (
					<b key={m.id} data-now={m.id === mode ? "" : undefined}>
						{m.name}
					</b>
				))}
			</div>
			<p key={mode}>{modes[at]?.about}</p>
		</div>
	);
}

function Head({
	tour,
	stage,
	keyOk,
}: {
	tour: Tour;
	stage: Stage | null;
	keyOk: boolean;
}) {
	const n = tour.step.value;
	const step = tour.current.value;
	if (!step) return null;
	return (
		<header>
			<div class="prog">
				{STEPS.map((s, i) => {
					const share = tour.progress(i, keyOk);
					const label = `${i + 1}. ${s.title()}`;
					return (
						<button
							key={i}
							type="button"
							title={label}
							aria-label={label}
							aria-current={i === n ? "step" : undefined}
							data-done={share === 1 ? "" : undefined}
							data-testid={`welcome-step-${i + 1}`}
							onClick={() => tour.go(i)}
						>
							<i>
								<b style={{ transform: `scaleX(${share})` }} />
							</i>
						</button>
					);
				})}
			</div>
			{n !== KEY_STEP && (
				<h1 data-testid="welcome-title">
					<Rise text={step.title()} />
				</h1>
			)}
			{step.modes && stage && <Modes stage={stage} />}
			<button
				type="button"
				class="skip"
				data-testid="welcome-skip"
				onClick={tour.next}
			>
				{t("Skip this step")}
			</button>
		</header>
	);
}

function Hint({ tour }: { tour: Tour }) {
	const task = tour.task.value;
	const cheer = tour.cheering.value;
	const next = useRef<HTMLButtonElement>(null);
	const card = useRef<HTMLDivElement>(null);
	const nudged = tour.nudged.value;
	useEffect(() => {
		if (cheer) next.current?.focus({ preventScroll: true });
	}, [cheer, task]);
	useEffect(() => {
		if (!nudged) return;
		card.current?.animate(
			["0", "-7px", "6px", "-3px", "0"].map((translate) => ({ translate })),
			{ duration: 280 },
		);
	}, [nudged]);
	if (!task) return null;
	return (
		<div
			class="card"
			ref={card}
			role="status"
			data-testid="welcome-hint"
			data-task={task.id}
			data-ok={cheer ? "" : undefined}
		>
			<div class="body" key={`${task.id}${cheer}`}>
				<div class="icon">{cheer ? <Check /> : task.icon()}</div>
				<div>
					<b>{cheer ? task.done() : task.title()}</b>
					{cheer ? (
						task.more && <span>{task.more()}</span>
					) : (
						<span>{task.text()}</span>
					)}
				</div>
				{cheer && task.button && (
					<button
						type="button"
						class="btn main"
						ref={next}
						data-testid="welcome-next"
						onClick={tour.proceed}
					>
						{task.button()}
					</button>
				)}
			</div>
		</div>
	);
}

function KeyScreen({
	tour,
	keyOk,
	onKey,
}: {
	tour: Tour;
	keyOk: boolean;
	onKey(): void;
}) {
	const [value, setValue] = useState("");
	const [state, setState] = useState<KeyCheck | "empty" | "checking" | null>(
		null,
	);
	const input = useRef<HTMLInputElement>(null);
	const check = async () => {
		const key = value.trim();
		if (!key) {
			setState("empty");
			input.current?.focus();
			return;
		}
		if (state === "checking") return;
		setState("checking");
		const result = await checkGeminiKey(key);
		if (result === "ok") {
			await saveApiKey(GEMINI_KEY, key);
			await extensionSettings().set(PROVIDER_KEY, "gemini" satisfies Provider);
			// Ключ из знакомства — бесплатный: запросы реже и цена ноль. Свой выбор в «Настройках»
			// не трогаем.
			if ((await extensionSettings().get(GEMINI_FREE_KEY)) == null)
				await extensionSettings().set(GEMINI_FREE_KEY, true);
			setValue("");
			onKey();
		}
		setState(result);
	};
	const text = {
		empty: () => t("Paste the key first."),
		checking: () => t("Checking…"),
		ok: () => t("✓ The key works: AI translates and answers."),
		bad: () =>
			t("Google did not accept the key. Copy all of it and paste it again."),
		offline: () =>
			t("Google did not answer. Check the connection and try again."),
	};
	const shown = state ?? (keyOk ? "ok" : null);
	const [before, after] = t("Press {button} and copy the key.").split(
		"{button}",
	);
	return (
		<section class="layer-screen" data-testid="welcome-key">
			<div class="sheet">
				<div class="face">
					<Companion mood="talking" size={58} />
					<h1>
						<Rise text={t("Connect AI for free")} />
					</h1>
				</div>
				<p>
					{t(
						"Translations sound more natural, idioms appear, and AI answers your questions. Without a key, Chrome translates.",
					)}
				</p>
				<ol>
					<li>
						<div>
							{t("Open the key page and sign in to your Google account.")}
							<a
								class={keyOk ? "btn" : "btn main"}
								href={GEMINI_KEY_PAGE}
								target="_blank"
								rel="noreferrer"
								data-testid="welcome-key-page"
							>
								{t("Open the Google page")} ↗
							</a>
						</div>
					</li>
					<li>
						<div>
							{before}
							<b>Create API key</b>
							{after}
						</div>
					</li>
					<li>
						<div>
							{t("Paste the key here:")}
							<div class="field">
								<input
									ref={input}
									type="password"
									autocomplete="off"
									spellcheck={false}
									aria-label={t("{vendor} key", { vendor: "Gemini" })}
									data-testid="welcome-key-input"
									value={value}
									onInput={(e) => setValue(e.currentTarget.value)}
									onKeyDown={(e) => {
										if (e.key === "Enter") void check();
									}}
								/>
								<button
									type="button"
									class="btn"
									data-testid="welcome-key-check"
									onClick={() => void check()}
								>
									{t("Check the key")}
								</button>
							</div>
							<p
								class="state"
								role="status"
								data-testid="welcome-key-state"
								data-state={shown ?? undefined}
							>
								{shown && text[shown]()}
							</p>
						</div>
					</li>
				</ol>
				<small>
					{t(
						"Free until you turn on billing at Google. Keys are for people aged 18 and over. On the free tier, people at Google may read your requests: subtitle lines and words. In the EEA, Switzerland and the UK, the rules are different.",
					)}{" "}
					<a href={GEMINI_TERMS_PAGE} target="_blank" rel="noreferrer">
						{t("Google’s terms")}
					</a>
				</small>
				<div class="acts">
					<button
						type="button"
						class={keyOk ? "btn main" : "link"}
						data-testid="welcome-key-next"
						onClick={tour.next}
					>
						{keyOk ? t("Next") : t("I’ll connect it later")}
					</button>
				</div>
			</div>
		</section>
	);
}

function End({ tour, keyOk }: { tour: Tour; keyOk: boolean }) {
	const more: [string, string][] = [
		[
			t("Golden words"),
			t("Idioms. Point at one to see what the whole expression means"),
		],
		[t("Green words"), t("You have already saved them")],
		[
			"Practice",
			t(
				"A dictation from the video, the button is under the player on YouTube",
			),
		],
	];
	return (
		<section class="layer-screen" data-testid="welcome-end">
			<div class="sheet">
				<h1>
					<Rise text={t("You are ready to watch")} />
				</h1>
				<p>{t("You will also see:")}</p>
				<dl>
					{more.map(([name, about]) => (
						<>
							<dt>{name}</dt>
							<dd>{about}</dd>
						</>
					))}
				</dl>
				{!keyOk && (
					<div class="remind">
						<span>{t("AI is not connected yet.")}</span>
						<button
							type="button"
							class="btn"
							data-testid="welcome-connect"
							onClick={() => tour.go(KEY_STEP)}
						>
							{t("Connect")}
						</button>
					</div>
				)}
				<div class="acts">
					<a class="btn main" href="https://www.youtube.com/">
						{t("Open YouTube")}
					</a>
					<button
						type="button"
						class="link"
						data-testid="welcome-again"
						onClick={() => location.reload()}
					>
						{t("Start again|tour")}
					</button>
				</div>
			</div>
		</section>
	);
}

const PLAY = "M8 5v14l11-7z";
const PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z";
const clock = (ms: number) =>
	`0:${String(Math.floor(ms / 1000)).padStart(2, "0")}`;

/** Низ плеера: полоса, время и значок Words EX. Кнопки — только когда их ждёт задание. */
function Controls({ tour, stage }: { tour: Tour; stage: Stage }) {
	const slot = useRef<HTMLDivElement>(null);
	const fill = useRef<HTMLElement>(null);
	const time = useRef<HTMLSpanElement>(null);
	const playing = stage.player.playing.value;
	useEffect(() => {
		const el = slot.current;
		if (!el) return;
		// Кнопка меняет режим сама; вне задания клик до неё не доходит.
		const guard = (event: Event) => {
			if (tour.allowed("KeyE")) return;
			event.stopImmediatePropagation();
			tour.nudge();
		};
		el.addEventListener("click", guard, true);
		el.append(stage.button);
		return () => el.removeEventListener("click", guard, true);
	}, []);
	useEffect(
		() =>
			stage.player.onFrame((ms) => {
				if (fill.current)
					fill.current.style.transform = `scaleX(${ms / FILM_MS})`;
				if (time.current)
					time.current.textContent = `${clock(ms)} / ${clock(FILM_MS)}`;
			}),
		[],
	);
	return (
		<div class="ctl">
			<div class="bar">
				<i ref={fill} />
			</div>
			<div class="row">
				<button
					type="button"
					class="play"
					tabIndex={-1}
					aria-label={playing ? t("Pause") : t("Play")}
					onClick={() => {
						const id = tour.task.peek()?.id;
						if (!id || !tour.allowed("Space")) return tour.nudge();
						stage.press("Space");
						tour.complete(id);
					}}
				>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d={playing ? PAUSE : PLAY} />
					</svg>
				</button>
				<span ref={time} />
				<div class="slot" ref={slot} />
			</div>
		</div>
	);
}

const boxOf = (el: Element | null | undefined): Box | null => {
	if (!el) return null;
	const { left, right, top, bottom, width } = el.getBoundingClientRect();
	return width ? { left, right, top, bottom } : null;
};

/** Боковая панель открыта и на какой вкладке: спрашиваем Chrome, саму панель и её запись. */
async function panelNow(since: number): Promise<PanelState["tab"] | null> {
	const [open, stored] = await Promise.all([
		browser.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }),
		browser.storage.session.get(PANEL_KEY),
	]);
	const state = stored[PANEL_KEY] as PanelState | undefined;
	if (!open.length && (state?.at ?? 0) < since) return null;
	return state?.tab ?? "episode";
}

export function App() {
	const tour = useMemo(createTour, []);
	const film = useRef<HTMLDivElement>(null);
	const hint = useRef<HTMLDivElement>(null);
	const beam = useRef<HTMLDivElement>(null);
	const ring = useRef<HTMLDivElement>(null);
	const pointer = useRef<HTMLDivElement>(null);
	const head = useRef<HTMLDivElement>(null);
	const [stage, setStage] = useState<Stage | null>(null);
	const keyOk = useSignal(false);

	useEffect(() => {
		if (!film.current || !pointer.current) return;
		const next = createStage(film.current, { acceptKey: tour.acceptKey });
		next.setControls(74);
		tour.attach(next, createGhost(pointer.current));
		setStage(next);
		void extensionSettings()
			.get(GEMINI_KEY)
			.then((key) => {
				keyOk.value = Boolean(key);
			});
		const mirrored = browser.i18n.getMessage("@@bidi_dir") === "rtl";
		const place = () => {
			const task = tour.task.peek();
			const el = hint.current;
			if (!el || !beam.current || !ring.current) return;
			const cheer = tour.cheering.peek();
			const target = boxOf(task?.at?.(next));
			delete beam.current.dataset.on;
			delete ring.current.dataset.on;
			if (!task || !el.firstElementChild) {
				delete el.dataset.on;
				return;
			}
			const spot = placeHint({
				view: { width: innerWidth, height: innerHeight },
				hint: { width: el.offsetWidth, height: el.offsetHeight },
				head: (boxOf(head.current?.firstElementChild)?.bottom ?? 0) + 8,
				target,
				cue: boxOf(next.cue()),
				pop: boxOf(next.find(".pop")),
				panel:
					boxOf(next.find("[data-testid=style-menu]")) ??
					boxOf(next.find("[data-testid=explanation]")?.closest(".pop")),
				...(task.place && { place: task.place }),
				...(task.room && { room: true }),
				...(task.ring && { ring: true }),
				mirrored,
			});
			el.style.transform = `translate(${spot.x}px,${spot.y}px)`;
			// Первый показ — сразу на месте, дальше подсказка переезжает.
			if (el.dataset.on === undefined)
				requestAnimationFrame(() => {
					el.dataset.on = "";
				});
			if (cheer) return;
			if (spot.beam) {
				const { x, y, length } = spot.beam;
				beam.current.style.transform = `translate(${x}px,${y}px) scaleY(${length / 100})`;
				beam.current.dataset.on = "";
			}
			if (task.ring && target) {
				ring.current.style.cssText = `width:${target.right - target.left + 10}px;height:${target.bottom - target.top + 10}px;transform:translate(${target.left - 5}px,${target.top - 5}px)`;
				ring.current.dataset.on = "";
			}
		};
		const frame = () => {
			tour.frame();
			place();
			requestAnimationFrame(frame);
		};
		requestAnimationFrame(frame);
	}, []);

	// Последний шаг: панель открывают значком в самом Chrome, страница узнаёт об этом от неё.
	useSignalEffect(() => {
		const id = tour.task.value?.id;
		if (id !== "panel" && id !== "settings") return;
		const since = Date.now();
		const timer = setInterval(() => {
			void panelNow(id === "panel" ? since : 0).then((tab) => {
				if (tab && (id === "panel" || tab === "settings")) tour.complete(id);
			});
		}, 400);
		return () => clearInterval(timer);
	});

	const step = tour.step.value;
	const away = step === KEY_STEP || step === END;
	let screen: ComponentChildren = null;
	if (step === HERO) screen = <Hero tour={tour} />;
	else if (step === END) screen = <End tour={tour} keyOk={keyOk.value} />;
	else if (step === KEY_STEP)
		screen = (
			<KeyScreen
				tour={tour}
				keyOk={keyOk.value}
				onKey={() => {
					keyOk.value = true;
				}}
			/>
		);
	return (
		<main data-away={away ? "" : undefined} data-step={step}>
			{/* Ролик не меняется вместе со страницей: в нём живут настоящие субтитры и плашки. */}
			<div
				class="film"
				data-still={stage && !stage.player.playing.value ? "" : undefined}
			>
				<Scenery />
				<div class="plane" ref={film} />
			</div>
			{stage && <Controls tour={tour} stage={stage} />}
			<div ref={head}>
				<Head tour={tour} stage={stage} keyOk={keyOk.value} />
			</div>
			{screen}
			<div class="beam" ref={beam} />
			<div class="ring" ref={ring} />
			{tour.task.value?.place === "corner" && !tour.cheering.value && (
				<div
					class="corner"
					data-side={
						browser.i18n.getMessage("@@bidi_dir") === "rtl" ? "left" : "right"
					}
					aria-hidden="true"
				>
					↑
				</div>
			)}
			<div class="hint" ref={hint}>
				<Hint tour={tour} />
			</div>
			<div class="ghost" ref={pointer} aria-hidden="true">
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path
						d="M5 2.5v17l4.6-4.3 2.9 6.6 2.8-1.2-2.9-6.5 6.3-.5z"
						fill="#fff"
						stroke="#111"
						stroke-width="1.2"
						stroke-linejoin="round"
					/>
				</svg>
			</div>
		</main>
	);
}
