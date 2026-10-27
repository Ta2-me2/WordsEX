import { useEffect, useState } from "preact/hooks";
import {
	ANTHROPIC_KEY,
	DEFAULT_PROVIDER,
	extensionSettings,
	GEMINI_FREE_KEY,
	GEMINI_KEY,
	GEMINI_MODEL_KEY,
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
import {
	DEFAULT_DISPLAY,
	DISPLAY_KEY,
	HOVER_PAUSE_KEY,
	isDisplay,
	isHoverPause,
} from "../../core/display";
import type { Display } from "../../core/translation";

const PROVIDERS: { id: Provider; label: string; hint: string }[] = [
	{
		id: "chrome",
		label: "Chrome",
		hint: "Без ключа, на устройстве. Только фразы: без идиом и контекста.",
	},
	// Рекомендуемый — первым облачным (этап 12).
	{
		id: "gemini",
		label: "Gemini",
		hint: "Нужен ключ Gemini из Google AI Studio — бесплатно, без карты. Контекст серии, имена, идиомы. Данные бесплатного тарифа Google использует для своих продуктов.",
	},
	{
		id: "anthropic",
		label: "Claude Haiku 5.5",
		hint: "Платно: нужен ключ Anthropic с оплатой. Контекст серии, имена, идиомы; ≈ $0,03–0,06 за серию.",
	},
];

// Способ показа перевода в «всегда» (F2): раньше — в меню кнопки плеера, с этапа 3c — здесь.
const DISPLAYS: { id: Display; label: string; hint: string }[] = [
	{ id: "open", label: "Открыт", hint: "Перевод виден сразу под строкой." },
	{
		id: "blur",
		label: "Размыт",
		hint: "Проступает при наведении мыши или по ↑.",
	},
	{ id: "hidden", label: "Скрыт", hint: "Только по ↑." },
];

// Цена серии ~45 мин — по оценке `estimateCost` на 400–700 реплик.
const MODEL_HINTS: Record<GeminiModel, string> = {
	"gemini-3.5-flash-lite": "≈ $0,05–0,10 за серию",
	"gemini-2.5-flash-lite":
		"≈ $0,01 за серию; новому ключу Google может её не дать",
};

/** Хвост ключа: видно, какой сохранён, а сам ключ на экран не попадает. */
const tail = (key: string) => `…${key.slice(-4)}`;

/** Поле ключа: пустое при сохранении не стирает сохранённый. */
function KeyField(props: {
	vendor: string;
	testId: string;
	placeholder: string;
	saved: string;
	value: string;
	onInput(value: string): void;
}) {
	return (
		<label class="field">
			<span>Ключ {props.vendor}</span>
			<input
				type="password"
				autocomplete="off"
				spellcheck={false}
				data-testid={props.testId}
				placeholder={
					props.saved ? `сохранён ${tail(props.saved)}` : props.placeholder
				}
				value={props.value}
				onInput={(e) => props.onInput(e.currentTarget.value)}
			/>
			<small>
				Хранится только в этом браузере и уходит только в {props.vendor}.
			</small>
		</label>
	);
}

/**
 * «Настройки» (F12): провайдер, модель, ключи, вопрос перед платным переводом и способ показа
 * перевода (этап 3c); остальное — этап 27.
 */
export function Settings() {
	const store = extensionSettings();
	const [provider, setProvider] = useState<Provider>(DEFAULT_PROVIDER);
	const [saved, setSaved] = useState({ anthropic: "", gemini: "" });
	const [anthropicKey, setAnthropicKey] = useState("");
	const [geminiKey, setGeminiKey] = useState("");
	const [model, setModel] = useState<GeminiModel>(DEFAULT_GEMINI_MODEL);
	const [free, setFree] = useState(true);
	const [confirm, setConfirm] = useState(true);
	const [display, setDisplay] = useState<Display>(DEFAULT_DISPLAY);
	const [hoverPause, setHoverPause] = useState(true);
	// До прочтения сохранённого поля неактивны: иначе чтение затрёт то, что успели выбрать.
	const [loaded, setLoaded] = useState(false);
	const [note, setNote] = useState("");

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
			].map((key) => store.get(key)),
		).then(([p, a, g, m, f, c, d, h]) => {
			if (isProvider(p)) setProvider(p);
			setSaved({
				anthropic: typeof a === "string" ? a : "",
				gemini: typeof g === "string" ? g : "",
			});
			if (isGeminiModel(m)) setModel(m);
			setFree(isGeminiFree(f));
			setConfirm(c !== false);
			if (isDisplay(d)) setDisplay(d);
			setHoverPause(isHoverPause(h));
			setLoaded(true);
		});
	}, []);

	const save = async (event: Event) => {
		event.preventDefault();
		const next = {
			anthropic: anthropicKey.trim() || saved.anthropic,
			gemini: geminiKey.trim() || saved.gemini,
		};
		await store.set(PROVIDER_KEY, provider);
		await store.set(PAID_CONFIRM_KEY, confirm);
		await store.set(GEMINI_MODEL_KEY, model);
		await store.set(GEMINI_FREE_KEY, free);
		await store.set(DISPLAY_KEY, display);
		await store.set(HOVER_PAUSE_KEY, hoverPause);
		if (anthropicKey.trim()) await store.set(ANTHROPIC_KEY, next.anthropic);
		if (geminiKey.trim()) await store.set(GEMINI_KEY, next.gemini);
		setSaved(next);
		setAnthropicKey("");
		setGeminiKey("");
		const missing =
			(provider === "anthropic" && !next.anthropic && "Anthropic") ||
			(provider === "gemini" && !next.gemini && "Gemini");
		setNote(
			missing
				? `Сохранено, но без ключа ${missing} переводить не будет.`
				: "Сохранено. Открытые вкладки переключатся сами.",
		);
	};

	return (
		<form onSubmit={save} data-testid="settings">
			<fieldset disabled={!loaded}>
				<legend>Перевод</legend>
				{PROVIDERS.map((p) => (
					<div key={p.id}>
						<label class="option">
							<input
								type="radio"
								name="provider"
								value={p.id}
								data-testid={`provider-${p.id}`}
								checked={provider === p.id}
								onChange={() => setProvider(p.id)}
							/>
							<span>
								{p.label}
								{p.id === RECOMMENDED_PROVIDER && (
									<span class="badge" data-testid="recommended">
										{" "}
										рекомендуем
									</span>
								)}
								<small>{p.hint}</small>
							</span>
						</label>
						{provider === "anthropic" && p.id === "anthropic" && (
							<div class="sub">
								<KeyField
									vendor="Anthropic"
									testId="anthropic-key"
									placeholder="sk-ant-…"
									saved={saved.anthropic}
									value={anthropicKey}
									onInput={setAnthropicKey}
								/>
							</div>
						)}
						{provider === "gemini" && p.id === "gemini" && (
							<div class="sub">
								<label class="field">
									<span>Модель</span>
									<select
										data-testid="gemini-model"
										value={model}
										onChange={(e) => {
											const m = e.currentTarget.value;
											if (isGeminiModel(m)) setModel(m);
										}}
									>
										{GEMINI_MODELS.map((m) => (
											<option key={m} value={m}>
												{geminiInfo(m).label}
											</option>
										))}
									</select>
									<small>{MODEL_HINTS[model]}</small>
								</label>
								<KeyField
									vendor="Gemini"
									testId="gemini-key"
									placeholder="AIza…"
									saved={saved.gemini}
									value={geminiKey}
									onInput={setGeminiKey}
								/>
								<label class="option">
									<input
										type="checkbox"
										data-testid="gemini-free"
										checked={free}
										onChange={(e) => setFree(e.currentTarget.checked)}
									/>
									<span>
										Ключ бесплатного тарифа
										<small>
											Без привязанной оплаты в Google. Words EX не спрашивает о
											цене и переводит по одной пачке: у тарифа лимит запросов в
											минуту.
										</small>
									</span>
								</label>
								{free && (
									<p class="warning" role="note" data-testid="gemini-warning">
										На бесплатном тарифе Google использует отправленные тексты
										субтитров для улучшения своих продуктов.
									</p>
								)}
							</div>
						)}
					</div>
				))}
			</fieldset>
			<label class="option">
				<input
					type="checkbox"
					data-testid="paid-confirm"
					disabled={!loaded}
					checked={confirm}
					onChange={(e) => setConfirm(e.currentTarget.checked)}
				/>
				<span>
					Спрашивать перед платным переводом
					<small>
						На новой серии Words EX покажет цену и спросит: платный перевод или
						бесплатно через Chrome. Без галочки платный переводит сразу.
					</small>
				</span>
			</label>
			<fieldset disabled={!loaded}>
				<legend>Перевод в режиме «всегда»</legend>
				{DISPLAYS.map((d) => (
					<label class="option" key={d.id}>
						<input
							type="radio"
							name="display"
							value={d.id}
							data-testid={`display-${d.id}`}
							checked={display === d.id}
							onChange={() => setDisplay(d.id)}
						/>
						<span>
							{d.label}
							<small>{d.hint}</small>
						</span>
					</label>
				))}
				<label class="option">
					<input
						type="checkbox"
						data-testid="hover-pause"
						checked={hoverPause}
						onChange={(e) => setHoverPause(e.currentTarget.checked)}
					/>
					<span>
						Пауза при наведении на субтитры
						<small>
							Навёл мышь на строку — видео встаёт, увёл — играет дальше. Паузу,
							поставленную вручную, уход мыши не снимает.
						</small>
					</span>
				</label>
				<small>
					В «на слух» перевод всегда скрыт до ↑. Кнопка Words EX в плеере: выкл
					→ «всегда» → «на слух» → выкл, для всех видео. E — включить или
					выключить только это видео, H — сменить режим.
				</small>
			</fieldset>
			<button type="submit" data-testid="save" disabled={!loaded}>
				Сохранить
			</button>
			{note && (
				<p role="status" data-testid="settings-note">
					{note}
				</p>
			)}
			{/* Этап 12: слепое сравнение провайдеров, страницы нет в выпускной сборке. */}
			{import.meta.env.DEV && (
				<p>
					<a href="/compare.html" target="_blank" rel="noopener">
						Сравнение провайдеров
					</a>
				</p>
			)}
		</form>
	);
}
