import { useEffect, useRef, useState } from "preact/hooks";
import { browser } from "#imports";
import { COLLECT_COMMAND } from "../../adapters/audio/collect";
import { GEMINI_KEY_PAGE } from "../../adapters/gemini-key";
import {
	ANTHROPIC_KEY,
	AUDIO_PROMPT_KEY,
	BRIDGE_KEY,
	CUSTOM_KEY,
	CUSTOM_MODEL_KEY,
	CUSTOM_URL_KEY,
	DEFAULT_PROVIDER,
	extensionSettings,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
	isAudioPrompt,
	isGeminiFree,
	isProvider,
	onSettingsChange,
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
import {
	CUSTOM_PRESETS,
	hostOf,
	listModels,
	type ModelCheck,
	normalizeBase,
	originPattern,
	serviceName,
} from "../../adapters/translators/openai";
import {
	type KeyMark,
	type KeyName,
	markKey,
	SYNCED_KEYS,
} from "../../adapters/words/key-marks";
import { saveApiKey } from "../../adapters/words/key-store";
import { canGetKeys, canSendKeys } from "../../adapters/words/key-sync";
import claudeIcon from "../../assets/providers/claude.png";
import geminiIcon from "../../assets/providers/gemini.png";
import googleIcon from "../../assets/providers/google.png";
import {
	CLEAN_SDH_KEY,
	DEFAULT_DISPLAY,
	DISPLAY_KEY,
	HOVER_PAUSE_KEY,
	isCleanSdh,
	isDisplay,
	isHoverPause,
	isKnownHighlight,
	isPhrasePause,
	KNOWN_HIGHLIGHT_KEY,
	PHRASE_PAUSE_KEY,
} from "../../core/display";
import { t } from "../../core/i18n";
import { Companion } from "../../core/overlay/Companion";
import type { Display } from "../../core/translation";
import { LanguageRow } from "./LanguageSheet";
import { Sites } from "./Sites";

const PROVIDERS = (): {
	id: Provider;
	label: string;
	hint: string;
	/** Нет — компаньон Words (Custom API, 27i-b). */
	icon: string | null;
}[] => [
	{
		id: "chrome",
		label: "Chrome",
		icon: googleIcon,
		hint: t("Free, on device"),
	},
	// Рекомендуемый — первым облачным (этап 12).
	{
		id: "gemini",
		label: "Gemini",
		icon: geminiIcon,
		hint: t("Free key, context and idioms"),
	},
	{
		id: "anthropic",
		label: "Claude Haiku 5.5",
		icon: claudeIcon,
		hint: t("Paid, ≈ $0.03–0.06 per episode"),
	},
	// Свой сервер по протоколу OpenAI (27i): иконка — компаньон Words.
	{
		id: "custom",
		label: "Custom API",
		icon: null,
		hint: t("Any OpenAI-compatible server"),
	},
];

/** Итог «Check connection» в строке под группой Custom API. */
type Check = ModelCheck | { kind: "checking" } | { kind: "denied" } | null;

function checkText(check: Check, base: string | null, model: string): string {
	if (!check) return "";
	switch (check.kind) {
		case "checking":
			return t("Checking…");
		case "ok": {
			const n = check.models.length;
			const missing =
				model && n && !check.models.includes(model)
					? t(" · the model isn't on the server")
					: "";
			return t("Connected · {n} models", { n }) + missing;
		}
		case "bad-key":
			return t("The key didn't work");
		case "no-access":
			return t("The server refused access (403)");
		case "no-answer":
			return t("No answer at this address");
		case "http":
			return t("Server error {status}", { status: check.status });
		case "denied": {
			const host = base ? hostOf(base) : "";
			return t("Access to {host} not granted", { host });
		}
	}
}

/**
 * Текстовое поле Custom API (27i-b): значение видно, в настройки уходит по Enter или уходу из
 * поля. Справа — ✓ или ✕, если задано `valid`.
 */
function TextField(props: {
	label: string;
	testId: string;
	value: string;
	placeholder: string;
	type?: "url" | "text";
	list?: string;
	valid?: boolean;
	invalidHint?: string;
	onSave(value: string): void;
}) {
	const [value, setValue] = useState(props.value);
	// Сохранённое сменилось (пресет, чтение настроек) — показываем его. Только при смене: эффект
	// после монтирования иначе затёр бы то, что уже успели ввести.
	const shown = useRef(props.value);
	useEffect(() => {
		if (shown.current === props.value) return;
		shown.current = props.value;
		setValue(props.value);
	}, [props.value]);
	const commit = () => {
		const next = value.trim();
		if (next === props.value) return;
		// Своё сохранение не возвращаем в поле: к этому времени там может быть уже новый ввод.
		shown.current = next;
		props.onSave(next);
	};
	return (
		<label class="row">
			<span>{props.label}</span>
			<span class="key-field">
				<input
					type={props.type ?? "text"}
					class="key"
					autocomplete="off"
					spellcheck={false}
					data-testid={props.testId}
					list={props.list}
					placeholder={props.placeholder}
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
				{props.valid !== undefined && (
					<span
						class={props.valid ? "key-state ok" : "key-state no"}
						data-testid={`${props.testId}-state`}
						data-valid={props.valid ? "" : undefined}
						title={props.valid ? undefined : props.invalidHint}
					>
						{props.valid ? "✓" : "✕"}
					</span>
				)}
			</span>
		</label>
	);
}

// Способ показа перевода в «всегда» (F2): раньше — в меню кнопки плеера, с этапа 3c — здесь.
const DISPLAYS = (): { id: Display; label: string; hint: string }[] => [
	{
		id: "open",
		label: t("Shown"),
		hint: t("The translation is visible right under the line."),
	},
	{
		id: "blur",
		label: t("Blurred"),
		hint: t("Shows through on mouse hover or with ↑."),
	},
	{
		id: "hidden",
		label: t("Hidden"),
		hint: t("Only with ↑."),
	},
];

// Цена серии ~45 мин — по оценке `estimateCost` на 400–700 реплик.
const MODEL_HINTS = (): Record<GeminiModel, string> => ({
	"gemini-3.5-flash-lite": t("≈ $0.05–0.10 per episode"),
	"gemini-2.5-flash-lite": t(
		"≈ $0.01 per episode; Google may not offer it to a new key",
	),
});

/**
 * Поле ключа (27g): ключ уходит в настройки по Enter или уходу из поля; справа — ✓, если ключ
 * сохранён, ✗ — если нет. Сам ключ на экран не возвращается; пустое поле сохранённый не стирает —
 * для этого «Remove key» (М9).
 */
function KeyField(props: {
	vendor: string;
	testId: string;
	placeholder: string;
	saved: boolean;
	/** Ключ уходит и в Words (27i-c). */
	toWords: boolean;
	onSave(value: string): void;
	onRemove(): void;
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
			<span>{t("API key")}</span>
			<span class="key-field">
				<input
					type="password"
					class="key"
					autocomplete="off"
					spellcheck={false}
					data-testid={props.testId}
					aria-label={t("{vendor} key", { vendor: props.vendor })}
					title={
						props.toWords
							? t(
									"Stored in this browser and in Words; sent only to {vendor}.",
									{ vendor: props.vendor },
								)
							: t("Stored only in this browser and sent only to {vendor}.", {
									vendor: props.vendor,
								})
					}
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
					title={props.saved ? t("Key saved") : t("No key")}
				>
					{props.saved ? "✓" : "✕"}
				</span>
				{props.saved && (
					<button
						type="button"
						class="key-remove"
						data-testid={`${props.testId}-remove`}
						onClick={props.onRemove}
					>
						{t("Remove")}
					</button>
				)}
			</span>
		</label>
	);
}

/** Переключатель macOS: настоящий чекбокс, нарисованный тумблером. */
export function Toggle(props: {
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
	const [saved, setSaved] = useState({
		anthropic: false,
		gemini: false,
		custom: false,
	});
	const [customUrl, setCustomUrl] = useState("");
	const [customModel, setCustomModel] = useState("");
	const [models, setModels] = useState<string[]>([]);
	const [check, setCheck] = useState<Check>(null);
	// Мост умеет принимать ключи (27i-c) или обмен включён в обе стороны (М9): сноска об этом.
	const [keysToWords, setKeysToWords] = useState<"no" | "put" | "both">("no");
	useEffect(() => {
		const read = () =>
			void store
				.get(BRIDGE_KEY)
				.then((v) =>
					setKeysToWords(
						canGetKeys(v) ? "both" : canSendKeys(v) ? "put" : "no",
					),
				);
		read();
		return onSettingsChange([BRIDGE_KEY], read);
	}, []);
	// Ключ пришёл из Words или удалён там (М9), пока панель открыта. Адрес и модель перечитываем
	// только тогда: со своей правкой они могли бы затереть то, что ещё вводят.
	const [customFromWords, setCustomFromWords] = useState(false);
	useEffect(() => {
		const read = async (initial: boolean) => {
			const [a, g, c] = (await Promise.all(
				SYNCED_KEYS.map((name) => store.get(name)),
			)) as unknown[];
			setSaved({
				anthropic: Boolean(a),
				gemini: Boolean(g),
				custom: Boolean(c),
			});
			const mark = (await store.get(markKey(CUSTOM_KEY))) as
				| KeyMark
				| undefined;
			const fromWords = Boolean(mark?.fromWords && !mark.removed);
			setCustomFromWords(fromWords);
			if (initial || !fromWords) return;
			const url = await store.get(CUSTOM_URL_KEY);
			const name = await store.get(CUSTOM_MODEL_KEY);
			if (typeof url === "string") setCustomUrl(url);
			if (typeof name === "string") setCustomModel(name);
			setCheck(null);
		};
		void read(true);
		return onSettingsChange(SYNCED_KEYS.map(markKey), () => void read(false));
	}, []);
	const saveApi = (name: KeyName, slot: keyof typeof saved) => ({
		onSave: (key: string) => {
			void saveApiKey(name, key);
			setSaved((s) => ({ ...s, [slot]: true }));
			if (slot === "custom") setCheck(null);
		},
		onRemove: () => {
			void saveApiKey(name, "");
			setSaved((s) => ({ ...s, [slot]: false }));
			if (slot === "custom") setCheck(null);
		},
	});
	const [model, setModel] = useState<GeminiModel>(DEFAULT_GEMINI_MODEL);
	const [free, setFree] = useState(true);
	const [confirm, setConfirm] = useState(true);
	const [display, setDisplay] = useState<Display>(DEFAULT_DISPLAY);
	const [hoverPause, setHoverPause] = useState(true);
	const [phrasePause, setPhrasePause] = useState(true);
	const [knownHighlight, setKnownHighlight] = useState(true);
	const [cleanSdh, setCleanSdh] = useState(true);
	const [audioPrompt, setAudioPrompt] = useState(true);
	const [shortcut, setShortcut] = useState("");
	// До прочтения сохранённого поля неактивны: иначе чтение затрёт то, что успели выбрать.
	const [loaded, setLoaded] = useState(false);

	useEffect(() => {
		void Promise.all(
			[
				PROVIDER_KEY,
				GEMINI_MODEL_KEY,
				GEMINI_FREE_KEY,
				PAID_CONFIRM_KEY,
				DISPLAY_KEY,
				HOVER_PAUSE_KEY,
				AUDIO_PROMPT_KEY,
				KNOWN_HIGHLIGHT_KEY,
				CUSTOM_URL_KEY,
				CUSTOM_MODEL_KEY,
				CLEAN_SDH_KEY,
				PHRASE_PAUSE_KEY,
			].map((key) => store.get(key)),
		).then(([p, m, f, c, d, h, r, k, cu, cm, sdh, pp]) => {
			setPhrasePause(isPhrasePause(pp));
			setCleanSdh(isCleanSdh(sdh));
			if (typeof cu === "string") setCustomUrl(cu);
			if (typeof cm === "string") setCustomModel(cm);
			setKnownHighlight(isKnownHighlight(k));
			setAudioPrompt(isAudioPrompt(r));
			if (isProvider(p)) setProvider(p);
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

	const customBase = normalizeBase(customUrl);
	// Ключ с адресом пришёл из Words: право на адрес без жеста не спросить (М9).
	const customOrigin = customBase && originPattern(customBase);
	const [granted, setGranted] = useState(true);
	useEffect(() => {
		if (!customOrigin) return setGranted(true);
		const read = () =>
			void browser.permissions
				.contains({ origins: [customOrigin] })
				.then(setGranted, () => setGranted(true));
		read();
		browser.permissions.onAdded.addListener(read);
		return () => browser.permissions.onAdded.removeListener(read);
	}, [customOrigin]);
	const preset =
		CUSTOM_PRESETS.find((p) => normalizeBase(p.address) === customBase)
			?.address ?? "";

	/**
	 * «Check connection» (27i-b): право на адрес просим здесь — у кнопки есть жест, у ухода из поля
	 * нет. Без права фон не достучится до сервера: запрос упадёт как сбой сети.
	 */
	const checkConnection = async () => {
		const base = normalizeBase(customUrl);
		if (!base) return;
		// Жест есть только до первого await.
		const granted = await browser.permissions
			.request({ origins: [originPattern(base)] })
			.catch(() => false);
		if (!granted) return setCheck({ kind: "denied" });
		setCheck({ kind: "checking" });
		const key = await store.get(CUSTOM_KEY);
		const result = await listModels(
			base,
			typeof key === "string" ? key.trim() : "",
		);
		setCheck(result);
		if (result.kind !== "ok") return;
		setModels(result.models);
		const first = result.models[0];
		if (!customModel && first) put(CUSTOM_MODEL_KEY, setCustomModel)(first);
	};

	return (
		<div class="settings" data-testid="settings">
			<LanguageRow />

			<h2 class="section">{t("Translation")}</h2>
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
						{p.icon ? (
							<img class="provider-icon" src={p.icon} alt="" />
						) : (
							<span class="provider-icon">
								<Companion mood="talking" size={20} />
							</span>
						)}
						<span class="pick-text">
							{p.label}
							{p.id === RECOMMENDED_PROVIDER && (
								<span class="badge" data-testid="recommended">
									{t("recommended")}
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
							<span>{t("Model")}</span>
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
							toWords={keysToWords !== "no"}
							{...saveApi(GEMINI_KEY, "gemini")}
						/>
						<Toggle
							label={t("Free tier")}
							testId="gemini-free"
							checked={free}
							onChange={put(GEMINI_FREE_KEY, setFree)}
						/>
					</fieldset>
					{!saved.gemini && (
						<p class="footnote" data-testid="gemini-help">
							<a href={GEMINI_KEY_PAGE} target="_blank" rel="noreferrer">
								{t("Get a free key")} ↗
							</a>{" "}
							{t(
								"Sign in to Google, press {button}, copy the key and paste it here.",
								{ button: "Create API key" },
							)}
						</p>
					)}
					{free && (
						<p class="footnote" role="note" data-testid="gemini-warning">
							{t(
								"On the free tier Google uses the subtitle text you send to improve its products.",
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
						toWords={keysToWords !== "no"}
						{...saveApi(ANTHROPIC_KEY, "anthropic")}
					/>
				</fieldset>
			)}
			{provider === "custom" && (
				<>
					<fieldset class="group" disabled={!loaded}>
						<label class="row">
							<span>{t("Service")}</span>
							<select
								data-testid="custom-service"
								value={preset}
								onChange={(e) => {
									const address = e.currentTarget.value;
									if (!address) return;
									put(CUSTOM_URL_KEY, setCustomUrl)(address);
									setCheck(null);
									setModels([]);
								}}
							>
								{CUSTOM_PRESETS.map((p) => (
									<option key={p.address} value={p.address}>
										{p.name}
									</option>
								))}
								<option value="">{t("Other")}</option>
							</select>
						</label>
						<TextField
							label={t("Address")}
							testId="custom-url"
							type="url"
							placeholder="https://…/v1"
							value={customUrl}
							valid={customBase !== null}
							invalidHint={t("https only; http — only for this Mac")}
							onSave={(value) => {
								put(CUSTOM_URL_KEY, setCustomUrl)(value);
								setCheck(null);
								setModels([]);
							}}
						/>
						<TextField
							label={t("Model")}
							testId="custom-model"
							list="custom-models"
							placeholder="gpt-5-mini"
							value={customModel}
							onSave={put(CUSTOM_MODEL_KEY, setCustomModel)}
						/>
						<datalist id="custom-models">
							{models.map((m) => (
								<option key={m} value={m} />
							))}
						</datalist>
						<KeyField
							vendor={customBase ? serviceName(customBase) : "Custom API"}
							testId="custom-key"
							placeholder="sk-…"
							saved={saved.custom}
							toWords={keysToWords !== "no"}
							{...saveApi(CUSTOM_KEY, "custom")}
						/>
						<button
							type="button"
							class="row link"
							data-testid="custom-check"
							disabled={!customBase || check?.kind === "checking"}
							onClick={() => void checkConnection()}
						>
							<span>{t("Check connection")}</span>
							<span class="value">
								<span class="disclosure" aria-hidden="true">
									›
								</span>
							</span>
						</button>
					</fieldset>
					{check && (
						<p
							class="footnote"
							role="status"
							data-testid="custom-check-result"
							data-kind={check.kind}
						>
							{checkText(check, customBase, customModel)}
						</p>
					)}
					{customFromWords && !granted && !check && (
						<p class="footnote" role="note" data-testid="custom-needs-check">
							{t(
								"The key came from Words. Press Check connection to let Words EX reach this server.",
							)}
						</p>
					)}
					<p class="footnote" role="note">
						{t(
							"Words EX asks before translating an episode: the server's price is unknown.",
						)}
					</p>
				</>
			)}
			{provider !== "chrome" && keysToWords !== "no" && (
				<p class="footnote" role="note" data-testid="keys-to-words">
					{keysToWords === "both"
						? t(
								"Keys are shared with Words: added, changed or removed in one, the same in the other. Neither starts using a key on its own.",
							)
						: t(
								"The key is also saved in Words; Words won't start using it on its own.",
							)}
				</p>
			)}
			<div class="group">
				<Toggle
					label={t("Ask before paid translation")}
					testId="paid-confirm"
					disabled={!loaded}
					checked={confirm}
					onChange={put(PAID_CONFIRM_KEY, setConfirm)}
				/>
				<Toggle
					label={t("Offer to record audio at the end")}
					testId="audio-prompt-setting"
					disabled={!loaded}
					checked={audioPrompt}
					onChange={put(AUDIO_PROMPT_KEY, setAudioPrompt)}
				/>
				<button
					type="button"
					class="row link"
					data-testid="shortcut-row"
					title={t("Chrome lets you change it on its shortcuts page.")}
					onClick={() =>
						void browser.tabs.create({
							url: "chrome://extensions/shortcuts",
						})
					}
				>
					<span>{t("Record shortcut")}</span>
					<span class="value" data-testid="shortcut-value">
						{shortcut || t("Not set")}
						<span class="disclosure" aria-hidden="true">
							›
						</span>
					</span>
				</button>
			</div>

			<Sites />

			<h2 class="section">{t("Subtitles")}</h2>
			<fieldset class="group" disabled={!loaded}>
				<div class="row">
					<span>{t("Translation")}</span>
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
					label={t("Pause on hover")}
					testId="hover-pause"
					checked={hoverPause}
					onChange={put(HOVER_PAUSE_KEY, setHoverPause)}
				/>
				<Toggle
					label={t("Pause after a phrase (← → ↓)")}
					testId="phrase-pause"
					checked={phrasePause}
					onChange={put(PHRASE_PAUSE_KEY, setPhrasePause)}
				/>
				<Toggle
					label={t("Highlight words from Words")}
					testId="known-highlight"
					checked={knownHighlight}
					onChange={put(KNOWN_HIGHLIGHT_KEY, setKnownHighlight)}
				/>
				<Toggle
					label={t("Remove SDH marks")}
					testId="clean-sdh"
					checked={cleanSdh}
					onChange={put(CLEAN_SDH_KEY, setCleanSdh)}
				/>
			</fieldset>
			<p class="footnote">
				{t(
					"Right-click the subtitles to change their size, font and color; drag to move.",
				)}
				<br />
				{t(
					"SDH marks: [music], (laughs), JOEY:. Navigation and translation skip them either way.",
				)}
			</p>
		</div>
	);
}
