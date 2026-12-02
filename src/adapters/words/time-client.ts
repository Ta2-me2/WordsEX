import { browser } from "#imports";
import type { PracticeTime } from "../../core/practice/time";

export const STUDY_TIME = "words-ex:study-time";

/** Из вкладки: прибавить время ответа. Складывает фон — замок Web Locks у сайтов свой. */
export async function addPracticeTime(time: PracticeTime): Promise<void> {
	const reply = (await browser.runtime.sendMessage({
		channel: STUDY_TIME,
		time,
	})) as { ok?: boolean; error?: string } | undefined;
	if (!reply?.ok) throw new Error(reply?.error ?? "фон не ответил");
}
