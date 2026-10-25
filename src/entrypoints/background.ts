import { browser, defineBackground } from "#imports";

export default defineBackground(() => {
	console.info("[Words EX] background");
	browser.sidePanel
		.setPanelBehavior({ openPanelOnActionClick: true })
		.catch(console.error);
});
