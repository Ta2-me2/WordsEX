import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import { COLLECT_COMMAND } from "../../adapters/audio/collect";
import {
	ANTHROPIC_KEY,
	AUDIO_PROMPT_KEY,
	DEFAULT_PROVIDER,
	extensionSettings,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	isAudioPrompt,
	isGeminiFree,
	isProvider,
	PAID_CONFIRM_KEY,
	PROVIDER_KEY,
	type Provider,
	RECOMMENDED_PROVIDER,
} from "../../adapters/settings";
import {
	DEFAULT_GEMINI_MODEL,
	GEMINI_MODELS,
	type GeminiModel,
	geminiInfo,
	isGeminiModel,
} from "../../adapters/translators/gemini";
import claudeIcon from "../../assets/providers/claude.png";
import geminiIcon from "../../assets/providers/gemini.png";
import googleIcon from "../../assets/providers/google.png";
import {
	DEFAULT_DISPLAY,
	DISPLAY_KEY,
	HOVER_PAUSE_KEY,
	isDisplay,
	isHoverPause,
	isKnownHighlight,
	KNOWN_HIGHLIGHT_KEY,
} from "../../core/display";
import { t } from "../../core/i18n";
import type { Display } from "../../core/translation";
import { LanguageRow } from "./LanguageSheet";

const PROVIDERS = (): {
	id: Provider;
	label: string;
	hint: string;
	icon: string;
}[] => [
	{
		id: "chrome",
		label: "Chrome",
		icon: googleIcon,
		hint: t("Free, on device", "Бесплатно, на устройстве"),
	},
	// Рекомендуемый — первым облачным (этап 12).
	{
		id: "gemini",
		label: "Gemini",
		icon: geminiIcon,
		hint: t(
			"Free key, context and idioms",
			"Бесплатный ключ, контекст и идиомы",
		),
	},
	{
		id: "anthropic",
		label: "Claude Haiku 5.5",
		icon: claudeIcon,
		hint: t("Paid, ≈ $0.03–0.06 per episode", "Платно, ≈ $0,03–0,06 за серию"),
	},
];

// Способ показа перевода в «всегда» (F2): раньше — в меню кнопки плеера, с этапа 3c — здесь.
const DISPLAYS = (): { id: Display; label: string; hint: string }[] => [
	{
		id: "open",
		label: t("Shown", "Открыт"),
		hint: t(
			"The translation is visible right under the line.",
			"Перевод виден сразу под строкой.",
		),
	},
	{
		id: "blur",
		label: t("Blurred", "Размыт"),
		hint: t(
			"Shows through on mouse hover or with ↑.",
			"Проступает при наведении мыши или по ↑.",
		),
	},
	{
		id: "hidden",
		label: t("Hidden", "Скрыт"),
		hint: t("Only with ↑.", "Только по ↑."),
	},
];

// Цена серии ~45 мин — по оценке `estimateCost` на 400–700 реплик.
const MODEL_HINTS = (): Record<GeminiModel, string> => ({
	"gemini-3.5-flash-lite": t(
		"≈ $0.05–0.10 per episode",
		"≈ $0,05–0,10 за серию",
	),
	"gemini-2.5-flash-lite": t(
		"≈ $0.01 per episode; Google may not offer it to a new key",
		"≈ $0,01 за серию; новому ключу Google может её не дать",
	),
});

/**
 * Поле ключа (27g): ключ уходит в настройки по Enter или уходу из поля; справа — ✓, если ключ
 * сохранён, ✗ — если нет. Сам ключ на экран не возвращается; пустое поле сохранённый не стирает.
 * Хранится только в этом браузере.
 */
function KeyField(props: {
	vendor: string;
	testId: string;
	placeholder: string;
	saved: boolean;
	onSave(value: string): void;
}) {
	const [value, setValue] = useState("");
	const commit = () => {
		const key = value.trim();
		if (!key) return;
		props.onSave(key);
		setValue("");
	};
	return (
		<label class="row">
			<span>{t("API key", "Ключ API")}</span>
			<span class="key-field">
				<input
					type="password"
					class="key"
					autocomplete="off"
					spellcheck={false}
					data-testid={props.testId}
					aria-label={t(`${props.vendor} key`, `Ключ ${props.vendor}`)}
					title={t(
						`Stored only in this browser and sent only to ${props.vendor}.`,
						`Хранится только в этом браузере и уходит только в ${props.vendor}.`,
					)}
					placeholder={props.saved ? "••••••••" : props.placeholder}
					value={value}
					onInput={(e) => setValue(e.currentTarget.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							commit();
						}
					}}
					onBlur={commit}
				/>
				<span
					class={props.saved ? "key-state ok" : "key-state no"}
					data-testid={`${props.testId}-state`}
					data-saved={props.saved ? "" : undefined}
					title={
						props.saved
							? t("Key saved", "Ключ сохранён")
							: t("No key", "Ключа нет")
					}
				>
					{props.saved ? "✓" : "✕"}
				</span>
			</span>
		</label>
	);
}

/** Переключатель macOS: настоящий чекбокс, нарисованный тумблером. */
function Toggle(props: {
	label: string;
	testId: string;
	checked: boolean;
	disabled?: boolean;
	onChange(checked: boolean): void;
}) {
	return (
		<label class="row">
			<span>{props.label}</span>
			<input
				type="checkbox"
				class="switch"
				data-testid={props.testId}
				disabled={props.disabled}
				checked={props.checked}
				onChange={(e) => props.onChange(e.currentTarget.checked)}
			/>
		</label>
	);
}

/**
 * «Настройки» (F12): язык, провайдер, модель, ключи, вопрос перед платным переводом, способ
 * показа перевода, связь с Words. Каждое изменение применяется сразу, как в настройках macOS
 * (решение пользователя 09.11.2026): кнопки «Сохранить» нет, открытые вкладки подхватывают на лету.
 */
export function Settings() {
	const store = extensionSettings();
	const [provider, setProvider] = useState<Provider>(DEFAULT_PROVIDER);
	const [saved, setSaved] = useState({ anthropic: false, gemini: false });
	const [model, setModel] = useState<GeminiModel>(DEFAULT_GEMINI_MODEL);
	const [free, setFree] = useState(true);
	const [confirm, setConfirm] = useState(true);
	const [display, setDisplay] = useState<Display>(DEFAULT_DISPLAY);
	const [hoverPause, setHoverPause] = useState(true);
	const [knownHighlight, setKnownHighlight] = useState(true);
	const [audioPrompt, setAudioPrompt] = useState(true);
	const [shortcut, setShortcut] = useState("");
	// До прочтения сохранённого поля неактивны: иначе чтение затрёт то, что успели выбрать.
	const [loaded, setLoaded] = useState(false);

	useEffect(() => {
		void Promise.all(
			[
				PROVIDER_KEY,
				ANTHROPIC_KEY,
				GEMINI_KEY,
				GEMINI_MODEL_KEY,
				GEMINI_FREE_KEY,
				PAID_CONFIRM_KEY,
				DISPLAY_KEY,
				HOVER_PAUSE_KEY,
				AUDIO_PROMPT_KEY,
				KNOWN_HIGHLIGHT_KEY,
			].map((key) => store.get(key)),
		).then(([p, a, g, m, f, c, d, h, r, k]) => {
			setKnownHighlight(isKnownHighlight(k));
			setAudioPrompt(isAudioPrompt(r));
			if (isProvider(p)) setProvider(p);
			setSaved({
				anthropic: typeof a === "string" && Boolean(a),
				gemini: typeof g === "string" && Boolean(g),
			});
			if (isGeminiModel(m)) setModel(m);
			setFree(isGeminiFree(f));
			setConfirm(c !== false);
			if (isDisplay(d)) setDisplay(d);
			setHoverPause(isHoverPause(h));
			setLoaded(true);
		});
		// Клавиша сбора: поменять её расширение не может — только страница Chrome (27j).
		const readShortcut = () =>
			void browser.commands.getAll().then((all) => {
				setShortcut(
					all.find((command) => command.name === COLLECT_COMMAND)?.shortcut ??
						"",
				);
			});
		readShortcut();
		window.addEventListener("focus", readShortcut);
		return () => window.removeEventListener("focus", readShortcut);
	}, []);

	/** Значение — сразу в состояние и в настройки. */
	const put =
		<T,>(key: string, set: (value: T) => void) =>
		(value: T) => {
			set(value);
			void store.set(key, value);
		};

	return (
		<div class="settings" data-testid="settings">
			<LanguageRow />

			<h2 class="section">{t("Translation", "Перевод")}</h2>
			<fieldset class="group" disabled={!loaded}>
				{PROVIDERS().map((p) => (
					<label class="row pick" key={p.id}>
						<input
							type="radio"
							name="provider"
							value={p.id}
							data-testid={`provider-${p.id}`}
							checked={provider === p.id}
							onChange={() => put(PROVIDER_KEY, setProvider)(p.id)}
						/>
						<img class="provider-icon" src={p.icon} alt="" />
						<span class="pick-text">
							{p.label}
							{p.id === RECOMMENDED_PROVIDER && (
								<span class="badge" data-testid="recommended">
									{t("recommended", "рекомендуем")}
								</span>
							)}
							<small>{p.hint}</small>
						</span>
						<span class="check" aria-hidden="true" />
					</label>
				))}
			</fieldset>
			{provider === "gemini" && (
				<>
					<fieldset class="group" disabled={!loaded}>
						<label class="row">
							<span>{t("Model", "Модель")}</span>
							<select
								data-testid="gemini-model"
								value={model}
								title={MODEL_HINTS()[model]}
								onChange={(e) => {
									const m = e.currentTarget.value;
									if (isGeminiModel(m)) put(GEMINI_MODEL_KEY, setModel)(m);
								}}
							>
								{GEMINI_MODELS.map((m) => (
									<option key={m} value={m}>
										{geminiInfo(m).label}
									</option>
								))}
							</select>
						</label>
						<KeyField
							vendor="Gemini"
							testId="gemini-key"
							placeholder="AIza…"
							saved={saved.gemini}
							onSave={(key) => {
								void store.set(GEMINI_KEY, key);
								setSaved({ ...saved, gemini: true });
							}}
						/>
						<Toggle
							label={t("Free tier", "Бесплатный тариф")}
							testId="gemini-free"
							checked={free}
							onChange={put(GEMINI_FREE_KEY, setFree)}
						/>
					</fieldset>
					{free && (
						<p class="footnote" role="note" data-testid="gemini-warning">
							{t(
								"On the free tier Google uses the subtitle text you send to improve its products.",
								"На бесплатном тарифе Google использует отправленные тексты субтитров для улучшения своих продуктов.",
							)}
						</p>
					)}
				</>
			)}
			{provider === "anthropic" && (
				<fieldset class="group" disabled={!loaded}>
					<KeyField
						vendor="Anthropic"
						testId="anthropic-key"
						placeholder="sk-ant-…"
						saved={saved.anthropic}
						onSave={(key) => {
							void store.set(ANTHROPIC_KEY, key);
							setSaved({ ...saved, anthropic: true });
						}}
					/>
				</fieldset>
			)}
			<div class="group">
				<Toggle
					label={t(
						"Ask before paid translation",
						"Спрашивать перед платным переводом",
					)}
					testId="paid-confirm"
					disabled={!loaded}
					checked={confirm}
					onChange={put(PAID_CONFIRM_KEY, setConfirm)}
				/>
				<Toggle
					label={t(
						"Offer to record audio at the end",
						"Предлагать запись аудио в конце",
					)}
					testId="audio-prompt-setting"
					disabled={!loaded}
					checked={audioPrompt}
					onChange={put(AUDIO_PROMPT_KEY, setAudioPrompt)}
				/>
				<button
					type="button"
					class="row link"
					data-testid="shortcut-row"
					title={t(
						"Chrome lets you change it on its shortcuts page.",
						"Сменить её можно на странице сочетаний клавиш Chrome.",
					)}
					onClick={() =>
						void browser.tabs.create({
							url: "chrome://extensions/shortcuts",
						})
					}
				>
					<span>{t("Record shortcut", "Клавиша записи")}</span>
					<span class="value" data-testid="shortcut-value">
						{shortcut || t("Not set", "Не назначена")}
						<span class="disclosure" aria-hidden="true">
							›
						</span>
					</span>
				</button>
			</div>

			<h2 class="section">{t("Subtitles", "Субтитры")}</h2>
			<fieldset class="group" disabled={!loaded}>
				<div class="row">
					<span>{t("Translation", "Перевод")}</span>
					<div class="seg" role="radiogroup">
						{DISPLAYS().map((d) => (
							<label key={d.id} title={d.hint}>
								<input
									type="radio"
									name="display"
									value={d.id}
									data-testid={`display-${d.id}`}
									checked={display === d.id}
									onChange={() => put(DISPLAY_KEY, setDisplay)(d.id)}
								/>
								<span>{d.label}</span>
							</label>
						))}
					</div>
				</div>
				<Toggle
					label={t("Pause on hover", "Пауза при наведении")}
					testId="hover-pause"
					checked={hoverPause}
					onChange={put(HOVER_PAUSE_KEY, setHoverPause)}
				/>
				<Toggle
					label={t("Highlight words from Words", "Подсветка слов из Words")}
					testId="known-highlight"
					checked={knownHighlight}
					onChange={put(KNOWN_HIGHLIGHT_KEY, setKnownHighlight)}
				/>
			</fieldset>
			<p class="footnote">
				{t(
					"Right-click the subtitles to change their size, font and color; drag to move.",
					"ПКМ по субтитрам — размер, шрифт и цвет; перетащите, чтобы сдвинуть.",
				)}
			</p>
		</div>
	);
}
