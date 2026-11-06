interface ImportMetaEnv {
	/** Сборка для E2E (`npm run e2e`): подделка переводчика вместо Chrome Translator. */
	readonly WXT_E2E?: string;
}

// Vite: картинка с `?inline` — строка data-URL.
declare module "*.png?inline" {
	const src: string;
	export default src;
}
