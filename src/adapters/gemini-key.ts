// Проверка ключа Gemini (этап 37): список моделей — бесплатный запрос, токенов не тратит. Ключ —
// в заголовке, а не в адресе.

export const GEMINI_KEY_PAGE = "https://aistudio.google.com/apikey";
export const GEMINI_TERMS_PAGE = "https://ai.google.dev/gemini-api/terms";

const MODELS_URL =
	"https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const TIMEOUT_MS = 15_000;

/** `bad` — Google ключ не принял; `offline` — ответа нет или у Google сбой: о ключе ничего не известно. */
export type KeyCheck = "ok" | "bad" | "offline";

export async function checkGeminiKey(
	key: string,
	request: typeof fetch = fetch,
): Promise<KeyCheck> {
	// Не латиница в заголовке — исключение `fetch`, а не ответ Google: это точно не ключ.
	if (!/^[\x21-\x7e]+$/.test(key)) return "bad";
	try {
		const { status } = await request(MODELS_URL, {
			headers: { "x-goog-api-key": key },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		// 429 — ключ настоящий, просто исчерпан лимит.
		if (status === 200 || status === 429) return "ok";
		return status >= 500 ? "offline" : "bad";
	} catch {
		return "offline";
	}
}
