// ИИ-компаньон Words в попапе (27c): облако с глазами, как в Words (`CompanionBody.swift`,
// `CompanionView.swift`). Числа формы и глаз — оттуда, в единичном квадрате ×100.
// Настроение — только поза: «думает» (глаза вверх-влево, наклон) и «говорит» (смотрит на текст).

export type CompanionMood = "thinking" | "talking" | "puzzled";

// Семь кругов — силуэт: их объединение, без швов.
const LOBES: [number, number, number][] = [
	[34.5, 30.0, 20.5],
	[62.5, 26.8, 22.5],
	[79.0, 47.0, 20.5],
	[65.5, 70.0, 20.5],
	[38.5, 72.2, 19.0],
	[21.5, 51.2, 19.5],
	[50.0, 50.0, 28.5],
];

// Глаза: центры по x, центр по y, ширина и высота капсулы.
const EYE = { left: 37.6, right: 68.9, y: 41.1, w: 16.8, h: 25.1 };

function Eye({ x }: { x: number }) {
	const { y, w, h } = EYE;
	const pw = w * 0.74;
	const ph = h * 0.7;
	return (
		<g class="eye" style={{ transformOrigin: `${x}px ${y}px` }}>
			<rect
				x={x - w / 2}
				y={y - h / 2}
				width={w}
				height={h}
				rx={w / 2}
				fill="#fff"
			/>
			<g class="pupil">
				<rect
					x={x - pw / 2}
					y={y - ph / 2 - h * 0.03}
					width={pw}
					height={ph}
					rx={pw / 2}
					fill="#0f0f14"
				/>
				<circle
					cx={x - pw / 2 + w * 0.1 + w * 0.105}
					cy={y - ph / 2 - h * 0.03 + h * 0.09 + w * 0.105}
					r={w * 0.105}
					fill="rgba(255,255,255,0.92)"
				/>
			</g>
		</g>
	);
}

/** Компаньон: `size` — сторона в px. Анимации — в CSS (`COMPANION_STYLE`). */
export function Companion({
	mood,
	size = 34,
}: {
	mood: CompanionMood;
	size?: number;
}) {
	const lobes = LOBES.map(([cx, cy, r]) => (
		<circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />
	));
	return (
		<svg
			class="buddy"
			data-mood={mood}
			data-testid="companion"
			viewBox="0 0 100 100"
			width={size}
			height={size}
			aria-hidden="true"
		>
			<defs>
				<clipPath id="wx-cloud">{lobes}</clipPath>
				<linearGradient id="wx-down" x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stop-color="#B7E7FD" />
					<stop offset="0.22" stop-color="#90D6F8" />
					<stop offset="0.46" stop-color="#95C6F1" />
					<stop offset="0.72" stop-color="#D5BEEC" />
					<stop offset="1" stop-color="#E299D0" />
				</linearGradient>
				<radialGradient id="wx-flush" cx="0.58" cy="0.95" r="0.55">
					<stop offset="0" stop-color="#EE99C2" stop-opacity="0.85" />
					<stop offset="0.5" stop-color="#E299D0" stop-opacity="0.45" />
					<stop offset="1" stop-color="#E299D0" stop-opacity="0" />
				</radialGradient>
				<radialGradient id="wx-light" cx="0.62" cy="0.14" r="0.62">
					<stop offset="0" stop-color="#fff" stop-opacity="0.22" />
					<stop offset="1" stop-color="#fff" stop-opacity="0" />
				</radialGradient>
				<radialGradient id="wx-shade" cx="0.10" cy="0.46" r="0.52">
					<stop offset="0" stop-color="#6FC3EF" stop-opacity="0.42" />
					<stop offset="1" stop-color="#6FC3EF" stop-opacity="0" />
				</radialGradient>
			</defs>
			<g class="body">
				<g clip-path="url(#wx-cloud)">
					<rect width="100" height="100" fill="url(#wx-down)" />
					<rect width="100" height="100" fill="url(#wx-flush)" />
					<rect width="100" height="100" fill="url(#wx-light)" />
					<rect width="100" height="100" fill="url(#wx-shade)" />
				</g>
				<Eye x={EYE.left} />
				<Eye x={EYE.right} />
			</g>
		</svg>
	);
}

/** Стили компаньона: живёт сам — дышит, моргает; поза — по `data-mood`. */
export const COMPANION_STYLE = `
.buddy { flex: none; overflow: visible; animation: buddy-in 0.32s cubic-bezier(.34,1.56,.64,1) both; }
.buddy .body { transform-origin: 50% 100%; animation: buddy-bob 3.6s ease-in-out infinite; }
.buddy .eye { animation: buddy-blink 4.2s infinite; }
.buddy .pupil { transition: transform 0.35s ease; }
.buddy[data-mood="thinking"] .body { animation: buddy-think 2.1s ease-in-out infinite; }
.buddy[data-mood="thinking"] .eye { transform: scaleY(0.72); animation: none; }
.buddy[data-mood="thinking"] .pupil { transform: translate(-1.6px, -2px); }
.buddy[data-mood="talking"] .pupil { transform: translate(1.2px, 0.4px); }
.buddy[data-mood="puzzled"] .body { transform: rotate(9deg); animation: none; }
.buddy[data-mood="puzzled"] .pupil { transform: translate(0.6px, -0.2px); }
@keyframes buddy-in { from { transform: scale(0.3); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes buddy-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@keyframes buddy-think {
	0%, 100% { transform: rotate(-5deg) translateY(0); }
	50% { transform: rotate(-3deg) translateY(-2px); }
}
@keyframes buddy-blink { 0%, 92%, 100% { transform: scaleY(1); } 95% { transform: scaleY(0.08); } }
@media (prefers-reduced-motion: reduce) {
	.buddy, .buddy .body, .buddy .eye { animation: none; }
}`;
