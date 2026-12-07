import { strToU8, type Zippable, zipSync } from "fflate";
import * as v from "valibot";
import { timeCode } from "../../core/collection";
import type { ExportPack, WordsFile } from "../../core/export";
import { langName } from "../../core/languages";
import type { WordsSink } from "../../core/ports";
import {
	deckPath,
	episodeCode,
	fileBase,
	type VideoMeta,
} from "../../core/video";
import { youtubeUrlAt } from "../platforms/video-url";
import {
	type AudioClip,
	type Deck,
	type Entry,
	type EntrySource,
	type Manifest,
	manifestSchema,
} from "./wordspack-schema";

// Писатель `.wordspack` (F9): чистая функция из слов и фраз в zip. Без состояния и без браузера,
// кроме `crypto.randomUUID` и `Date.now` по умолчанию.

/** Даты формата — с точностью до секунды, как у самого Words (DECISIONS п. 156). */
const iso = (ms: number) =>
	new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Реплика многострочная (`Cue.text` хранит строки через `\n`), а поле Words — одна строка. */
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Откуда слово: серия и тайм-код, у YouTube ещё ссылка на момент, у любого сайта — ссылка на
 * страницу (Л6, DECISIONS п. 233). Тайм-код — время видео: свой файл бывает сдвинут (п. 232).
 */
function sourceOf(video: VideoMeta, ms: number): EntrySource {
	if (video.platform === "youtube")
		return {
			label: `${video.channel || video.title || video.videoId} · ${timeCode(ms)}`,
			url: youtubeUrlAt(video.videoId, ms),
		};
	const at = timeCode(ms + (video.offsetMs ?? 0));
	const url =
		video.platform === "web" && video.pageUrl ? { url: video.pageUrl } : {};
	const code = episodeCode(video);
	if (video.show && code)
		return { label: `${video.show} ${code} · ${at}`, ...url };
	return { label: `${video.title || video.videoId} · ${at}`, ...url };
}

function readme(
	video: VideoMeta,
	words: number,
	phrases: number,
	files: number,
): string {
	const { parent, name } = deckPath(video);
	return [
		"Это пакет Words EX для приложения Words.",
		"",
		`В нём ${words} слов, ${phrases} фраз и ${files} аудиофайлов.`,
		`Серия: ${parent ? `${parent} › ${name}` : name}.`,
		"",
		"Как открыть: в Words выберите Add Words, затем From Words и этот файл.",
		"",
		"Если слово уже есть в Words:",
		"Words ищет дубли по написанию во всём профиле, во всех колодах. Такое слово останется в своей колоде и в колоду серии не попадёт, его значение и расписание не изменятся. Из пакета дополнится только пустое: пример с переводом, запись и источник.",
		"",
		"Без Words это обычный zip-архив:",
		"  words.json  слова и колоды в JSON",
		"  Media/      аудио",
	].join("\n");
}

export function createWordspackSink(deps: {
	/** Только версия: «Words EX x.y.z» собирает писатель. */
	version: string;
	now?: () => number;
	newId?: () => string;
}): WordsSink {
	const now = deps.now ?? Date.now;
	const newId = deps.newId ?? (() => crypto.randomUUID());

	return {
		write(pack: ExportPack): WordsFile {
			const { video } = pack;
			if (!pack.words.length && !pack.phrases.length)
				throw new Error("Нечего экспортировать");

			const stamp = now();
			const at = iso(stamp);
			const profileID = newId();

			// Колоды: родитель, слова, на слух. Дочерняя — только если в ней что-то будет.
			const plain = deckPath(video);
			const hear = deckPath(video, true);
			const decks: Deck[] = [];
			const deck = (name: string, parentID?: string): string => {
				const id = newId();
				decks.push({
					id,
					profileID,
					name,
					...(parentID && { parentID }),
					createdAt: at,
				});
				return id;
			};
			const parentID = plain.parent ? deck(plain.parent) : undefined;
			const wordsDeck = pack.words.length
				? deck(plain.name, parentID)
				: undefined;
			const hearDeck = pack.phrases.length
				? deck(hear.name, parentID)
				: undefined;

			// Клипы: один `audioKey` — один файл, а `AudioClip` на каждую запись свой.
			const media: Zippable = {};
			const paths = new Map<string, string>();
			const clipOf = (audioKey?: string): AudioClip | undefined => {
				const clip = audioKey ? pack.clips.get(audioKey) : undefined;
				if (!audioKey || !clip) return undefined;
				let file = paths.get(audioKey);
				if (!file) {
					file = `Media/${newId()}.${clip.ext}`;
					paths.set(audioKey, file);
					// Звук уже сжат, deflate только увеличит его.
					media[file] = [clip.bytes, { level: 0 }];
				}
				return {
					id: newId(),
					file,
					source: "imported",
					addedAt: at,
					...(clip.seconds !== undefined && { seconds: clip.seconds }),
				};
			};

			const byTime = <T extends { startMs: number }>(list: readonly T[]) =>
				[...list].sort((a, b) => a.startMs - b.startMs);

			const entries: Entry[] = [];
			for (const word of byTime(pack.words)) {
				const exampleAudio = clipOf(word.audioKey);
				entries.push({
					id: newId(),
					profileID,
					...(wordsDeck && { deckID: wordsDeck }),
					term: flat(word.term),
					meaning: word.meaning,
					transcription: word.ipa ?? "",
					example: flat(word.example),
					exampleTranslation: flat(word.exampleTranslation ?? ""),
					note: word.generalMeanings.join(", "),
					...(exampleAudio && { exampleAudio }),
					source: sourceOf(video, word.startMs),
					createdAt: iso(word.createdAt),
					updatedAt: iso(word.createdAt),
				});
			}
			for (const phrase of byTime(pack.phrases)) {
				const audio = clipOf(phrase.audioKey);
				entries.push({
					id: newId(),
					profileID,
					...(hearDeck && { deckID: hearDeck }),
					term: flat(phrase.text),
					meaning: phrase.translation,
					transcription: "",
					example: "",
					exampleTranslation: "",
					note: "",
					...(audio && { audio }),
					kind: "phrase",
					source: sourceOf(video, phrase.startMs),
					createdAt: iso(phrase.firstAt),
					updatedAt: iso(phrase.firstAt),
				});
			}

			const manifest: Manifest = {
				format: 1,
				createdAt: at,
				createdBy: `Words EX ${deps.version}`,
				includesProgress: false,
				profiles: [
					{
						id: profileID,
						// Имя нового профиля в Words — изучаемый язык по-английски: German (Я7a).
						name: langName(pack.learningCode ?? "en", "en"),
						learningCode: pack.learningCode ?? "en",
						nativeCode: pack.nativeCode ?? "ru",
					},
				],
				decks,
				entries,
				reviews: [],
			};
			// Words не называет сломанное поле, Valibot называет. В файл идёт исходный объект.
			v.parse(manifestSchema, manifest);

			const bytes = zipSync(
				{
					"words.json": strToU8(JSON.stringify(manifest, null, 2)),
					"README.txt": strToU8(
						readme(video, pack.words.length, pack.phrases.length, paths.size),
					),
					...media,
				},
				{ mtime: stamp },
			);
			return { name: `${fileBase(video)}.wordspack`, bytes };
		},
	};
}
