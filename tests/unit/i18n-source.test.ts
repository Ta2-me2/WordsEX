import { describe, expect, it } from "vitest";
import { sourceFiles } from "../../tools/i18n";

// Исходники после этапа 30a: интерфейс только через каталог — без пар «английский, русский» и
// без веток «если интерфейс русский».

const files = sourceFiles();

const hits = (pattern: RegExp) =>
	files.flatMap((file) =>
		file.text
			.split("\n")
			.map((line, i) => ({ line, at: `${file.path}:${i + 1}` }))
			.filter(({ line }) => pattern.test(line))
			.map(({ at, line }) => `${at}: ${line.trim()}`),
	);

describe("строки интерфейса только из каталога", () => {
	it("нет t с двумя строками (старое t(en, ru))", () => {
		expect(hits(/(?<![\w$.])t\(\s*"(?:[^"\\]|\\.)*"\s*,\s*["`]/)).toEqual([]);
	});

	it("нет plural со списками форм (старое plural(n, [..], [..]))", () => {
		expect(hits(/(?<![\w$.])plural\([^)]*\[/)).toEqual([]);
	});

	it("нет веток по русскому интерфейсу и зашитых локалей чисел", () => {
		expect(hits(/uiLang\.(value|peek\(\)) [!=]== "(ru|en)"/)).toEqual([]);
		expect(hits(/"ru-RU"|toLocaleString\("en-US"\)/)).toEqual([]);
	});

	it("нет кириллицы в компонентах вне комментариев", () => {
		// Русский — в `public/locales/ru.json`. Dev-пробы (мост, любые сайты) — по-русски, их видит
		// только разработчик. Логи и тексты ошибок в .ts — вне этого теста.
		const dev =
			/\/(BridgeProbe|WebProbe)\.tsx$|\/entrypoints\/(compare|dictionary-coverage)\//;
		const cyrillic = files
			.filter((file) => file.path.endsWith(".tsx") && !dev.test(file.path))
			.flatMap((file) =>
				file.text
					// Блочные комментарии — пустыми строками: номера строк не съезжают.
					.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ""))
					.split("\n")
					.map((line, i) => ({ line, at: `${file.path}:${i + 1}` }))
					.filter(
						({ line }) =>
							!/^\s*\/\//.test(line) &&
							/[а-яё]/i.test(line.replace(/\/\/.*$|\{\/\*.*\*\/\}/g, "")) &&
							!/console\.(info|warn|error|log)/.test(line),
					)
					.map(({ at, line }) => `${at}: ${line.trim()}`),
			);
		expect(cyrillic).toEqual([]);
	});
});
