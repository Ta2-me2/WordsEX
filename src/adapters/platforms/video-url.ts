import { type ReadonlySignal, signal } from "@preact/signals";

const POLL_MS = 500;

/** Видео YouTube по адресу: `/watch?v=…`. */
export function youtubeVideoId(href: string): string | null {
	const url = new URL(href);
	return url.pathname === "/watch" ? url.searchParams.get("v") : null;
}

/** Видео Netflix по адресу: `/watch/81946364`. Автопереход на серию меняет адрес. */
export function netflixVideoId(href: string): string | null {
	return /^\/watch\/(\d+)/.exec(new URL(href).pathname)?.[1] ?? null;
}

/** Ссылка на момент видео (F9): секунды округляются вниз. */
export function youtubeUrlAt(videoId: string, ms: number): string {
	return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(ms / 1000)}s`;
}

/**
 * Какое видео открыто — по адресу страницы (этап 3c): по нему держится включение только этого
 * видео. Адрес SPA меняется без событий для контент-скрипта, поэтому опрашиваем.
 */
export function watchVideoId(
	parse: (href: string) => string | null,
): ReadonlySignal<string | null> {
	const id = signal(parse(location.href));
	const check = () => {
		id.value = parse(location.href);
	};
	setInterval(check, POLL_MS);
	window.addEventListener("popstate", check);
	return id;
}
