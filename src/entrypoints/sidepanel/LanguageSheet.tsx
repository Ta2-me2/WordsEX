import { useEffect, useRef, useState } from "preact/hooks";
import { extensionSettings } from "../../adapters/settings";
import {
	MEANINGS_KEY,
	type MeaningsLang,
	meaningsLang,
	t,
	UI_LANG_KEY,
	type UiLang,
	uiLang,
} from "../../core/i18n";

// Язык (27h): строка в «Настройках» и лист поверх панели, как «Language» в Words — изучаемый
// язык, язык интерфейса и язык значений. Изучаемый пока один: английский.

const NAMES = (): Record<UiLang, string> => ({
	en: t("English", "Английский"),
	ru: t("Russian", "Русский"),
});

// Язык интерфейса — каждый своим именем: его ищут, когда интерфейс на незнакомом языке.
const SELF: Record<UiLang, string> = { en: "English", ru: "Русский" };

/** Всплывающая кнопка macOS: значение и стрелки ⌃⌄, по клику — список с галочкой. */
function PopupButton<T extends string>({
	value,
	options,
	onChange,
	testId,
	label,
}: {
	value: T;
	options: { id: T; label: string }[];
	onChange(value: T): void;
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
				{options.find((o) => o.id === value)?.label}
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
				<div class="popup-list" role="listbox">
					{options.map((o) => (
						<button
							key={o.id}
							type="button"
							role="option"
							aria-selected={o.id === value}
							data-testid={`${testId}-${o.id}`}
							onClick={() => {
								onChange(o.id);
								setOpen(false);
							}}
						>
							<span class="tick">{o.id === value ? "✓" : ""}</span>
							{o.label}
						</button>
					))}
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
	const setUi = (next: UiLang) => {
		uiLang.value = next;
		void extensionSettings().set(UI_LANG_KEY, next);
	};
	const setMeanings = (next: MeaningsLang) => {
		meaningsLang.value = next;
		void extensionSettings().set(MEANINGS_KEY, next);
	};
	const names = NAMES();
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
						<span class="value" data-testid="language-learning">
							{names.en}
						</span>
					</div>
					<div class="row">
						<span>{t("Interface", "Интерфейс")}</span>
						<PopupButton<UiLang>
							label={t("Interface", "Интерфейс")}
							testId="language-ui"
							value={ui}
							options={(["en", "ru"] as const).map((id) => ({
								id,
								label: SELF[id],
							}))}
							onChange={setUi}
						/>
					</div>
					<div class="row">
						<span>{t("Meanings in", "Значения на")}</span>
						<PopupButton<MeaningsLang>
							label={t("Meanings in", "Значения на")}
							testId="language-meanings"
							value={meanings}
							options={(["en", "ru"] as const).map((id) => ({
								id,
								label: names[id],
							}))}
							onChange={setMeanings}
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

/** Строка «Language: English → Russian ›» в «Настройках»; клик — лист. */
export function LanguageRow() {
	const [open, setOpen] = useState(false);
	const names = NAMES();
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
						{names.en} → {names[meaningsLang.value]}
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
