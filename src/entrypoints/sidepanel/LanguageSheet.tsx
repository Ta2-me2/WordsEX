import { useEffect, useRef, useState } from "preact/hooks";
import { extensionSettings } from "../../adapters/settings";
import { FLAG_COUNTRY, flagPath } from "../../core/flags";
import {
	hasCatalog,
	LEARNING_KEY,
	learningLangs,
	MEANINGS_KEY,
	meaningsLang,
	t,
	UI_LANG_KEY,
	UI_LANGS,
	type UiLang,
	uiLang,
} from "../../core/i18n";
import {
	arrowOf,
	isLangCode,
	LANG_CODES,
	type LangCode,
	langName,
	MEANINGS_READY,
	selfName,
	sortedCodes,
} from "../../core/languages";

// Язык (27h, Я1): строка в «Настройках» и лист поверх панели, как «Language» в Words — изучаемые
// языки (несколько из 31), язык интерфейса и язык значений.

/** Изучаемые через запятую, в порядке названий. */
const learningText = (codes: readonly LangCode[], ui: UiLang) =>
	sortedCodes(ui)
		.filter((code) => codes.includes(code))
		.map((code) => langName(code, ui))
		.join(", ");

/** Флаг языка (30b): картинка из `public/flags`, подпись — у текста рядом. */
export function Flag({ code }: { code: LangCode }) {
	return (
		<img
			class="flag"
			src={flagPath(code)}
			alt=""
			data-flag={FLAG_COUNTRY[code]}
		/>
	);
}

/**
 * Всплывающая кнопка macOS: значение и стрелки ⌃⌄, по клику — список с галочкой. `keepOpen` —
 * список с несколькими галочками: клик ставит или снимает свою и список не закрывает. `flag` у
 * пункта — флаг его языка (30b); `flags` — флаги выбранного у закрытой кнопки.
 */
export function PopupButton<T extends string>({
	text,
	options,
	selected,
	disabled,
	onPick,
	keepOpen = false,
	testId,
	label,
	flags = [],
}: {
	text: string;
	options: { id: T; label: string; flag?: LangCode }[];
	selected(id: T): boolean;
	disabled?: (id: T) => boolean;
	onPick(id: T): void;
	keepOpen?: boolean;
	testId: string;
	label: string;
	flags?: readonly LangCode[];
}) {
	const [open, setOpen] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const outside = (e: Event) => {
			if (ref.current && !e.composedPath().includes(ref.current))
				setOpen(false);
		};
		window.addEventListener("pointerdown", outside, true);
		return () => window.removeEventListener("pointerdown", outside, true);
	}, [open]);
	return (
		<div class="popup" ref={ref}>
			<button
				type="button"
				class="popup-button"
				data-testid={testId}
				aria-label={label}
				aria-haspopup="listbox"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				{flags.length > 0 && (
					<span class="flags">
						{/* Изучаемых может быть много: три флага, остальное — в тексте. */}
						{flags.slice(0, 3).map((code) => (
							<Flag key={code} code={code} />
						))}
					</span>
				)}
				<span class="popup-text">{text}</span>
				<svg class="chev" viewBox="0 0 9 13" aria-hidden="true">
					<path
						d="M1.5 4.5 4.5 1.5 7.5 4.5M1.5 8.5 4.5 11.5 7.5 8.5"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					/>
				</svg>
			</button>
			{open && (
				<div
					class="popup-list"
					role="listbox"
					aria-multiselectable={keepOpen || undefined}
				>
					{options.map((o) => {
						const off = disabled?.(o.id) ?? false;
						return (
							<button
								key={o.id}
								type="button"
								role="option"
								aria-selected={selected(o.id)}
								aria-disabled={off || undefined}
								data-testid={`${testId}-${o.id}`}
								onClick={() => {
									if (off) return;
									onPick(o.id);
									if (!keepOpen) setOpen(false);
								}}
							>
								<span class="tick">{selected(o.id) ? "✓" : ""}</span>
								{o.flag && <Flag code={o.flag} />}
								<span class="option-text">{o.label}</span>
							</button>
						);
					})}
				</div>
			)}
		</div>
	);
}

/** Лист «Language»: выбор применяется сразу (как вся «Настройки», 09.11.2026); «Done» закрывает. */
function Sheet({ onClose }: { onClose(): void }) {
	useEffect(() => {
		const esc = (e: KeyboardEvent) => {
			if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", esc);
		return () => window.removeEventListener("keydown", esc);
	}, [onClose]);
	const ui = uiLang.value;
	const meanings = meaningsLang.value;
	const learning = learningLangs.value;
	// Каталог ещё не загружен — язык сменит загрузчик, когда каталог придёт (`loadUiStrings`).
	const setUi = (next: UiLang) => {
		if (hasCatalog(next)) uiLang.value = next;
		void extensionSettings().set(UI_LANG_KEY, next);
	};
	const setMeanings = (next: LangCode) => {
		meaningsLang.value = next;
		void extensionSettings().set(MEANINGS_KEY, next);
	};
	// Последний изучаемый не снимается: без него видео не на чем смотреть.
	const toggleLearning = (code: LangCode) => {
		const has = learning.includes(code);
		if (has && learning.length === 1) return;
		const next = LANG_CODES.filter((c) =>
			c === code ? !has : learning.includes(c),
		);
		learningLangs.value = next;
		void extensionSettings().set(LEARNING_KEY, next);
	};
	return (
		<div class="sheet-backdrop" data-testid="language-sheet">
			<div
				class="sheet"
				role="dialog"
				aria-modal="true"
				aria-labelledby="language-title"
			>
				<h2 id="language-title">{t("Language")}</h2>
				<div class="group">
					<div class="row">
						<span>{t("Learning")}</span>
						<PopupButton<LangCode>
							label={t("Learning")}
							testId="language-learning"
							text={learningText(learning, ui)}
							flags={sortedCodes(ui).filter((code) => learning.includes(code))}
							options={sortedCodes(ui).map((id) => ({
								id,
								label: langName(id, ui),
								flag: id,
							}))}
							selected={(id) => learning.includes(id)}
							disabled={(id) => learning.length === 1 && learning[0] === id}
							onPick={toggleLearning}
							keepOpen
						/>
					</div>
					<div class="row">
						<span>{t("Interface")}</span>
						<PopupButton<UiLang>
							label={t("Interface")}
							testId="language-ui"
							text={selfName(ui)}
							flags={isLangCode(ui) ? [ui] : []}
							options={UI_LANGS.map((id) => ({
								id,
								label: selfName(id),
								flag: id,
							}))}
							selected={(id) => id === ui}
							onPick={setUi}
						/>
					</div>
					<div class="row">
						<span>{t("Meanings in")}</span>
						<PopupButton<LangCode>
							label={t("Meanings in")}
							testId="language-meanings"
							text={langName(meanings, ui)}
							flags={[meanings]}
							options={sortedCodes(ui)
								.filter((id) => MEANINGS_READY.includes(id))
								.map((id) => ({ id, label: langName(id, ui), flag: id }))}
							selected={(id) => id === meanings}
							onPick={setMeanings}
						/>
					</div>
				</div>
				{meanings === "en" && (
					<p class="footnote" data-testid="language-en-note">
						{t(
							"Lines are retold in simple English; word meanings and AI answers are in English. Needs a Gemini or Claude key.",
						)}
					</p>
				)}
				{meanings !== "en" && learning.includes(meanings) && (
					<p class="footnote" data-testid="language-simple-note">
						{simpleNote(meanings, ui)}
					</p>
				)}
				<div class="actions">
					<button
						type="button"
						class="primary"
						data-testid="language-done"
						onClick={onClose}
					>
						{t("Done")}
					</button>
				</div>
			</div>
		</div>
	);
}

/**
 * Язык значений совпал с изучаемым (Я4a-2): реплики на нём пересказываются простым языком, а
 * Chrome такую пару не переводит — нужен ключ. Английскому — своя подсказка выше.
 */
function simpleNote(meanings: LangCode, ui: UiLang): string {
	const name = langName(meanings, ui);
	return t(
		"Lines in {name} are retold in simple {name}; word meanings and AI answers are in simple {name}. Needs a Gemini or Claude key.",
		{ name },
	);
}

/** Строка «Language: English, German → Russian ›» в «Настройках»; клик — лист. */
export function LanguageRow() {
	const [open, setOpen] = useState(false);
	const ui = uiLang.value;
	return (
		<>
			<div class="group">
				<button
					type="button"
					class="row link"
					data-testid="language-row"
					onClick={() => setOpen(true)}
				>
					<span>{t("Language")}</span>
					<span class="value">
						{/* Многоточие — только у изучаемых: язык значений виден всегда. */}
						<span class="value-text">
							{learningText(learningLangs.value, ui)}
						</span>
						<span class="value-pair">
							&nbsp;{arrowOf(ui)} {langName(meaningsLang.value, ui)}
						</span>
						<span class="disclosure" aria-hidden="true">
							›
						</span>
					</span>
				</button>
			</div>
			{open && <Sheet onClose={() => setOpen(false)} />}
		</>
	);
}
