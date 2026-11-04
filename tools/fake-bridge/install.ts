import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EXTENSION_ID } from "../extension-id.ts";

export const HOST_NAME = "com.words.bridge";

/**
 * Файл-разрешение и обёртка. Браузер запускает посредника с урезанным окружением (без nvm в PATH),
 * поэтому обёртка зовёт `node` по абсолютному пути.
 */
export function installFakeBridge(o: {
	manifestDir: string;
	dataDir: string;
}): {
	manifest: string;
	wrapper: string;
} {
	mkdirSync(o.manifestDir, { recursive: true });
	mkdirSync(o.dataDir, { recursive: true });
	const wrapper = join(o.dataDir, "words-bridge");
	const host = resolve(import.meta.dirname, "host.ts");
	writeFileSync(
		wrapper,
		`#!/bin/sh\nexec "${process.execPath}" "${host}" "${o.dataDir}" "$@"\n`,
	);
	chmodSync(wrapper, 0o755);
	const manifest = join(o.manifestDir, `${HOST_NAME}.json`);
	writeFileSync(
		manifest,
		`${JSON.stringify(
			{
				name: HOST_NAME,
				description: "Words ↔ Words EX (поддельный посредник)",
				path: wrapper,
				type: "stdio",
				allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
			},
			null,
			2,
		)}\n`,
	);
	return { manifest, wrapper };
}

export function removeFakeBridge(manifestDir: string) {
	rmSync(join(manifestDir, `${HOST_NAME}.json`), { force: true });
}
