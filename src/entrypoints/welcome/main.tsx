import { effect } from "@preact/signals";
import { render } from "preact";
import { extensionSettings, onSettingsChange } from "../../adapters/settings";
import { fetchCatalog, loadUiStrings } from "../../adapters/ui-strings";
import {
	followUiLang,
	hasCatalog,
	loadMeanings,
	MEANINGS_KEY,
	meaningsLang,
	registerCatalog,
} from "../../core/i18n";
import { App } from "./App";
import "./style.css";

loadMeanings(extensionSettings(), (cb) => onSettingsChange([MEANINGS_KEY], cb));
// Учебный перевод — строки каталога на языке перевода: у тех, кто открыл знакомство из «About», он
// бывает не тем, что язык интерфейса.
effect(() => {
	const lang = meaningsLang.value;
	if (hasCatalog(lang)) return;
	fetchCatalog(lang).then(
		(catalog) => registerCatalog(lang, catalog),
		(error: unknown) =>
			console.warn(`[Words EX] каталог ${lang} не загрузился`, error),
	);
});

const ready = loadUiStrings("page");
followUiLang(document.documentElement);
const root = document.getElementById("app");
if (root) void ready.finally(() => render(<App />, root));
