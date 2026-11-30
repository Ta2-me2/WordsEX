import { isWebHost } from "./detect";

// Списки хостов Л8 (DECISIONS п. 248): включённые сайты и исключения. Общие для фона и панели.

/** Заводской список исключений. */
export const EXCLUDED_DEFAULT = [
	"meet.google.com",
	"zoom.us",
	"teams.microsoft.com",
	"mail.google.com",
	"drive.google.com",
	"photos.google.com",
];

/** Хост адреса; адрес негодный или неизвестен — пустая строка. */
export const hostOf = (url: string | undefined): string => {
	try {
		return url ? new URL(url).hostname : "";
	} catch {
		return "";
	}
};

/** Список хостов из хранилища; значения нет — копия запасного. */
export const hostList = (
	stored: unknown,
	fallback: readonly string[],
): string[] =>
	Array.isArray(stored)
		? stored.filter((s): s is string => typeof s === "string")
		: [...fallback];

/** Годный хост: другой сломал бы шаблон адресов и всю регистрацию. */
export const isPlainHost = (host: string) =>
	/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host);

/**
 * Что ввели в поле исключений: хост или полный адрес → хост. Пустое, негодное, YouTube и Netflix
 * (исключены и так) → `null`.
 */
export function excludedInput(input: string): string | null {
	const text = input.trim();
	if (!text) return null;
	const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
	if (!/^https?:/i.test(url)) return null;
	const host = hostOf(url).replace(/\.$/, "");
	return isPlainHost(host) && isWebHost(host) ? host : null;
}
