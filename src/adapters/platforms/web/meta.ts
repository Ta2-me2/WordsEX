// Метаданные видео «любого сайта» (F15, этап Л3): сериал, сезон, серия или название фильма — из
// заголовка и адреса вкладки. Чистая функция без DOM; ошибки разбора правятся в панели «Серия» (Л6).

export interface WebMeta {
	/** Название серии или фильма; у серии с номером — пусто (название — `show` и код). */
	title: string;
	show?: string;
	season?: number;
	episode?: number;
}

// Слова по краям заголовка: они — не название. Длинные фразы раньше коротких.
const LEADING =
	/^(?:смотреть онлайн|смотреть|watch online|watch|сериал|мультфильм|фильм)(?!\p{L})\s*/iu;
const TRAILING_WORD =
	/(?<!\p{L})(?:смотреть|онлайн|online|watch|бесплатно)(?!\p{L})/iu;
const SEPARATOR = /\s(?:\||—|–|-|::|·)\s/;
const TAIL_PUNCT = /[\s|—–\-:,.(]+$/;

// Номер серии в заголовке: первый сработавший шаблон. Группы — сезон и серия.
const IN_TITLE: RegExp[] = [
	/(\d{1,2})\s*сезон\P{L}{0,3}?(\d{1,3})\s*сери[яи]/iu,
	/сезон\s*(\d{1,2})\P{L}{0,3}?сери[яи]\s*(\d{1,3})/iu,
	/(?<![a-z])s(\d{1,2})\s*e(\d{1,3})(?!\d)/iu,
	/season\s*(\d{1,2})\P{L}{0,3}?episode\s*(\d{1,3})/iu,
	/(?<!\d)(\d{1,2})x(\d{2,3})(?!\d)/iu,
];

// То же в адресе страницы (путь и запрос, нижний регистр).
const IN_URL: RegExp[] = [
	/(?<![a-z])s(\d{1,2})\s*e(\d{1,3})(?!\d)/u,
	/season[-_]?(\d{1,2})[-_/]+(?:episode|seriya|seria|serija)[-_]?(\d{1,3})/u,
	/(\d{1,2})[-_]season[-_](\d{1,3})[-_](?:seriya|seria|episode)/u,
];

function stripLeading(text: string): string {
	let out = text;
	for (;;) {
		const next = out.replace(LEADING, "");
		if (next === out) return out;
		out = next;
	}
}

/** Название фильма: без «смотреть онлайн…», хвоста сайта после разделителя и года в скобках. */
function movieTitle(text: string): string {
	const cut = TRAILING_WORD.exec(text);
	const head = cut ? text.slice(0, cut.index) : text;
	const first =
		head
			.split(SEPARATOR)
			.map((part) => part.trim())
			.find(Boolean) ?? "";
	return first
		.replace(/\s*\(\d{4}\)\s*$/, "")
		.replace(/[\s|—–\-:,.]+$/, "")
		.trim();
}

function match(
	patterns: RegExp[],
	text: string,
): { index: number; season: number; episode: number } | null {
	for (const pattern of patterns) {
		const found = pattern.exec(text);
		if (found)
			return {
				index: found.index,
				season: Number(found[1]),
				episode: Number(found[2]),
			};
	}
	return null;
}

function decoded(url: string): string {
	try {
		const { pathname, search } = new URL(url);
		const raw = `${pathname}${search}`;
		try {
			return decodeURIComponent(raw).toLowerCase();
		} catch {
			return raw.toLowerCase();
		}
	} catch {
		return "";
	}
}

/** Метаданные по заголовку вкладки и адресу страницы; `host` — запасное название. */
export function webMeta(title: string, pageUrl: string, host: string): WebMeta {
	const clean = stripLeading(title.replace(/\s+/g, " ").trim());

	const inTitle = match(IN_TITLE, clean);
	if (inTitle) {
		const show = clean.slice(0, inTitle.index).replace(TAIL_PUNCT, "").trim();
		if (show)
			return {
				title: "",
				show,
				season: inTitle.season,
				episode: inTitle.episode,
			};
	}

	const name = movieTitle(clean);
	const inUrl = name ? match(IN_URL, decoded(pageUrl)) : null;
	if (inUrl)
		return {
			title: "",
			show: name,
			season: inUrl.season,
			episode: inUrl.episode,
		};
	return { title: name || host };
}
