import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createFrameReader, encodeFrame } from "./frame.ts";
import { handle } from "./handle.ts";

// Точка входа поддельного `words-bridge`: stdin/stdout по Native Messaging.
// В stdout — только кадры; отладка — в `log.jsonl`.
const dataDir = process.argv[2] ?? "";
mkdirSync(dataDir, { recursive: true });
appendFileSync(
	join(dataDir, "log.jsonl"),
	`${JSON.stringify({ at: Date.now(), op: "start", pid: process.pid })}\n`,
);
process.stdin.on(
	"data",
	createFrameReader((message) => {
		process.stdout.write(encodeFrame(handle(message, dataDir)));
	}),
);
process.stdin.on("end", () => process.exit(0));
