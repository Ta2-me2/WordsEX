import { strFromU8, unzipSync } from "fflate";
import * as v from "valibot";
import { t } from "../../core/i18n";
import type { KnownPack } from "../../core/known";

// Чтение `.wordspack` для импорта известных слов (F10): только words.json, мягкая схема.

export const knownPackSchema = v.object({
	profiles: v.array(
		v.object({
			id: v.string(),
			learningCode: v.string(),
			nativeCode: v.string(),
		}),
	),
	decks: v.optional(
		v.array(v.object({ id: v.string(), name: v.string() })),
		[],
	),
	entries: v.array(
		v.object({
			profileID: v.string(),
			deckID: v.optional(v.string()),
			term: v.string(),
			kind: v.optional(v.string()),
			stage: v.optional(v.string()),
		}),
	),
});

const NOT_PACK = () =>
	t(
		"This isn’t a Words pack: no words.json",
		"Это не пакет Words: нет words.json",
	);

/** Из `.wordspack` — только `words.json`; медиа не распаковываются. */
export function readKnownPack(bytes: Uint8Array): KnownPack {
	let json: Uint8Array | undefined;
	try {
		json = unzipSync(bytes, { filter: (f) => f.name === "words.json" })[
			"words.json"
		];
	} catch {
		throw new Error(NOT_PACK());
	}
	if (!json) throw new Error(NOT_PACK());
	let data: unknown;
	try {
		data = JSON.parse(strFromU8(json));
	} catch {
		throw new Error(
			t(
				"Can’t read the Words pack: words.json",
				"Пакет Words не читается: words.json",
			),
		);
	}
	const result = v.safeParse(knownPackSchema, data);
	if (!result.success)
		throw new Error(
			t(
				`Can’t read the Words pack: ${v.getDotPath(result.issues[0]) ?? "words.json"}`,
				`Пакет Words не читается: ${v.getDotPath(result.issues[0]) ?? "words.json"}`,
			),
		);
	return result.output;
}
