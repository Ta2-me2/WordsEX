/**
 * Сколько панель управления занимает над низом плеера, px. Нет панели или она без высоты — 0.
 */
export function insetOf(player: Element, panel: Element | null): number {
	const box = panel?.getBoundingClientRect();
	if (!box?.height) return 0;
	return Math.max(
		0,
		Math.round(player.getBoundingClientRect().bottom - box.top),
	);
}

/**
 * Замер панели: сразу и потом не чаще раза в кадр, сколько бы смен DOM ни пришло. `cb` зовётся,
 * только когда высота другая. Возвращает «панель могла измениться».
 */
export function watchInset(
	measure: () => number,
	cb: (inset: number) => void,
): () => void {
	let last = -1;
	let queued = false;
	const run = () => {
		queued = false;
		const inset = measure();
		if (inset === last) return;
		last = inset;
		cb(inset);
	};
	run();
	return () => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(run);
	};
}
