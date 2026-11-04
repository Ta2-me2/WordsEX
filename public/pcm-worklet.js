// AudioWorklet (F8): каждый квант уходит в основной поток вместе с номером кадра — по нему звук
// ложится в кольцо без дыр и сдвигов. Выход — тишина.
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
