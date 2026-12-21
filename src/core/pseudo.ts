// Псевдоязык (этап 30a): каждая строка каталога — в скобках ⟦⟧, с умлаутами и длиннее на ~40 %.
// E2E «Э30a:» ищет на экране латиницу вне скобок — это строки мимо каталога. Длина проверяет
// вёрстку на длинных языках (de, fi). Подстановки `{имя}` не трогаются.

export const PSEUDO = "qps";

/** Псевдоязык справа налево (30b): те же строки, интерфейс с `dir="rtl"` — проверка вёрстки ar и he. */
export const PSEUDO_RTL = "qps-plocm";

export type PseudoLang = typeof PSEUDO | typeof PSEUDO_RTL;

export const isPseudo = (lang: string): lang is PseudoLang =>
	lang === PSEUDO || lang === PSEUDO_RTL;

const ACCENTED: Readonly<Record<string, string>> = {
	a: "å",
	b: "ƀ",
	c: "ç",
	d: "ð",
	e: "é",
	f: "ƒ",
	g: "ĝ",
	h: "ĥ",
	i: "î",
	j: "ĵ",
	k: "ķ",
	l: "ľ",
	m: "ɱ",
	n: "ñ",
	o: "ö",
	p: "þ",
	q: "ǫ",
	r: "ř",
	s: "š",
	t: "ţ",
	u: "û",
	v: "ṽ",
	w: "ŵ",
	x: "ẋ",
	y: "ý",
	z: "ž",
	A: "Å",
	B: "Ɓ",
	C: "Ç",
	D: "Ð",
	E: "É",
	F: "Ƒ",
	G: "Ĝ",
	H: "Ĥ",
	I: "Î",
	J: "Ĵ",
	K: "Ķ",
	L: "Ľ",
	M: "Ṁ",
	N: "Ñ",
	O: "Ö",
	P: "Þ",
	Q: "Ǫ",
	R: "Ř",
	S: "Š",
	T: "Ţ",
	U: "Û",
	V: "Ṽ",
	W: "Ŵ",
	X: "Ẋ",
	Y: "Ý",
	Z: "Ž",
};

/** Текст на псевдоязыке: латиница — с диакритикой, хвост ` ·…` — на 40 % длины, всё в ⟦⟧. */
export function pseudo(text: string): string {
	if (!text.trim()) return text;
	const parts = text.split(/(\{\w+\}|chrome:\/\/\S+)/);
	const body = parts
		.map((part, i) =>
			i % 2 ? part : part.replace(/[A-Za-z]/g, (ch) => ACCENTED[ch] ?? ch),
		)
		.join("");
	const pad = " ·".repeat(Math.ceil((text.length * 0.4) / 2));
	return `⟦${body}${pad}⟧`;
}
