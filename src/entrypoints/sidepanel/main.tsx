import { render } from "preact";
import { extensionSettings, onSettingsChange } from "../../adapters/settings";
import { loadUiStrings } from "../../adapters/ui-strings";
import {
	followUiLang,
	LEARNING_KEY,
	loadLearning,
	loadMeanings,
	MEANINGS_KEY,
} from "../../core/i18n";
import { App } from "./App";
import "./style.css";

loadMeanings(extensionSettings(), (cb) => onSettingsChange([MEANINGS_KEY], cb));
loadLearning(extensionSettings(), (cb) => onSettingsChange([LEARNING_KEY], cb));

// Первая отрисовка — на своём языке: ждём каталог (локальный файл, миллисекунды).
const ready = loadUiStrings("page");
// Справа налево для ar и he (30b): вся панель, вместе с листами.
followUiLang(document.documentElement);
const root = document.getElementById("app");
if (root) void ready.finally(() => render(<App />, root));
