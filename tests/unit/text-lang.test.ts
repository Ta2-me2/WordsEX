import { describe, expect, it } from "vitest";
import type { Cue } from "../../src/core/cues";
import type { LangCode } from "../../src/core/languages";
import { langFromText, langOfText } from "../../src/core/text-lang";

// Я2b-2 (DECISIONS п. 266): язык по тексту своим правилом. Реплики — свои, короткий диалог на языке;
// на настоящих дорожках Я0a (de, es, fr, it, en — люди и ASR) правило проверено замером:
// LANG_SPIKE=1 npx vitest run tests/unit/lang-spike-text.test.ts --silent=false

const SAMPLES: [LangCode, string[]][] = [
	[
		"en",
		[
			"I don't know what you are talking about.",
			"We have to get out of here before they come back.",
			"Is that the man you saw at the station?",
			"It was just so hard for me to say it.",
		],
	],
	[
		"de",
		[
			"Ich weiß nicht, wovon du redest.",
			"Wir müssen hier raus, bevor sie zurückkommen.",
			"Ist das der Mann, den du am Bahnhof gesehen hast?",
			"Es war so schwer für mich, das zu sagen.",
		],
	],
	[
		"es",
		[
			"No sé de qué estás hablando.",
			"Tenemos que salir de aquí antes de que vuelvan.",
			"¿Es ese el hombre que viste en la estación?",
			"Fue muy difícil para mí decirlo.",
		],
	],
	[
		"fr",
		[
			"Je ne sais pas de quoi tu parles.",
			"Il faut qu'on sorte d'ici avant qu'ils reviennent.",
			"C'est l'homme que tu as vu à la gare ?",
			"C'était tellement dur pour moi de le dire.",
		],
	],
	[
		"it",
		[
			"Non so di cosa stai parlando.",
			"Dobbiamo uscire di qui prima che tornino.",
			"È quello l'uomo che hai visto alla stazione?",
			"È stato così difficile per me dirlo.",
		],
	],
	[
		"pt",
		[
			"Eu não sei do que você está falando.",
			"Temos que sair daqui antes que eles voltem.",
			"É esse o homem que você viu na estação?",
			"Foi muito difícil para mim dizer isso.",
		],
	],
	[
		"nl",
		[
			"Ik weet niet waar je het over hebt.",
			"We moeten hier weg voordat ze terugkomen.",
			"Is dat de man die je op het station zag?",
			"Het was zo moeilijk voor mij om het te zeggen.",
		],
	],
	[
		"sv",
		[
			"Jag vet inte vad du pratar om.",
			"Vi måste komma härifrån innan de kommer tillbaka.",
			"Är det mannen som du såg på stationen?",
			"Det var så svårt för mig att säga det.",
		],
	],
	[
		"pl",
		[
			"Nie wiem, o czym mówisz.",
			"Musimy się stąd wydostać, zanim wrócą.",
			"Czy to ten człowiek, którego widziałeś na stacji?",
			"To było dla mnie bardzo trudne, żeby to powiedzieć.",
		],
	],
	[
		"cs",
		[
			"Nevím, o čem to mluvíš.",
			"Musíme se odsud dostat, než se vrátí.",
			"Je to ten muž, kterého jsi viděl na nádraží?",
			"Bylo to pro mě tak těžké to říct.",
		],
	],
	[
		"tr",
		[
			"Ne hakkında konuştuğunu bilmiyorum.",
			"Onlar geri gelmeden önce buradan çıkmamız lazım.",
			"İstasyonda gördüğün adam bu mu?",
			"Bunu söylemek benim için çok zordu.",
		],
	],
	[
		"id",
		[
			"Aku tidak tahu apa yang kamu bicarakan.",
			"Kita harus pergi dari sini sebelum mereka kembali.",
			"Apakah itu pria yang kamu lihat di stasiun?",
			"Itu sangat sulit untuk aku katakan.",
		],
	],
	[
		"vi",
		[
			"Tôi không biết bạn đang nói gì.",
			"Chúng ta phải đi khỏi đây trước khi họ quay lại.",
			"Đó có phải là người mà bạn đã thấy ở nhà ga không?",
			"Thật khó cho tôi để nói điều đó.",
		],
	],
	[
		"nb",
		[
			"Jeg vet ikke hva du snakker om.",
			"Vi må komme oss vekk herfra før de kommer tilbake.",
			"Er det mannen du så på stasjonen?",
			"Det var så vanskelig for meg å si det.",
		],
	],
	[
		"da",
		[
			"Jeg ved ikke, hvad du taler om.",
			"Vi må væk herfra, før de kommer tilbage.",
			"Er det manden, du så på stationen?",
			"Det var så svært for mig at sige det.",
		],
	],
	[
		"fi",
		[
			"En tiedä, mistä sinä puhut.",
			"Meidän täytyy lähteä täältä ennen kuin he palaavat.",
			"Onko tuo se mies, jonka näit asemalla?",
			"Se oli minulle niin vaikea sanoa.",
		],
	],
	[
		"hu",
		[
			"Nem tudom, hogy miről beszélsz.",
			"El kell tűnnünk innen, mielőtt visszajönnek.",
			"Ez az a férfi, akit az állomáson láttál?",
			"Nagyon nehéz volt nekem ezt kimondani.",
		],
	],
	[
		"hr",
		[
			"Ne znam o čemu ti govoriš.",
			"Moramo otići odavde prije nego što se vrate.",
			"Je li to čovjek kojeg si vidio na stanici?",
			"Bilo mi je tako teško to reći.",
		],
	],
	[
		"ro",
		[
			"Nu știu despre ce vorbești.",
			"Trebuie să plecăm de aici înainte să se întoarcă.",
			"El este omul pe care l-ai văzut la gară?",
			"A fost foarte greu pentru mine să spun asta.",
		],
	],
	[
		"ru",
		[
			"Я не знаю, о чём ты говоришь.",
			"Нам надо уходить, пока они не вернулись.",
		],
	],
	[
		"uk",
		["Я не знаю, про що ти говориш.", "Він їде до міста, і це дуже цікаво."],
	],
	[
		"kk",
		[
			"Мен сенің не туралы айтып тұрғаныңды білмеймін.",
			"Олар қайтып келгенше кетуіміз керек.",
		],
	],
	["el", ["Δεν ξέρω για τι μιλάς.", "Πρέπει να φύγουμε πριν γυρίσουν."]],
	["he", ["אני לא יודע על מה אתה מדבר.", "אנחנו חייבים ללכת לפני שהם חוזרים."]],
	["ar", ["لا أعرف عما تتحدث.", "يجب أن نخرج من هنا قبل أن يعودوا."]],
	[
		"hi",
		[
			"मुझे नहीं पता कि तुम किस बारे में बात कर रहे हो।",
			"हमें उनके लौटने से पहले यहाँ से निकलना होगा।",
		],
	],
	["th", ["ฉันไม่รู้ว่าคุณกำลังพูดถึงอะไร", "เราต้องออกไปจากที่นี่ก่อนที่พวกเขาจะกลับมา"]],
	["ka", ["არ ვიცი, რაზე ლაპარაკობ.", "უნდა წავიდეთ, სანამ დაბრუნდებიან."]],
	[
		"ko",
		[
			"무슨 말을 하는지 모르겠어요.",
			"그들이 돌아오기 전에 여기서 나가야 해요.",
		],
	],
	[
		"ja",
		[
			"何の話をしているのかわからない。",
			"彼らが戻ってくる前にここを出なければならない。",
		],
	],
	["zh", ["我不知道你在说什么。", "我们必须在他们回来之前离开这里。"]],
];

const cues = (lines: string[]): Cue[] =>
	lines.map((text, i) => ({
		id: String(i),
		startMs: i * 2000,
		endMs: i * 2000 + 1500,
		text,
	}));

describe("langFromText (Я2b-2)", () => {
	it.each(SAMPLES)("%s", (lang, lines) =>
		expect(langFromText(cues(lines))).toBe(lang),
	);

	it("ASR: без заглавных и знаков — то же", () => {
		const de = SAMPLES.find(([lang]) => lang === "de")?.[1] ?? [];
		const asr = de.map((line) => line.toLowerCase().replace(/[.,?!]/g, ""));
		expect(langFromText(cues(asr))).toBe("de");
	});

	it("не знаем: пусто, цифры, звуки, смесь письменностей, мало служебных слов", () => {
		expect(langFromText([])).toBeNull();
		expect(langOfText("123 456 ♪")).toBeNull();
		expect(langOfText("Zzz… hmm, brrr! Wow!")).toBeNull();
		expect(langOfText("Hello Bonjour Привет Здрав")).toBeNull();
	});
});
