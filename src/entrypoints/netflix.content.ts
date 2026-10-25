import { defineContentScript } from "#imports";

export default defineContentScript({
	matches: ["*://*.netflix.com/*"],
	main() {
		console.info("[Words EX] netflix.content");
	},
});
