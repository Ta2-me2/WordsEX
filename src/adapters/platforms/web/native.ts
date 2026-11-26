import type { Cue } from "../../../core/cues";
import { t } from "../../../core/i18n";
import {
	activeCueTexts,
	hintDue,
	isCaptionText,
	normalizeCaption,
	stableClasses,
} from "./captions";
import type { FoundPlayer } from "./players";

// Субтитры плеера «любого сайта» (этап Л4, SPEC F15, DECISIONS п. 219). Прячутся по порядку:
// 1) CSS известного плеера; 2) `textTracks` `showing` → `hidden` (возвращаются при выключении);
// 3) у незнакомого плеера — элемент, где он рисует текущую реплику любой пойманной дорожки;
// 4) ничего не нашли — один раз подсказка выключить субтитры в плеере.

export interface NativeHider {
	/** true — прятать (расширение включено и есть своя дорожка), false — вернуть как было. */
	set(hidden: boolean): void;
	/** Главное видео или корень плеера сменились. */
	moveTo(video: HTMLVideoElement, found: FoundPlayer): void;
}

const SEARCH_MS = 1000;
const MAX_SCANNED = 2000;
const MAX_LEARNED = 5;
const READABLE = new Set(["subtitles", "captions"]);
const SKIP = "video,button,[role=button],input,select,svg,a";
const OWN = "#words-ex-overlay, #words-ex-controls, #words-ex-float";
const MARK = "data-words-ex-native";

const ownText = (el: Element) =>
	normalizeCaption(
		[...el.childNodes]
			.filter((n) => n.nodeType === Node.TEXT_NODE)
			.map((n) => n.textContent ?? "")
			.join(" "),
	);

/** Селектор найденного элемента: устойчивые классы, id, классы родителя или своя пометка. */
function selectorFor(box: Element): string {
	const own = stableClasses([...box.classList]);
	if (own.length) return own.map((c) => `.${CSS.escape(c)}`).join("");
	if (box.id) return `#${CSS.escape(box.id)}`;
	const parent = box.parentElement;
	const up = parent ? stableClasses([...parent.classList]) : [];
	if (up.length)
		return `${up.map((c) => `.${CSS.escape(c)}`).join("")} > ${box.tagName.toLowerCase()}`;
	box.setAttribute(MARK, "");
	return `[${MARK}]`;
}

export function createNativeHider(deps: {
	video: HTMLVideoElement;
	found: FoundPlayer;
	/** CSS, который оверлей вставляет, пока субтитры плеера спрятаны. */
	setCss(css: string): void;
	/** Реплики всех загруженных дорожек (английской и других). */
	tracks(): readonly (readonly Cue[])[];
	notice(text: string): void;
}): NativeHider {
	let video = deps.video;
	let found = deps.found;
	let hidden = false;
	const learned = new Set<string>();
	// Дорожки, которые мы перевели из `showing` в `hidden`: при выключении возвращаем.
	const ours = new Set<TextTrack>();
	let tracksHidden = 0;
	let misses = 0;
	let hinted = false;
	let timer: ReturnType<typeof setInterval> | undefined;
	const watched = new WeakSet<TextTrackList>();

	const applyCss = () => {
		const parts = [found.rule?.hideCss ?? ""];
		for (const sel of learned)
			parts.push(`${sel}{visibility:hidden!important}`);
		deps.setCss(parts.filter(Boolean).join("\n"));
	};

	const hideTracks = () => {
		for (const track of Array.from(video.textTracks)) {
			if (!READABLE.has(track.kind) || track.mode !== "showing") continue;
			track.mode = "hidden";
			if (!ours.has(track)) tracksHidden++;
			ours.add(track);
		}
	};

	const restoreTracks = () => {
		for (const track of ours) track.mode = "showing";
		ours.clear();
	};

	const watchTracks = (list: TextTrackList) => {
		if (watched.has(list)) return;
		watched.add(list);
		// Плеер снова включил свою дорожку (смена языка в меню) — прячем её опять.
		list.addEventListener("change", () => {
			if (hidden && list === video.textTracks) hideTracks();
		});
	};

	function search() {
		const active = activeCueTexts(deps.tracks(), video.currentTime * 1000);
		if (!active.length) return;
		const area = video.getBoundingClientRect();
		const root = found.root;
		const all = root.querySelectorAll("*");
		let hit: Element | null = null;
		for (let i = 0; i < all.length && i < MAX_SCANNED; i++) {
			const el = all[i];
			if (!el || el.closest(SKIP) || el.closest(OWN)) continue;
			const text = ownText(el);
			if (!isCaptionText(text, active)) continue;
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) continue;
			const cx = r.left + r.width / 2;
			const cy = r.top + r.height / 2;
			if (
				cx < area.left ||
				cx > area.right ||
				cy < area.top ||
				cy > area.bottom
			)
				continue;
			if (r.top < area.top + area.height / 2) continue;
			hit = el;
			break;
		}
		if (hit) {
			// Поднимаемся до обёртки реплики: родитель с тем же текстом и без видео.
			let box = hit;
			for (
				let parent = box.parentElement;
				parent &&
				parent !== root &&
				!parent.querySelector("video") &&
				normalizeCaption(parent.textContent ?? "") ===
					normalizeCaption(box.textContent ?? "");
				parent = box.parentElement
			)
				box = parent;
			if (learned.size < MAX_LEARNED) {
				const sel = selectorFor(box);
				if (!learned.has(sel)) {
					learned.add(sel);
					applyCss();
				}
			}
			return;
		}
		misses++;
		if (
			hintDue({
				ruleCss: !!found.rule?.hideCss,
				tracksHidden,
				found: learned.size,
				misses,
				hinted,
			})
		) {
			hinted = true;
			deps.notice(
				`Words EX: ${t(
					"If you see the player’s subtitles, turn them off in the player",
					"Если видны субтитры плеера, выключите их в плеере",
				)}`,
			);
		}
	}

	const startSearch = () => {
		if (timer || found.rule?.hideCss) return;
		timer = setInterval(search, SEARCH_MS);
	};
	const stopSearch = () => {
		clearInterval(timer);
		timer = undefined;
	};

	applyCss();
	watchTracks(video.textTracks);

	return {
		set(next) {
			if (next === hidden) return;
			hidden = next;
			if (hidden) {
				hideTracks();
				startSearch();
			} else {
				restoreTracks();
				stopSearch();
			}
		},
		moveTo(nextVideo, nextFound) {
			if (hidden) restoreTracks();
			stopSearch();
			if (nextFound.root !== found.root) {
				learned.clear();
				misses = 0;
			}
			video = nextVideo;
			found = nextFound;
			watchTracks(video.textTracks);
			applyCss();
			if (hidden) {
				hideTracks();
				startSearch();
			}
		},
	};
}
