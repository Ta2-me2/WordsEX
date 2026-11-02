import { browser } from "#imports";
import type { WordsFile } from "../../core/export";

// Скачивание файла через `chrome.downloads` (F9, F11). Звать из документа (панель):
// у service worker нет `URL.createObjectURL`.

interface Delta {
	id: number;
	state?: { current?: string };
	error?: { current?: string };
}

/** Узкий интерфейс `chrome.downloads`: в тестах его подменяют. */
export interface Downloads {
	download(options: {
		url: string;
		filename: string;
		saveAs: boolean;
	}): Promise<number>;
	search(query: { id: number }): Promise<{ state?: string; error?: string }[]>;
	onChanged: {
		addListener(cb: (delta: Delta) => void): void;
		removeListener(cb: (delta: Delta) => void): void;
	};
}

/** Ждёт конца загрузки: `complete` — молча, `interrupted` — исключение с причиной. */
function finished(downloads: Downloads, id: number): Promise<void> {
	return new Promise((resolve, reject) => {
		let done = false;
		const settle = (state?: string, error?: string) => {
			if (done || (state !== "complete" && state !== "interrupted")) return;
			done = true;
			downloads.onChanged.removeListener(changed);
			if (state === "complete") resolve();
			else reject(new Error(error ?? "скачивание прервано"));
		};
		const changed = (delta: Delta) => {
			if (delta.id === id) settle(delta.state?.current, delta.error?.current);
		};
		// Сначала подписка, потом проверка: загрузка могла кончиться раньше неё.
		downloads.onChanged.addListener(changed);
		downloads.search({ id }).then(([item]) => {
			settle(item?.state, item?.error);
		}, reject);
	});
}

/** Сохраняет файл в «Загрузки». Возвращается, когда файл на диске; сбой — исключение. */
export async function saveFile(
	file: WordsFile,
	downloads: Downloads = browser.downloads as unknown as Downloads,
): Promise<void> {
	// `slice`: Blob ждёт `Uint8Array<ArrayBuffer>`.
	const url = URL.createObjectURL(
		new Blob([file.bytes.slice()], { type: "application/octet-stream" }),
	);
	try {
		const id = await downloads.download({
			url,
			filename: file.name,
			saveAs: false,
		});
		await finished(downloads, id);
	} finally {
		URL.revokeObjectURL(url);
	}
}
