import { browser } from "#imports";
import { t } from "../../core/i18n";

// «О расширении» (F12, 27k): версия и авторство. Словарь попапа собран из английского Wiktionary
// (SPEC §5 «Словарь»): CC BY-SA и GFDL требуют назвать источник и лицензию.

const link = (href: string, text: string) => (
	<a href={href} target="_blank" rel="noreferrer">
		{text}
	</a>
);

export function About() {
	const version = browser.runtime.getManifest().version;
	return (
		<section data-testid="about">
			<h2 class="section">{t("About", "О расширении")}</h2>
			<div class="group">
				<div class="row">
					<span>Words EX</span>
					<span class="value" data-testid="about-version">
						{version}
					</span>
				</div>
			</div>
			<p class="footnote" data-testid="about-credits">
				{t("Dictionary: ", "Словарь: ")}
				{link("https://en.wiktionary.org/", "Wiktionary")}
				{t(", via ", ", через ")}
				{link("https://kaikki.org/", "kaikki.org")}
				{t(" (wiktextract). License: ", " (wiktextract). Лицензия: ")}
				{link(
					"https://creativecommons.org/licenses/by-sa/4.0/",
					"CC BY-SA 4.0",
				)}
				{t(" and ", " и ")}
				{link("https://www.gnu.org/licenses/fdl-1.3.html", "GFDL")}
				{t(". Icon “cloud off”: ", ". Значок «облако перечёркнуто»: ")}
				{link("https://lucide.dev/", "Lucide")} (ISC).
			</p>
		</section>
	);
}
