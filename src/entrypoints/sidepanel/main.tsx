import { render } from "preact";
import { extensionSettings, onSettingsChange } from "../../adapters/settings";
import {
	LEARNING_KEY,
	loadLearning,
	loadMeanings,
	loadUiLang,
	MEANINGS_KEY,
	UI_LANG_KEY,
} from "../../core/i18n";
import { App } from "./App";
import "./style.css";

loadUiLang(extensionSettings(), (cb) => onSettingsChange([UI_LANG_KEY], cb));
loadMeanings(extensionSettings(), (cb) => onSettingsChange([MEANINGS_KEY], cb));
loadLearning(extensionSettings(), (cb) => onSettingsChange([LEARNING_KEY], cb));

const root = document.getElementById("app");
if (root) render(<App />, root);
