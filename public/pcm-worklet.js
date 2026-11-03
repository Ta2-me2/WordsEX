// AudioWorklet (F8): каждый квант — копия каналов входа в основной поток. Выход — тишина.
class PcmTap extends AudioWorkletProcessor {
	process(inputs) {
		const input = inputs[0];
		if (input?.length) this.port.postMessage(input.map((ch) => ch.slice()));
		return true;
	}
}
registerProcessor("words-ex-pcm", PcmTap);
