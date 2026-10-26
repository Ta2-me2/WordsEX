import { browser, defineBackground } from "#imports";
import { openDb } from "../db/schema";
import { serveDb } from "../db/serve";

export default defineBackground(() => {
	console.info("[Words EX] background");
	browser.sidePanel
		.setPanelBehavior({ openPanelOnActionClick: true })
		.catch(console.error);
	serveDb(openDb());
});
