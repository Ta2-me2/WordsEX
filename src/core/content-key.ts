import type { Cue } from "./cues";

// Ключ видео «любого сайта» (F15, DECISIONS п. 210): `web:` + хеш английских реплик. Он не зависит
// от адреса и времени: та же серия с другого зеркала даёт тот же ключ, и перевод берётся из кэша.

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;

/** Текст реплик для хеша: нижний регистр, пробелы и переносы сжаты, пустые реплики пропущены. */
function normalized(cues: readonly Cue[]): string {
	return cues
		.map((cue) => cue.text.toLowerCase().replace(/\s+/g, " ").trim())
		.filter(Boolean)
		.join("\n");
}

/**
 * FNV-1a, 64 бита, по UTF-8 нормализованного текста реплик: 16 hex-символов. Синхронно и без
 * `crypto.subtle`: на http-сайтах его в контент-скрипте нет.
 */
export function contentKey(cues: readonly Cue[]): string {
	let hash = OFFSET;
	for (const byte of new TextEncoder().encode(normalized(cues))) {
		hash ^= BigInt(byte);
		hash = (hash * PRIME) & MASK;
	}
	return hash.toString(16).padStart(16, "0");
}
