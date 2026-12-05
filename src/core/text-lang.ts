import type { Cue } from "./cues";
import type { LangCode } from "./languages";

// Язык по тексту дорожки (Я2b-2, DECISIONS п. 266): своё правило, без LanguageDetector — его нет ни
// под автоматизацией Chrome, ни в Dia. Письменность решает сама, если она одного языка из 31 Words;
// у латиницы — доля служебных слов каждого языка; у кириллицы — особые буквы.

/** Сколько первых реплик смотрим. */
const TEXT_SAMPLE = 200;
/** Доля письменности среди букв, с которой текст на ней. */
const SCRIPT_MIN = 0.5;
/** Доля латиницы, с которой ищем язык по служебным словам: смесь письменностей — «не знаю». */
const LATIN_MIN = 0.8;
/** Доля служебных слов языка среди слов текста, с которой текст на нём (английский — около 0,4). */
const FUNCTION_MIN = 0.2;
/** На столько доля победителя выше второго языка: близкие (датский и норвежский) иначе путаются. */
const FUNCTION_MARGIN = 0.04;
/** Доля особых букв среди кириллицы: в русском их нет вовсе, в украинском и казахском — проценты. */
const CYRILLIC_MARK_MIN = 0.02;

/**
 * Самые частые служебные слова в субтитрах — разговорная речь, а не газета. Текст режется по не-буквам,
 * поэтому обрывки элизии (`c'est` → `c`, `est`) — тоже слова списка.
 */
const WORDS: Partial<Record<LangCode, string>> = {
	en: "the a an and of to in is it you i that was he she for on are with as his her they be at have this not but what we me my do don t s m re ll all so no yes just can your there here if will would him from or by about out up get go oh did does has had were been",
	de: "der die das und ist ich du nicht ein eine einen einem zu es sie er wir ihr mit den dem des auf für was wie auch so mir mich dich dir uns sind bin bist war hat habe haben ja nein aber noch nur schon wenn dann hier jetzt kann mal doch im von zum zur sich wird sein oder man wo warum da kein keine",
	es: "el la los las de del que y en un una es no se lo le les por con para me te mi tu su al pero como más muy sí qué está estoy eres soy son yo este esta eso esto hay ya cuando bien aquí todo tengo tiene nos usted",
	fr: "le la les de des du un une et est je tu il elle nous vous ils ne pas que qui ce c j l d n qu s m t en à au aux pour dans sur avec mais ou on se me te moi toi mon ma mes ton ta son sa ses oui non très bien ça suis es sont a ai as avez fait y si tout plus va",
	it: "il lo la i gli le di del della che e è un una uno non per con mi ti si ci ma come sono sei ho hai ha cosa questo questa quello io tu lui lei noi voi loro se anche più molto bene qui qua sì no al alla nel nella da dal in a l perché ora già",
	pt: "o a os as de do da dos das que e é um uma não para com em no na eu você ele ela nós se me te mas por isso isto aqui sim está estou sou são tem tenho foi muito bem mais como meu minha seu sua ao já vai vou",
	nl: "de het een en van ik je jij u is dat die niet te in op met voor zijn er maar ook wat hij zij ze we wij mijn hier nu al nog wel geen naar ben bent heb hebt heeft kan moet was dit om als dan ja nee zo hoe waar",
	sv: "och att det som en ett i på är jag du han hon vi ni de inte med för har av till den men om så var vad kan ska mig dig sig min din här nu ja nej bara hur eller då när vill mycket",
	nb: "og i det er jeg du han hun vi dere de ikke på til en et som med for har av den men om så var hva kan skal meg deg seg min din her nå ja nei bare hvor hvordan eller da når vil også jo",
	da: "og i det er jeg du han hun vi de ikke på til en et som med for har af den men om så var hvad kan skal mig dig sig min din her nu ja nej bare hvor hvordan eller da når vil også jo at",
	fi: "ja on ei se että en et hän minä sinä me te he mutta kun niin nyt mitä mikä tämä tuo oli olen olet ole onko jos vain myös kanssa siellä täällä mä sä joo no kyllä miksi missä minun sinun hänen",
	pl: "i w na nie to się że z jest do co a jak ale ja ty on ona my wy oni mnie mi cię ci go jej tak już tu tylko czy o po od jestem jesteś być mam ma tego ten ta było był będzie dla przez kiedy gdzie",
	cs: "a je se to v na že s z do jsem jsi jste není ne ano co jak ale já ty on ona my vy oni mi mě tě ti ho jen už tady tak by o po od pro ten ta bylo byl bude kde proč když tohle",
	hr: "i je se da u na ne to su sam si smo ste a za s sa od do što kako ali ja ti on ona mi vi oni me te ga joj li bi već samo ovdje tako sve ovo taj bio bila gdje zašto kad kada nije",
	hu: "a az és hogy nem is egy ez meg de csak van volt már még én te ő mi ti ők mit ki ha igen jól itt ott most el be fel le vagy kell lesz nagyon mint miért hol nekem neked engem téged",
	ro: "și de la în nu că o un cu pe a se este e sunt ești eu tu el ea noi voi ei ce mai dar pentru din ai am are mă te îmi îți asta acum aici da foarte bine cum unde când sau lui al care",
	tr: "bir ve bu da de ne için ben sen o biz siz onlar mi mı mu mü değil var yok ama çok gibi daha şey evet hayır burada şimdi ki beni seni onu bana sana ona benim senin neden nasıl nerede her şu kadar oldu olur iyi",
	id: "yang dan di ke dari ini itu tidak aku kamu saya anda dia kita kami mereka ada akan sudah belum apa dengan untuk juga bisa tapi karena jika kalau ya tak sini sana mau harus lagi saja sangat bagaimana kenapa mengapa siapa nya",
	vi: "không tôi là có của và một những được anh em cô này đó người cho với đi làm gì thì cái ở như đã sẽ đang rất bạn chúng ta họ nó vậy rồi nhưng nếu khi ai sao đây",
};

const LISTS = Object.entries(WORDS).map(
	([lang, words]) => [lang as LangCode, new Set(words.split(" "))] as const,
);

/** Письменности одного языка из 31 Words. Японский узнаём по кане, без неё иероглифы — китайский. */
const SCRIPTS: readonly [LangCode, RegExp][] = [
	["el", /\p{Script=Greek}/gu],
	["he", /\p{Script=Hebrew}/gu],
	["ar", /\p{Script=Arabic}/gu],
	["hi", /\p{Script=Devanagari}/gu],
	["th", /\p{Script=Thai}/gu],
	["ka", /\p{Script=Georgian}/gu],
	["ko", /\p{Script=Hangul}/gu],
];
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HAN = /\p{Script=Han}/gu;
const LATIN = /\p{Script=Latin}/gu;
const CYRILLIC = /\p{Script=Cyrillic}/gu;
const LETTER = /\p{L}/gu;
const KAZAKH = /[әғқңөұүһӘҒҚҢӨҰҮҺ]/gu;
const UKRAINIAN = /[іїєґІЇЄҐ]/gu;

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

/** Доля служебных слов каждого языка: лучший, если он заметно впереди второго. */
function byFunctionWords(text: string): LangCode | null {
	const words = text
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter(Boolean);
	if (!words.length) return null;
	const shares = LISTS.map(([lang, list]) => ({
		lang,
		share: words.filter((word) => list.has(word)).length / words.length,
	})).sort((a, b) => b.share - a.share);
	const [best, second] = shares;
	if (!best || best.share < FUNCTION_MIN) return null;
	return best.share - (second?.share ?? 0) >= FUNCTION_MARGIN
		? best.lang
		: null;
}

/** Язык текста среди 31 Words или `null` — «не знаю». */
export function langOfText(text: string): LangCode | null {
	const letters = count(text, LETTER);
	if (!letters) return null;
	const share = (n: number) => n / letters;
	const kana = count(text, KANA);
	const han = count(text, HAN);
	if (share(kana + han) > SCRIPT_MIN) return kana ? "ja" : "zh";
	for (const [lang, re] of SCRIPTS)
		if (share(count(text, re)) > SCRIPT_MIN) return lang;
	const cyrillic = count(text, CYRILLIC);
	if (share(cyrillic) > SCRIPT_MIN) {
		if (count(text, KAZAKH) / cyrillic >= CYRILLIC_MARK_MIN) return "kk";
		if (count(text, UKRAINIAN) / cyrillic >= CYRILLIC_MARK_MIN) return "uk";
		return "ru";
	}
	if (share(count(text, LATIN)) < LATIN_MIN) return null;
	return byFunctionWords(text);
}

/** Язык по тексту первых реплик дорожки. */
export function langFromText(cues: readonly Cue[]): LangCode | null {
	return langOfText(
		cues
			.slice(0, TEXT_SAMPLE)
			.map((cue) => cue.text)
			.join("\n"),
	);
}
