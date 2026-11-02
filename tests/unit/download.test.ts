import { afterEach, describe, expect, it, vi } from "vitest";
import { type Downloads, saveFile } from "../../src/adapters/words/download";

type Listener = Parameters<Downloads["onChanged"]["addListener"]>[0];

const file = {
	name: "Friends S02E05.wordspack",
	bytes: new Uint8Array([1, 2]),
};

/** Подделка `chrome.downloads`: `found` — что вернёт `search`, `fire` — событие загрузки. */
function fake(
	found: { state?: string; error?: string } | undefined = undefined,
) {
	const listeners = new Set<Listener>();
	const downloads = {
		download: vi.fn(async (_options: unknown) => 7),
		search: vi.fn(async () => (found ? [found] : [])),
		onChanged: {
			addListener: (cb: Listener) => void listeners.add(cb),
			removeListener: (cb: Listener) => void listeners.delete(cb),
		},
	};
	const fire = (delta: Parameters<Listener>[0]) => {
		for (const cb of [...listeners]) cb(delta);
	};
	return {
		downloads: downloads as unknown as Downloads,
		spy: downloads,
		fire,
		listeners,
	};
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.restoreAllMocks());

describe("saveFile", () => {
	it("имя файла, без диалога; завершается по complete из onChanged", async () => {
		const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
		const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
		const { downloads, spy, fire, listeners } = fake();
		let done = false;
		const saving = saveFile(file, downloads).then(() => {
			done = true;
		});
		await tick();
		expect(spy.download).toHaveBeenCalledWith({
			url: "blob:x",
			filename: "Friends S02E05.wordspack",
			saveAs: false,
		});
		expect((create.mock.calls.at(0)?.at(0) as Blob | undefined)?.type).toBe(
			"application/octet-stream",
		);
		// Чужая загрузка и промежуточные состояния не завершают.
		fire({ id: 99, state: { current: "complete" } });
		fire({ id: 7, state: { current: "in_progress" } });
		await tick();
		expect(done).toBe(false);
		fire({ id: 7, state: { current: "complete" } });
		await saving;
		expect(done).toBe(true);
		expect(listeners.size).toBe(0);
		expect(revoke).toHaveBeenCalledWith("blob:x");
	});

	it("загрузка кончилась раньше подписки — берём из search", async () => {
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
		vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
		const { downloads, listeners } = fake({ state: "complete" });
		await saveFile(file, downloads);
		expect(listeners.size).toBe(0);
	});

	it("interrupted: исключение с причиной из error", async () => {
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
		vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
		const { downloads, fire, listeners } = fake();
		const saving = saveFile(file, downloads);
		await tick();
		fire({
			id: 7,
			state: { current: "interrupted" },
			error: { current: "FILE_ACCESS_DENIED" },
		});
		await expect(saving).rejects.toThrow("FILE_ACCESS_DENIED");
		expect(listeners.size).toBe(0);
	});

	it("download отклонён: исключение, адрес отозван", async () => {
		vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
		const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
		const { downloads, spy } = fake();
		spy.download.mockRejectedValueOnce(new Error("Invalid filename"));
		await expect(saveFile(file, downloads)).rejects.toThrow("Invalid filename");
		expect(revoke).toHaveBeenCalledWith("blob:x");
	});
});
