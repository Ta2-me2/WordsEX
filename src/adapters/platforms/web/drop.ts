// Свой файл субтитров перетаскиванием на видео (этап Л5, F15). Слушаем `window` в capture: плеер
// может гасить события у себя. Берём только файлы, брошенные внутрь корня плеера.

const SUBTITLE_NAME = /\.(srt|vtt|ass|ssa)$/i;

export function listenDrop(
	root: () => HTMLElement,
	accept: () => boolean,
	onFile: (file: File) => void,
): void {
	const ours = (event: DragEvent) =>
		accept() &&
		!!event.dataTransfer?.types.includes("Files") &&
		event.target instanceof Node &&
		root().contains(event.target);

	window.addEventListener(
		"dragover",
		(event) => {
			if (!ours(event)) return;
			event.preventDefault();
			if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
		},
		true,
	);
	window.addEventListener(
		"drop",
		(event) => {
			if (!ours(event)) return;
			event.preventDefault();
			event.stopPropagation();
			const files = [...(event.dataTransfer?.files ?? [])];
			const file = files.find((f) => SUBTITLE_NAME.test(f.name)) ?? files[0];
			if (file) onFile(file);
		},
		true,
	);
}
