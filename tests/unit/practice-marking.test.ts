import { describe, expect, it } from "vitest";
import {
	accuracy,
	compared,
	drawHint,
	giveLetter,
	giveWord,
	isFaulty,
	isPerfect,
	isRight,
	markAnswer,
	mistakes,
	sameWord,
	wordsOf,
} from "../../src/core/practice/marking";

// Случаи — из ../Words/Tests/DictationChecks.swift; `grade` в Practice нет.

const every = (words: readonly string[]) => words.map((_, i) => i);
const inBoxes = (boxes: string[], phrase: string) => {
	const words = wordsOf(phrase);
	return markAnswer(words, every(words), boxes);
};
const mark = (typed: string, phrase: string) => {
	const count = wordsOf(phrase).length;
	const given = wordsOf(typed);
	const boxes = Array.from({ length: count }, (_, i) =>
		i === count - 1 ? given.slice(i).join(" ") : (given[i] ?? ""),
	);
	return inBoxes(boxes, phrase);
};
const marks = (typed: string, phrase: string) =>
	mark(typed, phrase).words.map((w) => w.mark);

describe("что считается словом", () => {
	it.each([
		["I want to be here", ["I", "want", "to", "be", "here"]],
		["I don't want to", ["I", "don't", "want", "to"]],
		["a well-known face", ["a", "well-known", "face"]],
		["Das Haus ist groß.", ["Das", "Haus", "ist", "groß"]],
		["Hello! How are you?", ["Hello", "How", "are", "you"]],
		["   ", []],
		["I am 30", ["I", "am", "30"]],
	])("%s", (text, words) => expect(wordsOf(text)).toEqual(words));
});

describe("подсказка под клеткой", () => {
	it("первая буква, длина, ничего", () => {
		expect(drawHint("firstLetter", "don't")).toBe("d····");
		expect(drawHint("firstLetter", "I")).toBe("I");
		expect(drawHint("length", "house")).toBe("·····");
		expect(drawHint("none", "house")).toBe("—");
		expect(drawHint("none", "")).toBe("");
	});
});

describe("проверка ответа", () => {
	it("верный ответ", () => {
		const phrase = "I don't want to be here every day";
		const result = mark(phrase, phrase);
		expect(isRight(result) && isPerfect(result)).toBe(true);
		expect(mistakes(result)).toBe(0);
		expect(result.words).toHaveLength(8);
		expect(accuracy(result)).toBe(1);
	});

	it("регистр и апостроф не важны", () => {
		const result = mark(
			"i dont want to be here every day",
			"I don't want to be here every day",
		);
		expect(result.words[0]?.mark).toBe("right");
		expect(result.words[1]?.mark).toBe("right");
		expect(isRight(result)).toBe(true);
	});

	it("ss вместо ß — почти: не ошибка, но и не идеально", () => {
		const result = mark("Das Haus ist gross", "Das Haus ist groß");
		expect(result.words[3]?.mark).toBe("almost");
		expect(isRight(result)).toBe(true);
		expect(isPerfect(result)).toBe(false);
	});

	it("знак опущен, буква расписана, другое слово", () => {
		const second = (typed: string) => marks(typed, "Der Bär ist hier")[1];
		expect(second("Der Bar ist hier")).toBe("almost");
		expect(second("Der Baer ist hier")).toBe("almost");
		expect(second("Der Ball ist hier")).toBe("wrong");
	});

	it("слова не на месте, короткий ответ", () => {
		const result = mark(
			"I want to be there every day",
			"I don't want to be here every day",
		);
		const found = result.words.map((w) => w.mark);
		expect(found).toContain("wrong");
		expect(found).toContain("missing");
		expect(isRight(result)).toBe(false);
	});

	it("лишние слова", () => {
		const result = mark("the house is big and warm", "the house is big");
		expect(result.extra).toEqual(["and", "warm"]);
		expect(isRight(result)).toBe(false);
	});

	it("пустой ответ", () => {
		const result = mark("", "the house is big");
		expect(result.words.every((w) => w.mark === "missing")).toBe(true);
		expect(accuracy(result)).toBe(0);
		expect(accuracy({ words: [], extra: [] })).toBe(0);
	});

	it("одно и три слова мимо", () => {
		const one = mark("the house is small", "the house is big");
		expect(accuracy(one)).toBeCloseTo(0.75);
		expect(mistakes(one)).toBe(1);
		expect(mistakes(mark("a house was small", "the house is big"))).toBe(3);
	});
});

describe("клетки", () => {
	it("слово посреди меняется одно", () => {
		const result = inBoxes(["the", "house", "is", "small"], "the house is big");
		expect(result.words.filter(isFaulty)).toHaveLength(1);
	});

	it("пустая клетка держит место", () => {
		const result = inBoxes(["the", "", "is", "big"], "the house is big");
		expect(result.words.map((w) => w.mark)).toEqual([
			"right",
			"missing",
			"right",
			"right",
		]);
	});

	it("два слова в одной клетке читаются как два", () => {
		const result = inBoxes(["the house", "is", "big", ""], "the house is big");
		expect(result.words.every((w) => w.mark === "right")).toBe(true);
		expect(result.extra).toEqual([]);
	});

	it("одна пунктуация — пустая клетка", () => {
		expect(inBoxes(["...", "Tag"], "guten Tag").words[0]?.mark).toBe("missing");
	});
});

describe("допуски песен", () => {
	it.each([
		["lovin'", "loving"],
		["lovin’", "loving"],
		["lovin", "loving"],
		["thinkin'", "thinking"],
		["'cause", "because"],
		["cause", "because"],
		["ok", "okay"],
		["21", "twenty-one"],
		["21", "twenty one"],
		["0", "zero"],
		["13", "thirteen"],
		["40", "forty"],
		["1st", "first"],
		["12th", "twelfth"],
		["20th", "twentieth"],
		["22nd", "twenty-second"],
		["30th", "thirtieth"],
		["100", "hundred"],
		["1000", "one thousand"],
		["I'M", "im"],
	])("%s = %s", (a, b) => {
		expect(sameWord(a, b)).toBe(true);
		expect(sameWord(b, a)).toBe(true);
	});

	it.each([
		["thin", "thing"],
		["win", "wing"],
		["kin", "king"],
		["gonna", "going"],
		["'em", "them"],
		["cuz", "because"],
		["", ""],
		["...", "—"],
	])("%s ≠ %s", (a, b) => {
		expect(sameWord(a, b)).toBe(false);
		expect(sameWord(b, a)).toBe(false);
	});

	it("клетка `twenty one` против 21 — один верный ответ", () => {
		const result = inBoxes(["I'm", "twenty one"], "I'm 21");
		expect(isPerfect(result)).toBe(true);
	});

	it("разложенная буква — то же слово", () => {
		expect(compared("café")).toBe("café");
	});
});

describe("подсказки «A Letter» и «A Word»", () => {
	const phrase = "das Haus ist groß";
	const words = wordsOf(phrase);
	const letter = (boxes: string[]) => giveLetter(words, every(words), boxes);
	const word = (boxes: string[]) => giveWord(words, every(words), boxes);

	it.each<[string[], number, string]>([
		[["", "", "", ""], 0, "d"],
		[["da", "", "", ""], 0, "das"],
		[["das", "Hous", "", ""], 1, "Ha"],
		[["das", "haus", "", ""], 2, "i"],
		[["DAS", "", "", ""], 1, "H"],
		[["dasx", "", "", ""], 0, "das"],
	])("буква: %j", (boxes, index, text) =>
		expect(letter(boxes)).toEqual({ index, text }),
	);

	it("слово целиком", () =>
		expect(word(["das", "", "", ""])).toEqual({ index: 1, text: "Haus" }));

	it("всё верно — давать нечего", () => {
		expect(letter(["das", "Haus", "ist", "groß"])).toBeNull();
		expect(word(["das", "Haus", "ist", "gross"])).toBeNull();
	});

	it("апостроф не съедает подсказку", () => {
		expect(giveLetter(["don't"], [0], ["don"])?.text).toBe("don't");
		expect(giveLetter(["'cause"], [0], [""])?.text).toBe("'c");
	});
});

describe("спрошены не все слова", () => {
	const words = ["the", "house", "is", "big"];
	const asked = [1, 3];
	it("открытые слова в проверку и точность не входят", () => {
		const result = markAnswer(words, asked, ["the", "house", "is", "small"]);
		expect(result.words.map((w) => w.index)).toEqual([1, 3]);
		expect(accuracy(result)).toBe(0.5);
	});
	it("подсказка знает номер слова фразы", () => {
		const boxes = ["the", "house", "is", ""];
		expect(giveWord(words, asked, boxes)).toEqual({ index: 3, text: "big" });
		expect(giveLetter(words, asked, boxes)).toEqual({ index: 3, text: "b" });
	});
});

// Я8a: проверка на других языках. Допуски песен — только английские.
describe("другие языки (Я8a)", () => {
	const markIn = (
		lang: "de" | "es" | "fr",
		boxes: string[],
		phrase: string,
	) => {
		const words = wordsOf(phrase);
		return markAnswer(words, every(words), boxes, lang).words.map(
			(word) => word.mark,
		);
	};

	it("немецкий: ß и умлауты — без нужной раскладки «почти», с ней — верно", () => {
		expect(
			markIn("de", ["die", "Straße", "ist", "groß"], "Die Straße ist groß."),
		).toEqual(["right", "right", "right", "right"]);
		expect(
			markIn("de", ["die", "strasse", "ist", "gross"], "Die Straße ist groß."),
		).toEqual(["right", "almost", "right", "almost"]);
		expect(markIn("de", ["fuer", "uber"], "für über")).toEqual([
			"almost",
			"almost",
		]);
		expect(markIn("de", ["FÜR", "Über"], "für über")).toEqual([
			"right",
			"right",
		]);
	});

	it("испанский: ñ и ударения — «почти»; ¿¡ не слова", () => {
		expect(wordsOf("¿Qué tal? ¡Él está!")).toEqual([
			"Qué",
			"tal",
			"Él",
			"está",
		]);
		expect(
			markIn("es", ["que", "tal", "el", "esta"], "¿Qué tal? ¡Él está!"),
		).toEqual(["almost", "right", "almost", "almost"]);
		expect(markIn("es", ["la", "niño"], "la niño")).toEqual(["right", "right"]);
		expect(markIn("es", ["la", "nino"], "la niño")).toEqual([
			"right",
			"almost",
		]);
	});

	it("французский: апостроф не важен, слово с элизией — одна клетка", () => {
		const phrase = "C'est l’homme d'aujourd'hui, où";
		expect(wordsOf(phrase)).toEqual([
			"C'est",
			"l’homme",
			"d'aujourd'hui",
			"où",
		]);
		expect(
			markIn("fr", ["cest", "l'homme", "daujourdhui", "où"], phrase),
		).toEqual(["right", "right", "right", "right"]);
		expect(
			markIn("fr", ["c’est", "lhomme", "d'aujourd'hui", "ou"], phrase),
		).toEqual(["right", "right", "right", "almost"]);
	});

	it("английские допуски — только у английского", () => {
		expect(sameWord("2", "2", "de")).toBe(true);
		expect(sameWord("two", "2", "de")).toBe(false);
		expect(sameWord("zwei", "2", "de")).toBe(false);
		expect(sameWord("cause", "because", "es")).toBe(false);
		expect(sameWord("ok", "okay", "fr")).toBe(false);
		expect(sameWord("singin'", "singing", "de")).toBe(false);
		// Английский — как раньше.
		expect(sameWord("two", "2")).toBe(true);
		expect(sameWord("cause", "because")).toBe(true);
		expect(sameWord("lovin'", "loving")).toBe(true);
	});

	it("подсказки на языке фразы", () => {
		const words = wordsOf("Die Straße");
		expect(giveLetter(words, [0, 1], ["die", "Stra"], "de")).toEqual({
			index: 1,
			text: "Straß",
		});
		expect(giveWord(words, [0, 1], ["die", "strabe"], "de")).toEqual({
			index: 1,
			text: "Straße",
		});
	});
});

describe("японский, китайский, тайский (Я9c)", () => {
	const marks = (phrase: string, boxes: string[], lang: "ja" | "zh" | "th") => {
		const words = wordsOf(phrase);
		return markAnswer(words, every(words), boxes, lang).words.map(
			(w) => w.mark,
		);
	};

	it("тот же текст — верно, слово за словом", () => {
		expect(
			marks(
				"日本語を勉強しています。",
				["日本語", "を", "勉強", "しています"],
				"ja",
			),
		).toEqual(["right", "right", "right", "right"]);
		expect(marks("我今天去学校。", ["我", "今天", "去", "学校"], "zh")).toEqual(
			["right", "right", "right", "right"],
		);
		expect(marks("ฉันชอบกินข้าว", ["ฉัน", "ชอบ", "กิน", "ข้าว"], "th")).toEqual([
			"right",
			"right",
			"right",
			"right",
		]);
	});

	it("кана вместо иероглифов — неверно (решение пользователя 12.12.2026); другой иероглиф — неверно", () => {
		expect(sameWord("べんきょう", "勉強", "ja")).toBe(false);
		expect(marks("勉強", ["べんきょう"], "ja")).toEqual(["wrong"]);
		expect(marks("学习", ["学刁"], "zh")).toEqual(["wrong"]);
	});

	it("дакутэн — «почти»: が против か", () => {
		expect(marks("が", ["か"], "ja")).toEqual(["almost"]);
		expect(marks("ドア", ["トア"], "ja")).toEqual(["almost"]);
	});

	it("цифры и латиница полной ширины равны обычным", () => {
		expect(compared("１２３")).toBe("123");
		expect(sameWord("１２３", "123", "ja")).toBe(true);
		expect(sameWord("ＴＶ", "tv", "ja")).toBe(true);
	});

	it("знаки при буквах считаются: тайский без тона и хинди без матры — «почти», а не «верно»", () => {
		expect(compared("ไม่")).toBe("ไม่");
		expect(marks("ไม่", ["ไม"], "th")).toEqual(["almost"]);
		expect(marks("ข้าว", ["ขาว"], "th")).toEqual(["almost"]);
		expect(sameWord("किताब", "कताब", "en")).toBe(false);
	});

	it("вся фраза в первой клетке раскладывается по словам", () => {
		expect(
			marks("日本語を勉強しています。", ["日本語を勉強しています"], "ja"),
		).toEqual(["right", "right", "right", "right"]);
		expect(marks("我今天去学校。", ["我今天去学校"], "zh")).toEqual([
			"right",
			"right",
			"right",
			"right",
		]);
	});

	it("«A Letter» даёт следующий знак, «A Word» — слово", () => {
		const words = wordsOf("日本語を勉強しています。");
		const asked = every(words);
		expect(giveLetter(words, asked, [], "ja")).toEqual({
			index: 0,
			text: "日",
		});
		expect(giveLetter(words, asked, ["日"], "ja")).toEqual({
			index: 0,
			text: "日本",
		});
		expect(giveWord(words, asked, ["日本語", "を"], "ja")).toEqual({
			index: 2,
			text: "勉強",
		});
	});

	it("подсказка — по знакам", () => {
		expect(drawHint("firstLetter", "勉強")).toBe("勉·");
		expect(drawHint("length", "しています")).toBe("·····");
	});
});
