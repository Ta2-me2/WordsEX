// Полноэкранный режим (F2): показывается только содержимое fullscreenElement,
// поэтому host переезжает в него и возвращается в плеер при выходе.
// Контейнер — функцией: Netflix строит плеер заново для другого фильма (живая проверка 5a).
// Возвращает «перестать следить».
export function followFullscreen(
	host: HTMLElement,
	containerOf: () => HTMLElement,
): () => void {
	const onChange = () => {
		const container = containerOf();
		const full = document.fullscreenElement;
		if (!full) {
			if (host.parentElement !== container) container.append(host);
		} else if (!full.contains(host)) {
			// В <video> дети не рисуются: берём контейнер плеера.
			(full instanceof HTMLVideoElement ? container : full).append(host);
		}
	};
	document.addEventListener("fullscreenchange", onChange);
	return () => document.removeEventListener("fullscreenchange", onChange);
}
