import { defineContentScript } from "#imports";

// MAIN world на document_start: отсюда будем перехватывать данные плеера раньше страницы.
export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	world: "MAIN",
	runAt: "document_start",
	main() {
		console.info("[Words EX] youtube.main");
	},
});
