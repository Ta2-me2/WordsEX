import { useEffect, useState } from "preact/hooks";
import { browser } from "#imports";
import {
	AUTO_FIND_KEY,
	EXCLUDED_KEY,
	SITES_KEY,
} from "../../adapters/platforms/web/messages";
import { EXCLUDED_DEFAULT, hostList } from "../../adapters/platforms/web/sites";

/** Право на все сайты: его просят «Words EX on this site», настройка и пустая панель (F15). */
export const ALL_SITES = { origins: ["<all_urls>"] };

export interface SitesState {
	sites: string[];
	excluded: string[];
	/** Настройка «Find players on all sites»; без права она не действует. */
	auto: boolean;
	granted: boolean;
}

/** Включённые сайты, исключения, настройка и право (Л8); `null` — ещё не прочитаны. */
export function useSites(): SitesState | null {
	const [state, setState] = useState<SitesState | null>(null);
	useEffect(() => {
		const read = async () => {
			const [stored, granted] = await Promise.all([
				browser.storage.local.get([SITES_KEY, EXCLUDED_KEY, AUTO_FIND_KEY]),
				browser.permissions.contains(ALL_SITES),
			]);
			setState({
				sites: hostList(stored[SITES_KEY], []),
				excluded: hostList(stored[EXCLUDED_KEY], EXCLUDED_DEFAULT),
				auto: stored[AUTO_FIND_KEY] !== false,
				granted,
			});
		};
		const changed = (changes: Record<string, unknown>) => {
			if ([SITES_KEY, EXCLUDED_KEY, AUTO_FIND_KEY].some((k) => k in changes))
				void read();
		};
		const permission = () => void read();
		void read();
		browser.storage.local.onChanged.addListener(changed);
		browser.permissions.onAdded.addListener(permission);
		browser.permissions.onRemoved.addListener(permission);
		return () => {
			browser.storage.local.onChanged.removeListener(changed);
			browser.permissions.onAdded.removeListener(permission);
			browser.permissions.onRemoved.removeListener(permission);
		};
	}, []);
	return state;
}
