import { useEffect, useRef, useState } from "preact/hooks";
import { extensionSettings } from "../../adapters/settings";
import {
	LEARNING_KEY,
	learningLangs,
	MEANINGS_KEY,
	meaningsLang,
	t,
	UI_LANG_KEY,
	type UiLang,
	uiLang,
} from "../../core/i18n";
import {
	answersReady,
	LANG_CODES,
	type LangCode,
	langName,
	MEANINGS_READY,
	sortedCodes,
} from "../../core/languages";

// Язык (27h, Я1): строка в «Настройках» и лист поверх панели, как «Language» в Words — изучаемые
// языки (несколько из 31), язык интерфейса и язык значений.

// Язык интерфейса — каждый своим именем: его ищут, когда интерфейс на незнакомом языке.
const SELF: Record<UiLang, string> = { en: "English", ru: "Русский" };

/** Изучаемые через запятую, в порядке названий. */
const learningText = (codes: readonly LangCode[], ui: UiLang) =>
	sortedCodes(ui)
		.filter((code) => codes.includes(code))
		.map((code) => langName(code, ui))
		.join(", ");

/**
 * Всплывающая кнопка macOS: значение и стрелки ⌃⌄, по клику — список с галочкой. `keepOpen` —
 * список с несколькими галочками: клик ставит или снимает свою и список не закрывает.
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
}: {
	text: string;
	options: { id: T; label: string }[];
	selected(id: T): boolean;
	disabled?: (id: T) => boolean;
	onPick(id: T): void;
	keepOpen?: boolean;
	testId: string;
	label: string;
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
								{o.label}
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
	const setUi = (next: UiLang) => {
		uiLang.value = next;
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
				<h2 id="language-title">{t("Language", "Язык")}</h2>
				<div class="group">
					<div class="row">
						<span>{t("Learning", "Изучаю")}</span>
						<PopupButton<LangCode>
							label={t("Learning", "Изучаю")}
							testId="language-learning"
							text={learningText(learning, ui)}
							options={sortedCodes(ui).map((id) => ({
								id,
								label: langName(id, ui),
							}))}
							selected={(id) => learning.includes(id)}
							disabled={(id) => learning.length === 1 && learning[0] === id}
							onPick={toggleLearning}
							keepOpen
						/>
					</div>
					<div class="row">
						<span>{t("Interface", "Интерфейс")}</span>
						<PopupButton<UiLang>
							label={t("Interface", "Интерфейс")}
							testId="language-ui"
							text={SELF[ui]}
							options={(["en", "ru"] as const).map((id) => ({
								id,
								label: SELF[id],
							}))}
							selected={(id) => id === ui}
							onPick={setUi}
						/>
					</div>
					<div class="row">
						<span>{t("Meanings in", "Значения на")}</span>
						<PopupButton<LangCode>
							label={t("Meanings in", "Значения на")}
							testId="language-meanings"
							text={langName(meanings, ui)}
							options={sortedCodes(ui)
								.filter((id) => MEANINGS_READY.includes(id))
								.map((id) => ({ id, label: langName(id, ui) }))}
							selected={(id) => id === meanings}
							onPick={setMeanings}
						/>
					</div>
				</div>
				{meanings === "en" && (
					<p class="footnote" data-testid="language-en-note">
						{t(
							"Lines are retold in simple English; word meanings and AI answers are in English. Needs a Gemini or Claude key.",
							"Реплики пересказываются простым английским, значения слов и ответы ИИ — по-английски. Нужен ключ Gemini или Claude.",
						)}
					</p>
				)}
				{!answersReady(meanings) && (
					<p class="footnote" data-testid="language-later-note">
						{meaningsNote(meanings, learning, ui)}
					</p>
				)}
				<div class="actions">
					<button
						type="button"
						class="primary"
						data-testid="language-done"
						onClick={onClose}
					>
						{t("Done", "Готово")}
					</button>
				</div>
			</div>
		</div>
	);
}

/**
 * Язык значений не русский и не английский (Я4a-2): значения слов — строкой переводчика, ответы
 * ИИ — позже (Я4b). Совпал с изучаемым — реплики на нём пересказываются простым языком.
 */
function meaningsNote(
	meanings: LangCode,
	learning: readonly LangCode[],
	ui: UiLang,
): string {
	const name = langName(meanings, ui);
	const same = learning.includes(meanings)
		? t(
				` Lines in ${name} are retold in simple ${name} — needs a Gemini or Claude key.`,
				` Реплики на языке «${name}» пересказываются простым языком — нужен ключ Gemini или Claude.`,
			)
		: "";
	return (
		t(
			`Word meanings come from the translator; AI explanations and chat in ${name} will come in a later version.`,
			`Значения слов — от переводчика; объяснения и чат ИИ на языке «${name}» — в следующих версиях.`,
		) + same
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
					<span>{t("Language", "Язык")}</span>
					<span class="value">
						{/* Многоточие — только у изучаемых: язык значений виден всегда. */}
						<span class="value-text">
							{learningText(learningLangs.value, ui)}
						</span>
						<span class="value-pair">
							&nbsp;→ {langName(meaningsLang.value, ui)}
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
