import { browser } from "#imports";
import { openWelcome } from "../../adapters/install";
import { DICT_LANGS } from "../../core/dictionary";
import { t, uiLang } from "../../core/i18n";
import { langName } from "../../core/languages";

// «О расширении» (F12, 27k): версия и авторство. Словари попапа — английского и 27 других языков
// (Я5, Я6b) — собраны из английского Wiktionary (SPEC §5 «Словарь»): CC BY-SA и GFDL требуют
// назвать источник и лицензию.

/** Языки словарей по названию: «Arabic, Croatian, Czech…». */
function dictLangs(): string {
	const ui = uiLang.value;
	return DICT_LANGS.map((code) => langName(code, ui))
		.sort(new Intl.Collator(ui).compare)
		.join(", ");
}

const link = (href: string, text: string) => (
	<a href={href} target="_blank" rel="noreferrer">
		{text}
	</a>
);

export function About() {
	const version = browser.runtime.getManifest().version;
	return (
		<section data-testid="about">
			<h2 class="section">{t("About")}</h2>
			<div class="group">
				<div class="row">
					<span>Words EX</span>
					<span class="value" data-testid="about-version">
						{version}
					</span>
				</div>
				<button
					type="button"
					class="row link"
					data-testid="about-welcome"
					onClick={() => void openWelcome()}
				>
					<span>{t("How it works: a short tour")}</span>
					<span class="value">
						<span class="disclosure" aria-hidden="true">
							›
						</span>
					</span>
				</button>
			</div>
			<p class="footnote" data-testid="about-credits">
				{t("Dictionaries: ")}
				{link("https://en.wiktionary.org/", "Wiktionary")}
				{t(
					" (English edition) — English and {count} more languages ({langs})",
					{ count: DICT_LANGS.length, langs: dictLangs() },
				)}
				{t(", via ")}
				{link("https://kaikki.org/", "kaikki.org")}
				{t(" (wiktextract). License: ")}
				{link(
					"https://creativecommons.org/licenses/by-sa/4.0/",
					"CC BY-SA 4.0",
				)}
				{t(" and ")}
				{link("https://www.gnu.org/licenses/fdl-1.3.html", "GFDL")}
				{t(". Icon “cloud off”: ")}
				{link("https://lucide.dev/", "Lucide")} (ISC)
				{t(". Flags: ")}
				{link("https://github.com/lipis/flag-icons", "flag-icons")} (MIT).
			</p>
		</section>
	);
}
