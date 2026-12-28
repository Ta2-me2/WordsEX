// Перелёт фразы между крупной строкой и нижней (этап 35): ↓ — та, что говорят сейчас,
// поднимается снизу и вырастает; ↑ с неё — опускается обратно. Летит каждое слово само: в нижней
// строке фраза в один ряд, в крупной бывает в два.

interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Кусок текста без пробелов внутри одного узла: слово, знак или пометка. */
interface Piece {
	node: Text;
	start: number;
	end: number;
	box: Box;
}

/** Откуда летим: места слов и плашки до смены текста. */
export interface Takeoff {
	boxes: Box[];
	plate: Box;
	/** Перевод прежней крупной фразы: гаснет на месте. */
	ru: { el: HTMLElement; box: Box } | null;
}

const boxOf = (el: Element | Range): Box => {
	const { left, top, width, height } = el.getBoundingClientRect();
	return { left, top, width, height };
};

function piecesOf(el: HTMLElement): Piece[] {
	const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	const pieces: Piece[] = [];
	for (let node = walk.nextNode(); node; node = walk.nextNode()) {
		const text = node as Text;
		for (const { index, 0: word } of text.data.matchAll(/\S+/g)) {
			const range = document.createRange();
			range.setStart(text, index);
			range.setEnd(text, index + word.length);
			const end = index + word.length;
			pieces.push({ node: text, start: index, end, box: boxOf(range) });
		}
	}
	return pieces;
}

/** `text` — строка, с которой взлетаем, `plate` — её подложка. */
export function takeoff(text: HTMLElement, plate: HTMLElement): Takeoff {
	const ru = plate.querySelector<HTMLElement>(".ru");
	return {
		boxes: piecesOf(text).map((piece) => piece.box),
		plate: boxOf(plate),
		ru: ru && { el: ru.cloneNode(true) as HTMLElement, box: boxOf(ru) },
	};
}

// Слово со своей обёрткой (`.w`, `.idiom`): цвет и свечение — как на месте посадки.
function copyOf({ node, start, end }: Piece, root: HTMLElement): HTMLElement {
	let copy: Node = document.createTextNode(node.data.slice(start, end));
	for (
		let el = node.parentElement;
		el && el !== root && !el.classList.contains("line");
		el = el.parentElement
	) {
		const wrap = el.cloneNode(false);
		wrap.appendChild(copy);
		copy = wrap;
	}
	const word = document.createElement("span");
	word.append(copy);
	return word;
}

const from = (a: Box, b: Box, x: number, y: number) =>
	`translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${x}, ${y})`;

/**
 * Слова летят в `text`, подложка — в `landing`. Сами они на это время не видны. Возвращает «сесть
 * сразу» или `null`: слова не сошлись, лететь нечему.
 */
export function fly(
	start: Takeoff,
	text: HTMLElement,
	landing: HTMLElement,
	cue: HTMLElement,
	timing: KeyframeAnimationOptions & { duration: number },
	done: () => void,
): (() => void) | null {
	const pieces = piecesOf(text);
	if (!pieces.length || pieces.length !== start.boxes.length) return null;
	const root = cue.getRootNode() as ShadowRoot;
	const host = root.host.getBoundingClientRect();
	const place = (el: HTMLElement, box: Box) =>
		Object.assign(el.style, {
			position: "absolute",
			margin: "0",
			left: `${box.left - host.left}px`,
			top: `${box.top - host.top}px`,
			transformOrigin: "0 0",
		});

	// Слепок плашки во весь плеер: размеры, шрифт и обводка у слов — свои, место — по замеру.
	const layer = cue.cloneNode(false) as HTMLElement;
	layer.removeAttribute("data-testid");
	layer.removeAttribute("data-tall");
	layer.dataset.ghost = "";
	layer.setAttribute("aria-hidden", "true");
	const fill = {
		...{ position: "absolute", inset: "0", width: "auto", height: "auto" },
		...{ maxWidth: "none", minHeight: "0", margin: "0", padding: "0" },
		...{ transform: "none", background: "none", display: "block" },
	};
	Object.assign(layer.style, fill);
	const back = document.createElement("div");
	const backBox = boxOf(landing);
	place(back, backBox);
	Object.assign(back.style, {
		width: `${backBox.width}px`,
		height: `${backBox.height}px`,
		borderRadius: "4px",
		background: "var(--plate)",
	});
	const line = text.cloneNode(false) as HTMLElement;
	line.removeAttribute("data-testid");
	Object.assign(line.style, fill);
	const words = pieces.map((piece) => copyOf(piece, text));
	for (const word of words)
		Object.assign(word.style, {
			...{ position: "absolute", left: "0", top: "0", whiteSpace: "pre" },
			transformOrigin: "0 0",
		});
	line.append(...words);
	layer.append(back, line);
	if (start.ru) {
		start.ru.el.removeAttribute("data-testid");
		place(start.ru.el, start.ru.box);
		start.ru.el.style.width = `${start.ru.box.width}px`;
		layer.append(start.ru.el);
	}
	root.append(layer);

	// Буквы внутри слова стоят не в его углу: сначала замер, потом место.
	const drawn = words.map((word) => {
		const own = boxOf(word);
		return { letters: piecesOf(word)[0]?.box ?? own, own };
	});
	words.forEach((word, i) => {
		const [piece, at, seen] = [pieces[i], start.boxes[i], drawn[i]];
		if (!piece || !at || !seen) return;
		const { box } = piece;
		word.style.left = `${box.left - seen.letters.left}px`;
		word.style.top = `${box.top - seen.letters.top}px`;
		const dx = seen.letters.left - seen.own.left;
		const dy = seen.letters.top - seen.own.top;
		const scale = box.height ? at.height / box.height : 1;
		word.style.transformOrigin = `${dx}px ${dy}px`;
		word.animate(
			[{ transform: from(at, box, scale, scale) }, { transform: "none" }],
			timing,
		);
	});
	const wide = backBox.width ? start.plate.width / backBox.width : 1;
	const high = backBox.height ? start.plate.height / backBox.height : 1;
	const last = back.animate(
		[
			{ transform: from(start.plate, backBox, wide, high) },
			{ transform: "none" },
		],
		timing,
	);
	start.ru?.el.animate([{ opacity: 1 }, { opacity: 0 }], {
		duration: timing.duration / 2,
		fill: "forwards",
	});
	const hidden = [
		text.animate([{ opacity: 0 }, { opacity: 0 }], timing),
		landing.animate(
			[{ backgroundColor: "transparent" }, { backgroundColor: "transparent" }],
			timing,
		),
	];
	const land = () => {
		for (const animation of hidden) animation.cancel();
		layer.remove();
	};
	last.onfinish = () => {
		land();
		done();
	};
	return land;
}
