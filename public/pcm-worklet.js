// AudioWorklet (F8): каждый квант — копия каналов входа в основной поток. Выход — тишина.
class PcmTap extends AudioWorkletProcessor {
	process(inputs) {
		const input = inputs[0];
		if (input?.length) this.port.postMessage(input.map((ch) => ch.slice()));
		return true;
	}
}
registerProcessor("words-ex-pcm", PcmTap);

// Кольцо (этап 22): кадр начала кванта — по нему звук ложится в кольцо без дыр и сдвигов.
class PcmRingTap extends AudioWorkletProcessor {
	process(inputs) {
		const input = inputs[0];
		if (input?.length)
			this.port.postMessage({
				frame: currentFrame,
				channels: input.map((ch) => ch.slice()),
			});
		return true;
	}
}
registerProcessor("words-ex-pcm-ring", PcmRingTap);
