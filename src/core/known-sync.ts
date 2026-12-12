import {
	type KnownByLang,
	type KnownPack,
	type KnownSummary,
	knownByLang,
	type PresentByLang,
	SYNC_VERSION,
} from "./known";
import type { LangCode } from "./languages";
import type { BridgeHello, BridgeResult, WordsBridge } from "./ports";

// Известные слова из Words через мост (этап М3, docs/BRIDGE.md): `hello` → при новом
// `changedAt` `snapshot` → тот же `knownTerms`, что у файла. Ядро не знает о браузере.

export type BridgeLink =
	/** `features` и `keysChangedAt` — из `hello`: по ним фон решает, что делать с ключами (27i-c, М9). */
	| { link: "linked"; features?: string[]; keysChangedAt?: number }
	| { link: "absent" }
	| { link: "no-library" }
	| { link: "error"; code: string; error: string };

/** Посредника нет или Words не пускает — `absent`; Words не запускали — `no-library`. */
export function linkOf(code: string, error: string): BridgeLink {
	if (code === "no-host" || code === "forbidden") return { link: "absent" };
	if (code === "no-library") return { link: "no-library" };
	return { link: "error", code, error };
}

/** Больше страниц не ждём: 200 × 880 КБ — библиотека на сотни тысяч слов. Дальше — сбой Words. */
export const MAX_PAGES = 200;
/** Сколько раз начинаем обход заново, если `changedAt` сменился между страницами. */
export const MAX_RESTARTS = 3;

/**
 * Весь снимок по страницам (BRIDGE.md «`snapshot`: стадия и страницы», этап М8): обход по `next`;
 * `changedAt` сменился посреди обхода — сначала. `profiles` и `decks` — с первой страницы.
 * Words 1.x отдаёт всё одной страницей без `next`.
 */
export async function readSnapshot(
	bridge: WordsBridge,
): Promise<BridgeResult<KnownPack & { changedAt: string }>> {
	for (let attempt = 0; attempt <= MAX_RESTARTS; attempt++) {
		const first = await bridge.snapshot();
		if (!first.ok) return first;
		const { next: start, ...head } = first.value;
		const entries = [...head.entries];
		const seen = new Set<string>();
		let next: string | undefined = start;
		while (next !== undefined) {
			if (seen.size + 1 >= MAX_PAGES || seen.has(next))
				return {
					ok: false,
					code: "bad-reply",
					error: `Words отдаёт страницы snapshot без конца (cursor ${next})`,
				};
			seen.add(next);
			const page = await bridge.snapshot(next);
			if (!page.ok) return page;
			if (page.value.changedAt !== head.changedAt) break;
			entries.push(...page.value.entries);
			next = page.value.next;
		}
		if (next === undefined) return { ok: true, value: { ...head, entries } };
	}
	return {
		ok: false,
		code: "busy",
		error: "Библиотека Words менялась, пока шло чтение",
	};
}

/** Все написания профиля `learning → native` в снимке, в нижнем регистре: слова, выражения, фразы. */
export function presentTerms(
	pack: KnownPack,
	native: LangCode = "ru",
	learning: LangCode = "en",
): Set<string> {
	const profiles = new Set(
		pack.profiles
			.filter((p) => p.learningCode === learning && p.nativeCode === native)
			.map((p) => p.id),
	);
	return new Set(
		pack.entries
			.filter((entry) => profiles.has(entry.profileID))
			.map((entry) => entry.term.trim().toLowerCase()),
	);
}

/** Написания профилей изучаемых языков (Я7b); языка без профиля в ответе нет. */
export function presentByLang(
	pack: KnownPack,
	learnings: readonly LangCode[],
	native: LangCode = "ru",
): PresentByLang {
	const out: PresentByLang = {};
	for (const learning of learnings)
		if (
			pack.profiles.some(
				(p) => p.learningCode === learning && p.nativeCode === native,
			)
		)
			out[learning] = presentTerms(pack, native, learning);
	return out;
}

/** Изучаемые языки сводки в одном порядке: `[de, en]` и `[en, de]` — одно и то же. */
const sameLangs = (a: readonly LangCode[], b: readonly LangCode[]) =>
	[...a].sort().join() === [...b].sort().join();

export function createKnownSync(deps: {
	bridge: WordsBridge;
	/** Сводка текущего списка `known`. */
	summary(): Promise<KnownSummary | undefined>;
	/**
	 * Заменить список словами из Words; пишет сводку с `changedAt`. `present` — написания профилей
	 * изучаемых языков в нижнем регистре: по ним коллекция узнаёт удалённое в Words (Я7b).
	 */
	apply(
		terms: KnownByLang,
		changedAt: string,
		present: PresentByLang,
	): Promise<void>;
	setLink(link: BridgeLink): Promise<void>;
	/** Words ответил. Чтение слов дальше может и не выйти: времени Practice оно не нужно (М10). */
	onHello?: (hello: BridgeHello) => void;
	/** Язык значений (27h): сверяемся с профилем Words этого языка. Нет — русский. */
	native?: () => LangCode;
	/** Изучаемые языки (Я7b): профиль каждого из них в Words. Нет — английский. */
	learnings?: () => readonly LangCode[] | Promise<readonly LangCode[]>;
}): { sync(): Promise<BridgeLink> } {
	const finish = async (link: BridgeLink) => {
		await deps.setLink(link);
		return link;
	};

	async function once(): Promise<BridgeLink> {
		try {
			const hello = await deps.bridge.hello();
			if (!hello.ok) return finish(linkOf(hello.code, hello.error));
			deps.onHello?.(hello.value);
			const { features, keysChangedAt } = hello.value;
			const linked: BridgeLink = {
				link: "linked",
				...(features?.length && { features }),
				...(keysChangedAt !== undefined && { keysChangedAt }),
			};
			const known = await deps.summary();
			const native = deps.native?.() ?? "ru";
			const learnings = (await deps.learnings?.()) ?? ["en"];
			if (
				known?.changedAt === hello.value.changedAt &&
				known.syncVersion === SYNC_VERSION &&
				(known.native ?? "ru") === native &&
				sameLangs(known.learnings ?? ["en"], learnings)
			)
				return finish(linked);
			const snap = await readSnapshot(deps.bridge);
			if (!snap.ok) return finish(linkOf(snap.code, snap.error));
			let terms: KnownByLang;
			try {
				terms = knownByLang(snap.value, {
					allowEmpty: true,
					native,
					learnings,
				});
			} catch (e) {
				return finish({
					link: "error",
					code: "no-profile",
					error: e instanceof Error ? e.message : String(e),
				});
			}
			// Нет профиля ни у одного языка — ошибка выше; у языка без профиля удалённое не ищем.
			await deps.apply(
				terms,
				snap.value.changedAt,
				presentByLang(snap.value, learnings, native),
			);
			return finish(linked);
		} catch (e) {
			return finish({ link: "error", code: "unknown", error: String(e) });
		}
	}

	// Один проход за раз; просьбы, пришедшие во время прохода, сливаются в один следующий.
	let running: Promise<BridgeLink> | null = null;
	let queued: Promise<BridgeLink> | null = null;
	const start = () => {
		running = once().finally(() => {
			running = null;
		});
		return running;
	};
	return {
		sync() {
			if (!running) return start();
			if (!queued)
				queued = running.then(() => {
					queued = null;
					return start();
				});
			return queued;
		},
	};
}
