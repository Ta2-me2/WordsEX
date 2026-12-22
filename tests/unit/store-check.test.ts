import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { extensionIdFromKey } from "../../tools/extension-id";
import { checkStorePackage } from "../../tools/store-check";
import { publicKeyOf, storeKeyPem } from "../../tools/store-zip";

const enc = (value: unknown) =>
	new TextEncoder().encode(
		typeof value === "string" ? value : JSON.stringify(value),
	);

const MANIFEST = {
	manifest_version: 3,
	name: "__MSG_extName__",
	description: "__MSG_extDescription__",
	version: "1.0.0",
	default_locale: "en",
	icons: { "128": "icon/128.png" },
};

/** Годный пакет; `patch` меняет файлы, `undefined` — убирает. */
function pack(patch: Record<string, unknown> = {}) {
	const base: Record<string, unknown> = {
		"manifest.json": MANIFEST,
		"icon/128.png": "png",
		"_locales/en/messages.json": {
			extName: { message: "Words EX" },
			extDescription: { message: "Watch shows by ear" },
		},
		"_locales/pt_BR/messages.json": {
			extName: { message: "Words EX" },
			extDescription: { message: "Assista a séries de ouvido" },
		},
		"background.js": "chrome.runtime.onInstalled.addListener(() => {});",
		"sidepanel.html": "<!doctype html>",
	};
	const files = new Map<string, Uint8Array>();
	for (const [path, value] of Object.entries({ ...base, ...patch }))
		if (value !== undefined) files.set(path, enc(value));
	return files;
}

describe("checkStorePackage — пакет для Chrome Web Store (этап 31)", () => {
	it("годный пакет — без замечаний", () => {
		expect(checkStorePackage(pack())).toEqual([]);
	});

	it("поле key в манифесте", () => {
		const problems = checkStorePackage(
			pack({ "manifest.json": { ...MANIFEST, key: "MIIB" } }),
		);
		expect(problems).toEqual([expect.stringContaining("key")]);
	});

	it("папка _locales с кодом, которого нет у Chrome: pt, zh, nb, ka", () => {
		for (const code of ["pt", "zh", "nb", "ka"]) {
			const problems = checkStorePackage(
				pack({
					[`_locales/${code}/messages.json`]: {
						extName: { message: "Words EX" },
					},
				}),
			);
			expect(problems, code).toEqual([
				`_locales/${code} — такого кода нет у Chrome`,
			]);
		}
	});

	it("описание длиннее 132 и название длиннее 75 — у своего языка", () => {
		const problems = checkStorePackage(
			pack({
				"_locales/pt_BR/messages.json": {
					extName: { message: "W".repeat(76) },
					extDescription: { message: "д".repeat(133) },
				},
			}),
		);
		expect(problems).toEqual([
			"pt_BR: название длиннее 75",
			"pt_BR: описание длиннее 132",
		]);
	});

	it("пустой язык берёт название и описание из default_locale", () => {
		expect(
			checkStorePackage(pack({ "_locales/pt_BR/messages.json": {} })),
		).toEqual([]);
	});

	it("dev-страницы и их скрипты", () => {
		const problems = checkStorePackage(
			pack({
				"compare.html": "<!doctype html>",
				"content-scripts/web-probe.js": "1",
				"chunks/dictionary-coverage-Ab12.js": "1",
			}),
		);
		expect(problems).toHaveLength(3);
		expect(problems.join("\n")).toMatch(
			/compare[\s\S]*web-probe[\s\S]*dictionary-coverage/,
		);
	});

	it("eval и new Function в скриптах; слово evaluate и метод .eval( — не в счёт", () => {
		expect(
			checkStorePackage(
				pack({ "a.js": "const f = new Function('x', 'return x');" }),
			),
		).toHaveLength(1);
		expect(checkStorePackage(pack({ "b.js": "eval(code)" }))).toHaveLength(1);
		expect(
			checkStorePackage(pack({ "c.js": "page.evaluate(() => 1); x.eval(y);" })),
		).toEqual([]);
	});

	it("версия, значок, манифест", () => {
		expect(
			checkStorePackage(
				pack({ "manifest.json": { ...MANIFEST, version: "1.0.0-beta" } }),
			),
		).toEqual([expect.stringContaining("версия")]);
		expect(checkStorePackage(pack({ "icon/128.png": undefined }))).toEqual([
			"нет значка 128×128",
		]);
		expect(checkStorePackage(pack({ "manifest.json": undefined }))).toEqual([
			expect.stringContaining("manifest.json"),
		]);
	});
});

describe("publicKeyOf — ключ для первой загрузки", () => {
	it("публичная часть закрытого ключа даёт тот же ID, что Chrome", () => {
		const { privateKey, publicKey } = generateKeyPairSync("rsa", {
			modulusLength: 2048,
		});
		const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
		const der = publicKey
			.export({ type: "spki", format: "der" })
			.toString("base64");
		expect(publicKeyOf(pem)).toBe(der);
		expect(extensionIdFromKey(publicKeyOf(pem))).toMatch(/^[a-p]{32}$/);
	});

	it("ключ для магазина — PKCS#8: из PKCS#1 тот же ключ, другая обёртка", () => {
		const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
		const pkcs1 = privateKey
			.export({ type: "pkcs1", format: "pem" })
			.toString();
		expect(pkcs1).toMatch(/^-----BEGIN RSA PRIVATE KEY-----/);
		const pem = storeKeyPem(pkcs1);
		expect(pem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
		expect(publicKeyOf(pem)).toBe(publicKeyOf(pkcs1));
		expect(storeKeyPem(pem)).toBe(pem);
	});
});
