// npm run bridge:fake — поставить поддельного посредника для `npm run dev`.
//   --remove     убрать файл-разрешение
//   --words N    перезаписать snapshot.json синтетикой на N записей
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { installFakeBridge, removeFakeBridge } from "./install.ts";
import { smallSnapshot, syntheticSnapshot } from "./snapshot.ts";

const manifestDir = resolve(".chrome-profile/NativeMessagingHosts");
const dataDir = join(homedir(), ".words-ex/fake-bridge");
const args = process.argv.slice(2);

if (args.includes("--remove")) {
	removeFakeBridge(manifestDir);
	console.info(`Файл-разрешение убран из ${manifestDir}`);
} else {
	const paths = installFakeBridge({ manifestDir, dataDir });
	const snapshot = join(dataDir, "snapshot.json");
	const words = args[args.indexOf("--words") + 1];
	if (args.includes("--words") && Number(words) > 0)
		writeFileSync(snapshot, JSON.stringify(syntheticSnapshot(Number(words))));
	else if (!existsSync(snapshot))
		writeFileSync(snapshot, JSON.stringify(smallSnapshot()));
	console.info(`Файл-разрешение: ${paths.manifest}`);
	console.info(`Посредник: ${paths.wrapper}`);
	console.info(`Данные (snapshot.json, Inbox/, log.jsonl): ${dataDir}`);
}
