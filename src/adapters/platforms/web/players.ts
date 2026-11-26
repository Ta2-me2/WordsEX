import { playerBox } from "./dom";

// Известные плееры «любых сайтов» (этап Л4, DECISIONS п. 218): корень плеера, CSS его субтитров,
// место кнопки Words EX и панель управления. Без `#imports`: таблицу проверяют модульные тесты.
// video.js и Alloha — по разведке и пробе Л1 (кнопка Alloha — по аналогии с Plyr, не проверена).
// jwplayer…vidstack — только скрытие, по их открытой разметке, вживую не проверены. embf рисует
// субтитры родными `<track>`: его CSS неизвестен, работают шаги 2–4 скрытия.

export interface PlayerRule {
	name: string;
	/** Селектор корня плеера для `video.closest()`. */
	root: string;
	/** CSS, прячущий субтитры плеера; "" — не знаем (тогда шаги 2–4 скрытия). */
	hideCss: string;
	/** Кнопка Words EX в панели плеера: перед этим элементом, с классами соседей. Нет — плавающая. */
	button?: { before: string; className: string };
	/** Панель управления для отступа плашки; `hiddenWhen` — корень с этим селектором: панель скрыта. */
	controls?: { bar: string; hiddenWhen: string };
}

/** Порядок важен: `#player` у embf самый общий — последним. */
export const PLAYER_RULES: readonly PlayerRule[] = [
	{
		name: "video.js",
		root: ".video-js",
		hideCss: ".vjs-text-track-display{display:none!important}",
		button: {
			before: ".vjs-fullscreen-control",
			className: "vjs-control vjs-button",
		},
		controls: {
			bar: ".vjs-control-bar",
			hiddenWhen: ".vjs-user-inactive.vjs-playing",
		},
	},
	{
		name: "alloha",
		root: ".allplay, #allplay",
		hideCss: ".allplay__captions{display:none!important}",
		button: {
			before: '[data-plyr="fullscreen"], [data-allplay="fullscreen"]',
			className: "allplay__controls__item allplay__control",
		},
		controls: {
			bar: ".allplay__controls",
			hiddenWhen: ".allplay--hide-controls",
		},
	},
	{
		name: "plyr",
		root: ".plyr",
		hideCss: ".plyr__captions{display:none!important}",
		button: {
			before: '[data-plyr="fullscreen"]',
			className: "plyr__controls__item plyr__control",
		},
		controls: { bar: ".plyr__controls", hiddenWhen: ".plyr--hide-controls" },
	},
	{
		name: "jwplayer",
		root: ".jwplayer",
		hideCss: ".jw-captions{display:none!important}",
	},
	{
		name: "shaka",
		root: ".shaka-video-container",
		hideCss: ".shaka-text-container{display:none!important}",
	},
	{
		name: "mediaelement",
		root: ".mejs__container, .mejs-container",
		hideCss:
			".mejs__captions-layer,.mejs-captions-layer{display:none!important}",
	},
	{
		name: "dplayer",
		root: ".dplayer",
		hideCss: ".dplayer-subtitle{display:none!important}",
	},
	{
		name: "artplayer",
		root: ".art-video-player",
		hideCss: ".art-subtitle{display:none!important}",
	},
	{
		name: "vidstack",
		root: "media-player",
		hideCss: "media-captions,.vds-captions{display:none!important}",
	},
	{ name: "embf", root: "#player", hideCss: "" },
];

interface Size {
	width: number;
	height: number;
}

/** Корень плеера не больше видео в 1,5 раза: `#player` может обнимать пол-страницы. */
export function rootFits(root: Size, video: Size): boolean {
	return (
		video.width > 0 &&
		video.height > 0 &&
		root.width <= video.width * 1.5 + 2 &&
		root.height <= video.height * 1.5 + 2
	);
}

export interface FoundPlayer {
	/** Правило известного плеера; `null` — плеер незнакомый. */
	rule: PlayerRule | null;
	/** Корень плеера: туда встают оверлей, кнопка и плашки. */
	root: HTMLElement;
}

/** Известный плеер вокруг видео; нет — самый верхний предок размером с видео (`playerBox`). */
export function findPlayer(video: HTMLVideoElement): FoundPlayer {
	const own = video.getBoundingClientRect();
	for (const rule of PLAYER_RULES) {
		const root = video.closest<HTMLElement>(rule.root);
		if (!root || root === document.body || root === document.documentElement)
			continue;
		if (rootFits(root.getBoundingClientRect(), own)) return { rule, root };
	}
	return { rule: null, root: playerBox(video) };
}

/** Подпись кнопки полного экрана: «fullscreen», «full screen», «полноэкранный», «на весь экран». */
export function isFullscreenLabel(label: string): boolean {
	return /full[\s_-]?screen|полноэкранн|весь экран/i.test(label);
}
