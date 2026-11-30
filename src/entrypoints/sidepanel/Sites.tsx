import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	AUTO_FIND_KEY,
	EXCLUDED_KEY,
} from "../../adapters/platforms/web/messages";
import {
	EXCLUDED_DEFAULT,
	excludedInput,
	hostList,
} from "../../adapters/platforms/web/sites";
import { t } from "../../core/i18n";
import { Fold } from "./Fold";
import { Toggle } from "./Settings";
import { ALL_SITES, useSites } from "./sites-state";

const NOT_GRANTED = () => t("Permission not granted", "Право не выдано");

/** Правка списка исключений по свежему значению: его же меняет фон. */
async function editExcluded(edit: (list: string[]) => string[]) {
	const stored = (await browser.storage.local.get(EXCLUDED_KEY))[EXCLUDED_KEY];
	await browser.storage.local.set({
		[EXCLUDED_KEY]: edit(hostList(stored, EXCLUDED_DEFAULT)),
	});
}

/** «Sites» (F15, Л8): поиск плееров на всех сайтах и сайты-исключения. */
export function Sites() {
	const state = useSites();
	const on = Boolean(state?.auto && state.granted);
	// Тумблер идёт впереди хранилища: пока открыто окно права, он уже включён.
	const [shown, setShown] = useState(on);
	useEffect(() => setShown(on), [on]);
	const [error, setError] = useState("");
	const [input, setInput] = useState("");
	const [invalid, setInvalid] = useState(false);

	const toggle = async (checked: boolean) => {
		// Право просим первой строкой, до любого `await`: иначе пропадёт жест пользователя.
		const asked = checked ? browser.permissions.request(ALL_SITES) : null;
		setShown(checked);
		setError("");
		const granted = (await asked?.catch(() => false)) ?? true;
		if (!granted) {
			setShown(false);
			setError(NOT_GRANTED());
			return;
		}
		await browser.storage.local.set({ [AUTO_FIND_KEY]: checked });
	};

	const add = async () => {
		const host = excludedInput(input);
		setInvalid(host === null);
		if (host === null) return;
		setInput("");
		await editExcluded((list) =>
			list.includes(host) ? list : [...list, host],
		);
	};

	return (
		<>
			<h2 class="section">{t("Sites", "Сайты")}</h2>
			<fieldset class="group" disabled={!state}>
				<Toggle
					label={t("Find players on all sites", "Искать плееры на всех сайтах")}
					testId="auto-find"
					checked={shown}
					onChange={(checked) => void toggle(checked)}
				/>
			</fieldset>
			{error && (
				<p class="footnote warning-text" role="alert" data-testid="auto-error">
					{error}
				</p>
			)}
			<p class="footnote">
				{t(
					"Words EX looks only for a video player. It reads nothing else and sends nothing anywhere until you turn it on.",
					"Words EX ищет только видеоплеер. Пока вы его не включите, он больше ничего не читает и никуда ничего не отправляет.",
				)}
			</p>
			<Fold
				id="excluded"
				testId="excluded"
				title={t("Excluded sites", "Исключения")}
				count={state?.excluded.length ?? 0}
			>
				<fieldset class="group" disabled={!state}>
					<form
						class="row"
						onSubmit={(e) => {
							e.preventDefault();
							void add();
						}}
					>
						<div class="key-field">
							<input
								type="text"
								class="key"
								autocomplete="off"
								spellcheck={false}
								data-testid="excluded-input"
								aria-label={t("Site to exclude", "Сайт для исключения")}
								aria-invalid={invalid}
								placeholder="example.com"
								value={input}
								onInput={(e) => {
									setInput(e.currentTarget.value);
									setInvalid(false);
								}}
							/>
							<button type="submit" data-testid="excluded-add">
								{t("Add", "Добавить")}
							</button>
						</div>
					</form>
					{state?.excluded.map((host) => (
						<div class="row" key={host} data-testid="excluded-item">
							<span class="site-host">{host}</span>
							<button
								type="button"
								class="remove"
								aria-label={t(`Remove ${host}`, `Убрать ${host}`)}
								onClick={() =>
									void editExcluded((list) => list.filter((h) => h !== host))
								}
							>
								×
							</button>
						</div>
					))}
				</fieldset>
				{invalid && (
					<p
						class="footnote warning-text"
						role="alert"
						data-testid="excluded-error"
					>
						{t(
							"Enter a site address. YouTube and Netflix are never searched anyway.",
							"Введите адрес сайта. YouTube и Netflix и так не просматриваются.",
						)}
					</p>
				)}
			</Fold>
		</>
	);
}

/** Первый запуск без права (Л8): пустая панель предлагает искать плееры на всех сайтах. */
export function AutoFindAsk() {
	const state = useSites();
	const [error, setError] = useState("");
	if (!state || state.granted || !state.auto) return null;
	const ask = async () => {
		// Право просим первой строкой, до любого `await`: иначе пропадёт жест пользователя.
		const asked = browser.permissions.request(ALL_SITES);
		setError("");
		if (!(await asked.catch(() => false))) setError(NOT_GRANTED());
	};
	return (
		<div class="web-site">
			<p class="empty">
				{t(
					"Let Words EX find players by itself",
					"Пусть Words EX сам находит плееры",
				)}
			</p>
			<button
				type="button"
				data-testid="auto-find-ask"
				onClick={() => void ask()}
			>
				{t("Allow", "Разрешить")}
			</button>
			{error && (
				<p class="error" data-testid="auto-find-ask-error">
					{error}
				</p>
			)}
		</div>
	);
}
