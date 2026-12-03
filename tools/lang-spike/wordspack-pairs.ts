// Спайк Я0: пакеты других пар для пробы Words. node tools/lang-spike/wordspack-pairs.ts
// Берёт образец `npm run wordspack:sample` (Heat.wordspack) и меняет язык профиля. Потом:
// npm run wordspack:probe -- ".output/wordspack/Heat de-ru.wordspack" …
import { readFile, writeFile } from "node:fs/promises";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const DIR = ".output/wordspack";
const PAIRS = [
	["de", "ru", "German"],
	["es", "en", "Spanish"],
] as const;

const files = unzipSync(await readFile(`${DIR}/Heat.wordspack`));
const manifest = JSON.parse(strFromU8(files["words.json"] as Uint8Array)) as {
	profiles: { name: string; learningCode: string; nativeCode: string }[];
};
for (const [learning, native, name] of PAIRS) {
	for (const profile of manifest.profiles)
		Object.assign(profile, {
			name,
			learningCode: learning,
			nativeCode: native,
		});
	const out = `${DIR}/Heat ${learning}-${native}.wordspack`;
	await writeFile(
		out,
		zipSync({ ...files, "words.json": strToU8(JSON.stringify(manifest)) }),
	);
	console.info(out);
}
