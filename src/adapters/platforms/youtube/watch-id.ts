/** Видео YouTube по адресу: `/watch?v=…`. Без зависимостей: нужен и MAIN-скрипту. */
export function youtubeVideoId(href: string): string | null {
	const url = new URL(href);
	return url.pathname === "/watch" ? url.searchParams.get("v") : null;
}
