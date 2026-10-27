import { useEffect, useState } from "preact/hooks";
import { cleanCues } from "../../core/clean";
import {
	type Coverage,
	coverage,
	coverageMarkdown,
	mergeCounts,
	percent,
	wordCounts,
} from "../../core/coverage";
import { lookup } from "../../core/dictionary";
import { videoTitle } from "../../core/episode-status";
import { dictionaryReader } from "../../db/dictionary";
import { recentVideos, tracksOf } from "../../db/library";
import { openDb, type WordsDb } from "../../db/schema";

// Покрытие словаря на кэшированных английских дорожках (этап 13b, SPEC §7 п. 6): тот же поиск
// токен → леммы → статьи, что у попапа. Страница только для `npm run dev` и E2E.

interface Row {
	trackKey: string;
	title: string;
	counts: Map<string, number>;
	coverage: Coverage;
}

type State =
	| { status: "loading" }
	| { status: "no-dictionary" }
	| { status: "ready"; rows: Row[]; has: (word: string) => Promise<boolean> };

async function load(db: WordsDb): Promise<State> {
	if (!(await db.meta.get("dictionary"))) return { status: "no-dictionary" };
	const reader = dictionaryReader(db);
	const known = new Map<string, boolean>();
	const has = async (word: string) => {
		let hit = known.get(word);
		if (hit === undefined) {
			hit = (await lookup(reader, word)).length > 0;
			known.set(word, hit);
		}
		return hit;
	};
	const rows: Row[] = [];
	for (const video of await recentVideos(db))
		for (const track of await tracksOf(db, video.key)) {
			if (!track.lang.toLowerCase().startsWith("en")) continue;
			const counts = wordCounts(cleanCues(track.cues));
			rows.push({
				trackKey: track.key,
				title: `${videoTitle(video)} (${track.trackId})`,
				counts,
				coverage: await coverage(counts, has),
			});
		}
	return { status: "ready", rows, has };
}

export function CoveragePage() {
	const [state, setState] = useState<State>({ status: "loading" });
	const [picked, setPicked] = useState<string[]>([]);
	const [total, setTotal] = useState<Coverage | null>(null);

	useEffect(() => {
		const db = openDb();
		void load(db).then((s) => {
			setState(s);
			if (s.status === "ready") setPicked(s.rows.map((r) => r.trackKey));
		});
		return () => db.close();
	}, []);

	const rows =
		state.status === "ready"
			? state.rows.filter((r) => picked.includes(r.trackKey))
			: [];
	useEffect(() => {
		if (state.status !== "ready") return;
		void coverage(mergeCounts(rows.map((r) => r.counts)), state.has).then(
			setTotal,
		);
	}, [state, picked]);

	if (state.status === "loading")
		return (
			<main class="compare">
				<p role="status">Считаю покрытие…</p>
			</main>
		);
	if (state.status === "no-dictionary")
		return (
			<main class="compare">
				<p class="empty" data-testid="coverage-empty">
					Словарь ещё не загружен в IndexedDB. Подождите загрузки в фоне и
					обновите страницу.
				</p>
			</main>
		);

	const summary = total ? coverageMarkdown(rows, total) : "";
	return (
		<main class="compare">
			<h1>Покрытие словаря</h1>
			{state.rows.length ? (
				state.rows.map((r) => (
					<label key={r.trackKey} class="option" data-testid="coverage-track">
						<input
							type="checkbox"
							checked={picked.includes(r.trackKey)}
							onChange={(e) =>
								setPicked(
									e.currentTarget.checked
										? [...picked, r.trackKey]
										: picked.filter((k) => k !== r.trackKey),
								)
							}
						/>
						<span>
							{r.title}
							<small>
								слов {r.coverage.tokens}, найдено{" "}
								{percent(r.coverage.found, r.coverage.tokens)}; разных{" "}
								{r.coverage.words}, найдено{" "}
								{percent(r.coverage.wordsFound, r.coverage.words)}
							</small>
						</span>
					</label>
				))
			) : (
				<p class="empty" data-testid="coverage-empty">
					Нет английских дорожек в кэше. Откройте серию с субтитрами и
					вернитесь.
				</p>
			)}
			{total && rows.length > 0 && (
				<>
					<p data-testid="coverage-total">
						Итого: слов {total.tokens}, найдено{" "}
						{percent(total.found, total.tokens)}; разных {total.words}, найдено{" "}
						{percent(total.wordsFound, total.words)}
					</p>
					<section>
						<textarea readOnly data-testid="coverage-summary" value={summary} />
					</section>
					<div class="actions">
						<button
							type="button"
							onClick={() => void navigator.clipboard.writeText(summary)}
						>
							Скопировать для ROADMAP
						</button>
					</div>
				</>
			)}
		</main>
	);
}
