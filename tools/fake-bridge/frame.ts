// Кадры Native Messaging: 4 байта длины (порядок байтов машины, на Mac — little-endian) + JSON.

export function encodeFrame(message: unknown): Buffer {
	const body = Buffer.from(JSON.stringify(message), "utf8");
	const head = Buffer.alloc(4);
	head.writeUInt32LE(body.length, 0);
	return Buffer.concat([head, body]);
}

/** Копит куски потока и отдаёт готовые сообщения. Неразбираемый JSON — `undefined`. */
export function createFrameReader(
	onMessage: (value: unknown) => void,
): (chunk: Buffer) => void {
	let buffer = Buffer.alloc(0);
	return (chunk) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length >= 4) {
			const size = buffer.readUInt32LE(0);
			if (buffer.length < 4 + size) return;
			const body = buffer.subarray(4, 4 + size).toString("utf8");
			buffer = buffer.subarray(4 + size);
			let value: unknown;
			try {
				value = JSON.parse(body);
			} catch {
				value = undefined;
			}
			onMessage(value);
		}
	};
}
