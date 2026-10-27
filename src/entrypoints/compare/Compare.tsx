import { useEffect, useRef, useState } from "preact/hooks";
import { browser } from "#imports";
import { CLAUDE_INFO } from "../../adapters/translators/anthropic";
import { geminiInfo, isGeminiModel } from "../../adapters/translators/gemini";
import { cleanCues } from "../../core/clean";
import {
	addScores,
	type CompareTrack,
	costPer60,
	type EpisodeReport,
	isVote,
	type Pairing,
	pairUnits,
	pickRecord,
	refusalStats,
	type Sampled,
	type SideReport,
	sampleUnits,
	seedOf,
	summaryMarkdown,
	tally,
	type Vote,
} from "../../core/compare";
import { videoTitle } from "../../core/episode-status";
import type { TranslationRecord } from "../../core/translation";
import type { UsageRow } from "../../core/usage";
import {
	recentVideos,
	tracksOf,
	translationsOf,
	usageRowsOf,
} from "../../db/library";
import { openDb } from "../../db/schema";

// Слепое сравнение Claude и Gemini (этап 12): переводы одной дорожки из кэша обоих. До
// раскрытия имени провайдера нет в DOM — ни в тексте, ни в атрибутах.

/** Голоса и выбор серий: переживают перезагрузку страницы. */
export const COMPARE_KEY = "words-ex:compare";

interface Saved {
	seed: number;
	chosen: string[];
	votes: Record<string, Vote>;
	revealed: boolean;
}

const fresh = (): Saved => ({
	seed: Math.floor(Math.random() * 2 ** 31),
	chosen: [],
	votes: {},
	revealed: false,
});

function parseSaved(v: unknown): Saved | null {
	const s = v as Partial<Saved> | undefined;
	if (!s || typeof s.seed !== "number" || !Array.isArray(s.chosen)) return null;
	return {
		seed: s.seed,
		chosen: s.chosen.filter((k) => typeof k === "string"),
		votes: Object.fromEntries(
			Object.entries(s.votes ?? {}).filter(([, v]) => isVote(v)),
		),
		revealed: s.revealed === true,
	};
}

/** Дорожка, которую перевели оба. `a` — Claude, `b` — Gemini. */
interface Candidate {
	trackKey: string;
	title: string;
	track: CompareTrack;
	a: TranslationRecord;
	b: TranslationRecord;
	pairing: Pairing;
	usage: UsageRow[];
}

const labelOf = (r: TranslationRecord) =>
	r.provider === "anthropic"
		? (CLAUDE_INFO.label ?? r.model)
		: isGeminiModel(r.model)
			? (geminiInfo(r.model).label ?? r.model)
			: r.model;

// Бесплатный Gemini пишет цену 0 — считаем по платной (решение 27.10.2026).
const paidPrice = (r: TranslationRecord) =>
	r.provider === "gemini" && isGeminiModel(r.model)
		? geminiInfo(r.model, false).price
		: undefined;

async function loadCandidates(): Promise<Candidate[]> {
	const db = openDb();
	const out: Candidate[] = [];
	for (const video of await recentVideos(db)) {
		const usage = await usageRowsOf(db, video.key);
		for (const record of await tracksOf(db, video.key)) {
			const records = await translationsOf(db, record.key);
			const a = pickRecord(records, "anthropic");
			const b = pickRecord(records, "gemini");
			if (!a || !b) continue;
			const track: CompareTrack = {
				cues: cleanCues(record.cues),
				...(record.words && { words: record.words }),
			};
			out.push({
				trackKey: record.key,
				title: `${videoTitle(video)} (${record.trackId})`,
				track,
				a,
				b,
				pairing: pairUnits(track, a, b),
				usage,
			});
		}
	}
	db.close();
	return out;
}

const side = (c: Candidate, r: TranslationRecord): SideReport => ({
	label: labelOf(r),
	refusals: refusalStats(c.track, r),
	cost: costPer60(
		c.usage.filter((u) => u.provider === r.provider && u.model === r.model),
		paidPrice(r),
	),
});

interface Item extends Sampled {
	key: string;
	trackKey: string;
}

const itemsOf = (candidates: Candidate[], saved: Saved): Item[] =>
	saved.chosen.flatMap((trackKey) => {
		const c = candidates.find((x) => x.trackKey === trackKey);
		if (!c) return [];
		return sampleUnits(c.pairing.units, saved.seed ^ seedOf(trackKey)).map(
			(s) => ({ ...s, trackKey, key: `${trackKey}#${s.unit.id}` }),
		);
	});

const VOTES: { vote: Vote; label: string; key: string }[] = [
	{ vote: "left", label: "А лучше", key: "1" },
	{ vote: "right", label: "Б лучше", key: "2" },
	{ vote: "same", label: "Одинаково", key: "3" },
	{ vote: "bad", label: "Оба плохо", key: "4" },
];

export function Compare() {
	const [candidates, setCandidates] = useState<Candidate[] | null>(null);
	const [saved, setSaved] = useState<Saved | null>(null);
	const [picked, setPicked] = useState<string[]>([]);
	const [at, setAt] = useState(0);

	useEffect(() => {
		void Promise.all([
			loadCandidates(),
			browser.storage.local.get(COMPARE_KEY),
		]).then(([list, stored]) => {
			const s = parseSaved(stored[COMPARE_KEY]) ?? fresh();
			setCandidates(list);
			setSaved(s);
			setPicked(list.map((c) => c.trackKey));
			const items = itemsOf(list, s);
			const next = items.findIndex((i) => !s.votes[i.key]);
			setAt(next < 0 ? items.length : next);
		});
	}, []);

	const store = (next: Saved) => {
		setSaved(next);
		void browser.storage.local.set({ [COMPARE_KEY]: next });
	};

	const items = candidates && saved ? itemsOf(candidates, saved) : [];
	const item = items[at];

	const vote = (v: Vote) => {
		if (!saved || !item) return;
		const votes = { ...saved.votes, [item.key]: v };
		store({ ...saved, votes });
		const next = items.findIndex((i, n) => n > at && !votes[i.key]);
		const first = items.findIndex((i) => !votes[i.key]);
		setAt(next >= 0 ? next : first >= 0 ? first : items.length);
	};

	// Слушатель один на страницу, а читает свежее состояние: `useEffect` в Preact отложен, и
	// нажатие сразу после смены пары ушло бы прошлому обработчику.
	const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
	onKey.current = (e) => {
		if (!item) return;
		const choice = VOTES.find((v) => v.key === e.key);
		if (choice) vote(choice.vote);
		else if (e.key === "ArrowLeft" || e.key === "Backspace")
			setAt((n) => Math.max(0, n - 1));
		else if (e.key === "ArrowRight")
			setAt((n) => Math.min(items.length, n + 1));
	};
	useEffect(() => {
		const listener = (e: KeyboardEvent) => onKey.current(e);
		window.addEventListener("keydown", listener);
		return () => window.removeEventListener("keydown", listener);
	}, []);

	if (!candidates || !saved)
		return (
			<main class="compare">
				<p role="status">Читаю переводы…</p>
			</main>
		);

	if (!saved.chosen.length)
		return (
			<main class="compare">
				<h1>Слепое сравнение</h1>
				{candidates.length ? (
					<>
						<p>
							Дорожки, переведённые обоими облачными провайдерами. Отметьте
							серии для оценки — по 25 пар с каждой.
						</p>
						{candidates.map((c) => (
							<label
								key={c.trackKey}
								class="option"
								data-testid="compare-track"
							>
								<input
									type="checkbox"
									checked={picked.includes(c.trackKey)}
									onChange={(e) =>
										setPicked(
											e.currentTarget.checked
												? [...picked, c.trackKey]
												: picked.filter((k) => k !== c.trackKey),
										)
									}
								/>
								<span>
									{c.title}
									<small>
										пар {c.pairing.units.length}, исключено (запасной или без
										перевода) {c.pairing.excluded}
									</small>
								</span>
							</label>
						))}
						<div class="actions">
							<button
								type="button"
								data-testid="compare-start"
								disabled={!picked.length}
								onClick={() => {
									store({ ...saved, chosen: picked });
									setAt(0);
								}}
							>
								Начать
							</button>
						</div>
					</>
				) : (
					<p class="empty" data-testid="compare-empty">
						Нет дорожек с переводами обоих провайдеров. Переведите серию одним,
						переключите провайдера в «Настройках» и откройте её снова.
					</p>
				)}
			</main>
		);

	const reset = () => {
		if (confirm("Стереть голоса и начать заново?")) {
			store(fresh());
			setAt(0);
		}
	};

	if (item) {
		const [left, right] = item.flip
			? [item.unit.b, item.unit.a]
			: [item.unit.a, item.unit.b];
		const current = saved.votes[item.key];
		return (
			<main class="compare">
				<h1>Слепое сравнение</h1>
				<p role="status" data-testid="compare-progress">
					{at + 1} из {items.length} · голосов{" "}
					{items.filter((i) => saved.votes[i.key]).length}
				</p>
				{item.unit.before && <p class="ctx">{item.unit.before}</p>}
				<p class="en" data-testid="compare-en">
					{item.unit.en}
				</p>
				{item.unit.after && <p class="ctx">{item.unit.after}</p>}
				<div class="pair">
					<div data-testid="compare-left">
						<b>А</b>
						{left}
					</div>
					<div data-testid="compare-right">
						<b>Б</b>
						{right}
					</div>
				</div>
				<div class="votes">
					{VOTES.map((v) => (
						<button
							key={v.vote}
							type="button"
							aria-pressed={current === v.vote}
							onClick={() => vote(v.vote)}
						>
							{v.key} · {v.label}
						</button>
					))}
				</div>
				<div class="actions">
					<button
						type="button"
						disabled={at === 0}
						onClick={() => setAt(at - 1)}
					>
						← Назад
					</button>
					<button type="button" onClick={reset}>
						Начать заново
					</button>
				</div>
			</main>
		);
	}

	if (!saved.revealed)
		return (
			<main class="compare">
				<h1>Слепое сравнение</h1>
				<p data-testid="compare-progress">Все {items.length} пар оценены.</p>
				<div class="actions">
					<button
						type="button"
						data-testid="compare-reveal"
						onClick={() => store({ ...saved, revealed: true })}
					>
						Раскрыть
					</button>
					<button type="button" onClick={() => setAt(Math.max(0, at - 1))}>
						← Назад
					</button>
				</div>
			</main>
		);

	const reports: EpisodeReport[] = saved.chosen.flatMap((trackKey) => {
		const c = candidates.find((x) => x.trackKey === trackKey);
		if (!c) return [];
		return [
			{
				title: c.title,
				score: tally(
					items
						.filter((i) => i.trackKey === trackKey)
						.map((i) => ({ flip: i.flip, vote: saved.votes[i.key] })),
				),
				a: side(c, c.a),
				b: side(c, c.b),
			},
		];
	});
	const total = addScores(reports.map((r) => r.score));
	const summary = summaryMarkdown(reports);
	const first = reports[0];
	return (
		<main class="compare" data-testid="compare-report">
			<h1>Итог сравнения</h1>
			{first && (
				<p data-testid="compare-total">
					{first.a.label} — {total.a}, {first.b.label} — {total.b}, одинаково —{" "}
					{total.same}, оба плохо — {total.bad}
				</p>
			)}
			<section>
				<textarea readOnly data-testid="compare-summary" value={summary} />
			</section>
			<div class="actions">
				<button
					type="button"
					onClick={() => void navigator.clipboard.writeText(summary)}
				>
					Скопировать для ROADMAP
				</button>
				<button type="button" onClick={reset}>
					Начать заново
				</button>
			</div>
		</main>
	);
}
