import * as v from "valibot";

// Схема `words.json` формата 1 (F9) по исходникам Words (`Exchange/WordsPackage.swift`, `Model/Entry.swift`).
// Это схема того, что пишет и читает расширение. Обязательность строже, чем у Words: четыре
// строковых поля Entry (`transcription`, `example`, `exampleTranslation`, `note`) Words тоже пишет
// всегда. Лишние ключи (`cards`, `flag`, `association`) проходят: `v.object` их отбрасывает.
// Без любого обязательного поля Words отклоняет весь пакет, не называя его; здесь поле названо.

const uuid = v.pipe(v.string(), v.uuid());
// Секунды без дробной части, как пишет сам Words: на старой macOS миллисекунды не проверялись.
const date = v.pipe(
	v.string(),
	v.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
);

export const audioClipSchema = v.object({
	id: uuid,
	// Должен буквально совпадать с путём в zip, иначе Words молча отбросит клип.
	file: v.pipe(
		v.string(),
		v.regex(/^Media\/[^/]+\.(m4a|mp3|wav|aiff|aac|caf)$/),
	),
	source: v.picklist(["recorded", "imported"]),
	addedAt: date,
	seconds: v.optional(v.number()),
});

export const deckSchema = v.object({
	id: uuid,
	profileID: uuid,
	name: v.string(),
	parentID: v.optional(uuid),
	createdAt: date,
});

export const profileSchema = v.object({
	id: uuid,
	name: v.string(),
	learningCode: v.string(),
	nativeCode: v.string(),
});

/** Откуда слово: подпись и, если есть, адрес. Что открывать, решает Words. */
export const sourceSchema = v.object({
	label: v.string(),
	url: v.optional(v.string()),
});

export const entrySchema = v.object({
	id: uuid,
	profileID: uuid,
	deckID: v.optional(uuid),
	term: v.string(),
	meaning: v.string(),
	transcription: v.string(),
	example: v.string(),
	exampleTranslation: v.string(),
	note: v.string(),
	audio: v.optional(audioClipSchema),
	exampleAudio: v.optional(audioClipSchema),
	// Строка, а не picklist: незнакомое значение из будущего Words не должно ломать чтение.
	kind: v.optional(v.string()),
	source: v.optional(sourceSchema),
	createdAt: date,
	updatedAt: date,
});

export const manifestSchema = v.object({
	format: v.literal(1),
	createdAt: date,
	createdBy: v.string(),
	includesProgress: v.boolean(),
	profiles: v.array(profileSchema),
	decks: v.array(deckSchema),
	entries: v.array(entrySchema),
	reviews: v.array(v.unknown()),
});

export type Manifest = v.InferOutput<typeof manifestSchema>;
export type Entry = v.InferOutput<typeof entrySchema>;
export type Deck = v.InferOutput<typeof deckSchema>;
export type AudioClip = v.InferOutput<typeof audioClipSchema>;
export type EntrySource = v.InferOutput<typeof sourceSchema>;
