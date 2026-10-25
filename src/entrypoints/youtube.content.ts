import { defineContentScript } from "#imports";

export default defineContentScript({
	matches: ["*://*.youtube.com/*"],
	main() {
		console.info("[Words EX] youtube.content");
	},
});
