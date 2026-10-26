// Полноэкранный режим (F2): показывается только содержимое fullscreenElement,
// поэтому host переезжает в него и возвращается в плеер при выходе.
export function followFullscreen(host: HTMLElement, container: HTMLElement) {
	document.addEventListener("fullscreenchange", () => {
		const full = document.fullscreenElement;
		if (!full) {
			if (host.parentElement !== container) container.append(host);
		} else if (!full.contains(host)) {
			// В <video> дети не рисуются: берём контейнер плеера.
			(full instanceof HTMLVideoElement ? container : full).append(host);
		}
	});
}
