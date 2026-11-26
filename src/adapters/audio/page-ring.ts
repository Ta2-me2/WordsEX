import { browser } from "#imports";
import { t } from "../../core/i18n";
import { AUDIO_CHANNEL, type CollectRequest, RING_S } from "./collect";
import { downmix, PcmRing } from "./pcm";
import { closeRing, cutRing, type RingHeld } from "./ring-core";

// Звук вкладки без горячей клавиши (27j): Dia (и, может, другие браузеры на Chromium) не передаёт
// расширению его клавиши, а `tabCapture` без «вызова» расширения не работает. Тогда «Record»
// просит браузер поделиться этой вкладкой (`getDisplayMedia`, одно «Разрешить»), и кольцо живёт
// прямо на странице. Фон ведёт сбор как обычно, только `ring-*` шлёт сюда, а не в offscreen.

/**
 * Кусок звука за раз: ~85 мс при 48 кГц. Узел работает в основном потоке страницы, а он у
 * YouTube занят: мелкий кусок не успевали забрать — в звуке дыры. На границы клипа размер не
 * влияет: начало куска считается от времени проигрывания.
 */
const CHUNK = 4096;

let held: RingHeld | null = null;

/** Пользователь отказал или закрыл окно выбора — это не ошибка, а «нет». */
export const declined = (error: string) =>
	/NotAllowed|Permission denied|AbortError/i.test(error);

/**
 * Открыть кольцо на звуке этой вкладки. Только из обработчика нажатия: браузер спросит
 * разрешения. Звук вкладки на время сбора глушится, как у `tabCapture`.
 */
export async function openPageRing(): Promise<{ ok: boolean; error?: string }> {
	await closePageRing();
	let stream: MediaStream;
	try {
		stream = await navigator.mediaDevices.getDisplayMedia({
			video: { frameRate: 1 },
			// Без этого Chrome обрабатывает звук вкладки как микрофон (проверено на живом
			// YouTube): шумо- и эхоподавление, автоусиление, моно — «как слабый микрофон».
			audio: {
				suppressLocalAudioPlayback: true,
				echoCancellation: false,
				noiseSuppression: false,
				autoGainControl: false,
				channelCount: 2,
			},
			preferCurrentTab: true,
			selfBrowserSurface: "include",
			surfaceSwitching: "exclude",
			systemAudio: "exclude",
			monitorTypeSurfaces: "exclude",
		} as DisplayMediaStreamOptions);
	} catch (error) {
		return { ok: false, error: String(error) };
	}
	const stop = () => {
		for (const track of stream.getTracks()) track.stop();
	};
	const audio = stream.getAudioTracks();
	if (!audio.length) {
		stop();
		return {
			ok: false,
			error: t(
				"the tab was shared without its audio",
				"вкладкой поделились без звука",
			),
		};
	}
	const ctx = new AudioContext();
	const cleanup: (() => void)[] = [stop];
	try {
		await ctx.resume();
		const source = ctx.createMediaStreamSource(new MediaStream(audio));
		// Ворклет со страницы сайта не загрузить (CSP сайта): старый, но надёжный узел.
		const node = ctx.createScriptProcessor(CHUNK, 2, 1);
		const ring = new PcmRing(Math.round(RING_S * ctx.sampleRate));
		node.onaudioprocess = (e) => {
			const input = e.inputBuffer;
			const channels: Float32Array[] = [];
			for (let c = 0; c < input.numberOfChannels; c++)
				channels.push(input.getChannelData(c).slice());
			// Вход записан до вывода: два буфера назад от времени его проигрывания.
			const frame = Math.round(e.playbackTime * ctx.sampleRate) - 2 * CHUNK;
			ring.write(Math.max(0, frame), downmix(channels));
		};
		source.connect(node);
		node.connect(ctx.destination);
		cleanup.push(() => {
			node.onaudioprocess = null;
			source.disconnect();
			node.disconnect();
		});
		// Остановили показ кнопкой браузера — кольцо закрыто, сбор кончится ошибками клипов.
		for (const track of audio)
			track.addEventListener("ended", () => void closePageRing());
		held = { ctx, ring, cleanup };
		return { ok: true };
	} catch (error) {
		await closeRing({ ctx, ring: new PcmRing(1), cleanup });
		return { ok: false, error: String(error) };
	}
}

export async function closePageRing() {
	const current = held;
	held = null;
	await closeRing(current);
}

/**
 * Кольцо на звуке вкладки — из верхней страницы (Л6): в чужом iframe `getDisplayMedia` запрещён
 * политикой `display-capture`, а нажатие в кадре засчитывается и всем его предкам. Звук вкладки
 * один, откуда бы ни делился.
 */
export async function openTabRing(): Promise<{ ok: boolean; error?: string }> {
	if (window === window.top) return openPageRing();
	const answer = (await browser.runtime
		.sendMessage({
			channel: AUDIO_CHANNEL,
			op: "page-ring-open",
		} satisfies CollectRequest)
		.catch((error: unknown) => ({ ok: false, error: String(error) }))) as
		| { ok: boolean; error?: string }
		| undefined;
	return answer ?? { ok: false, error: "верхняя страница не ответила" };
}

let served = false;

/**
 * `ring-*` от фона, когда сбор идёт через звук страницы. Фон шлёт их всем кадрам вкладки —
 * отвечает тот, у кого кольцо открыто (Л6: на любом сайте оно в верхней странице, а сбор — в
 * кадре плеера). Верхняя страница ещё открывает кольцо по просьбе кадра (`page-ring-open`).
 * Повторный вызов ничего не добавляет.
 */
export function servePageRing() {
	if (served) return;
	served = true;
	browser.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
		const req = msg as CollectRequest | undefined;
		if (req?.channel !== AUDIO_CHANNEL) return;
		if (req.op === "page-ring-open") {
			if (window !== window.top) return;
			void openPageRing().then(sendResponse, (error: unknown) =>
				sendResponse({ ok: false, error: String(error) }),
			);
			return true;
		}
		if (!held) return;
		if (req.op === "ring-open") {
			if (req.source !== "page") return;
			sendResponse({ ok: true, sampleRate: held.ctx.sampleRate });
			return;
		}
		if (req.op === "ring-cut")
			void cutRing(held, req).then(sendResponse, (error: unknown) =>
				sendResponse({ ok: false, error: String(error) }),
			);
		else if (req.op === "ring-close")
			void closePageRing().then(() => sendResponse({ ok: true }));
		else return;
		return true;
	});
}
