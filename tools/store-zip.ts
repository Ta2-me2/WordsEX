/**
 * `npm run zip:store [-- --with-key]` — архив для Chrome Web Store (этап 31, DECISIONS п. 302).
 *
 * Сборка `WXT_STORE=1` в `.output/chrome-mv3-store`: без `manifest.key` (магазин его не принимает).
 * Перед записью — `checkStorePackage`; есть замечания — архива нет, код выхода 1.
 * `--with-key` кладёт закрытый ключ `~/.words-ex/key.pem` в корень архива как `key.pem` — только
 * для первой загрузки: по нему магазин оставляет ID `lmnfdianmjjpnibeccgjmfamhmhgeedj`. Ключ
 * сверяется с `MANIFEST_KEY`; такой архив не выкладывать никуда, кроме магазина.
 */
import { spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { zipSync } from "fflate";
import { EXTENSION_ID, MANIFEST_KEY } from "./extension-id.ts";
import { checkStorePackage } from "./store-check.ts";

const OUT_DIR = ".output/chrome-mv3-store";
const KEY_PATH = join(homedir(), ".words-ex", "key.pem");

function readTree(root: string): Map<string, Uint8Array> {
	const files = new Map<string, Uint8Array>();
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (name !== ".DS_Store")
				files.set(relative(root, path), readFileSync(path));
		}
	};
	walk(root);
	return files;
}

/** Публичная часть закрытого ключа — та же строка, что `MANIFEST_KEY` (DER SPKI, base64). */
export function publicKeyOf(pem: string): string {
	return createPublicKey(pem)
		.export({ type: "spki", format: "der" })
		.toString("base64");
}

/**
 * Ключ для магазина — PKCS#8 (`BEGIN PRIVATE KEY`), как его пишет сам Chrome при упаковке.
 * PKCS#1 (`BEGIN RSA PRIVATE KEY`, от `openssl genrsa`) магазин не читает: «Can not process the
 * key.pem file» (21.12.2026). Файл в `~/.words-ex` не меняем — переводим при сборке.
 */
export function storeKeyPem(pem: string): string {
	return createPrivateKey(pem)
		.export({ type: "pkcs8", format: "pem" })
		.toString();
}

if (import.meta.main) {
	const withKey = process.argv.includes("--with-key");
	const build = spawnSync("npx", ["wxt", "build"], {
		stdio: "inherit",
		env: { ...process.env, WXT_STORE: "1", WXT_E2E: "" },
	});
	if (build.status !== 0) process.exit(build.status ?? 1);

	const files = readTree(OUT_DIR);
	const problems = checkStorePackage(files);
	if (withKey) {
		if (!existsSync(KEY_PATH)) problems.push(`нет ключа ${KEY_PATH}`);
		else {
			const pem = storeKeyPem(readFileSync(KEY_PATH, "utf8"));
			if (publicKeyOf(pem) !== MANIFEST_KEY)
				problems.push(`${KEY_PATH} не от ID ${EXTENSION_ID}`);
			else files.set("key.pem", new TextEncoder().encode(pem));
		}
	}
	if (problems.length) {
		for (const p of problems) console.error(`  ✗ ${p}`);
		process.exit(1);
	}

	const manifest = JSON.parse(
		new TextDecoder().decode(files.get("manifest.json")),
	);
	const zip = zipSync(
		Object.fromEntries(
			[...files].map(([path, bytes]) => [
				path,
				// Словари уже сжаты gzip — второй раз не жмём.
				[bytes, { level: path.endsWith(".gz") ? 0 : 9 }],
			]),
		),
	);
	const name = `.output/words-ex-${manifest.version}-store${withKey ? "-with-key" : ""}.zip`;
	writeFileSync(name, zip);
	console.log(
		`${name}: ${files.size} файлов, ${(zip.length / 2 ** 20).toFixed(1)} МБ${withKey ? " — с key.pem, только для первой загрузки в магазин" : ""}`,
	);
}
