// Кадр учебного ролика (этап 37): нарисованная дорога на рассвете. Слои едут с разной скоростью,
// на паузе стоят. Временный — до своего настоящего ролика.

const W = 1600;

/** Слой из двух одинаковых кусков встык: уехал на ширину куска — начал сначала. */
function Layer({ name, d, fill }: { name: string; d: string; fill: string }) {
	return (
		<g class={`layer ${name}`}>
			<path d={d} fill={fill} />
			<path d={d} fill={fill} transform={`translate(${W} 0)`} />
		</g>
	);
}

const FAR =
	"M0 560 L110 470 L190 520 L330 372 L420 452 L500 410 L640 520 L760 430 L860 492 L1010 340 L1130 456 L1230 408 L1370 512 L1480 452 L1600 560 V900 H0 Z";
const SNOW =
	"M330 372 L372 409 L346 420 L326 404 L300 420 L288 414 Z M1010 340 L1058 387 L1030 398 L1006 380 L976 400 L962 392 Z";
const MID =
	"M0 600 C120 556 200 540 320 572 S560 622 700 584 S960 536 1100 574 S1420 640 1600 600 V900 H0 Z";
const NEAR =
	"M0 668 C180 640 300 640 460 662 S800 690 980 660 S1380 640 1600 668 V900 H0 Z";

/** Ели вдоль дороги: место, рост. */
const TREES: [number, number][] = [
	[60, 78],
	[130, 104],
	[420, 90],
	[640, 70],
	[705, 112],
	[1010, 84],
	[1240, 108],
	[1310, 74],
	[1520, 92],
];
const PINES = TREES.map(
	([x, h]) =>
		`M${x} ${686 - h} l${h * 0.17} ${h * 0.4} h-${h * 0.07} l${h * 0.16} ${h * 0.34} h-${h * 0.08} l${h * 0.14} ${h * 0.3} h-${h * 0.64} l${h * 0.14} -${h * 0.3} h-${h * 0.08} l${h * 0.16} -${h * 0.34} h-${h * 0.07} Z`,
).join(" ");

const DASHES = Array.from({ length: 11 }, (_, i) => i * 160);

function Wheel({ x }: { x: number }) {
	return (
		<g transform={`translate(${x} 58)`}>
			<circle r="19" fill="#15131c" />
			<g class="wheel">
				<circle r="9" fill="#b9b6c8" />
				<path d="M-9 0H9M0-9V9" stroke="#5d5a6e" stroke-width="2.5" />
			</g>
		</g>
	);
}

export function Scenery() {
	return (
		<svg
			class="scenery"
			viewBox="0 0 1600 900"
			preserveAspectRatio="xMidYMid slice"
			aria-hidden="true"
		>
			<defs>
				<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stop-color="#1d2450" />
					<stop offset=".34" stop-color="#6b4a86" />
					<stop offset=".56" stop-color="#e98a72" />
					<stop offset=".68" stop-color="#ffd49a" />
				</linearGradient>
				<radialGradient id="glow">
					<stop offset="0" stop-color="#fff3cf" stop-opacity=".95" />
					<stop offset=".3" stop-color="#ffd48f" stop-opacity=".5" />
					<stop offset="1" stop-color="#ffb27a" stop-opacity="0" />
				</radialGradient>
				<linearGradient id="beam" x1="0" y1="0" x2="1" y2="0">
					<stop offset="0" stop-color="#fff2c4" stop-opacity=".55" />
					<stop offset="1" stop-color="#fff2c4" stop-opacity="0" />
				</linearGradient>
			</defs>
			<rect width="1600" height="900" fill="url(#sky)" />
			<circle cx="1120" cy="520" r="330" fill="url(#glow)" />
			<circle cx="1120" cy="520" r="54" fill="#fff4d6" />
			<Layer name="far" d={FAR} fill="#6d5688" />
			<Layer name="far" d={SNOW} fill="#e9cfdc" />
			<Layer name="mid" d={MID} fill="#493b68" />
			<Layer name="near" d={NEAR} fill="#2c2748" />
			<Layer name="trees" d={PINES} fill="#1b1a33" />
			<rect y="686" width="1600" height="214" fill="#23212f" />
			<rect y="686" width="1600" height="5" fill="#8c7f92" opacity=".55" />
			<g class="dashes">
				{DASHES.map((x) => (
					<rect
						key={x}
						x={x}
						y="778"
						width="86"
						height="7"
						rx="3"
						fill="#efe6cf"
						opacity=".7"
					/>
				))}
			</g>
			<g transform="translate(560 690)">
				<path d="M208 34 L520 10 V84 L208 50 Z" fill="url(#beam)" />
				<g class="car">
					<path
						d="M4 52 C2 34 10 26 34 24 L62 4 C66 1 70 0 76 0 H134 C141 0 146 2 150 6 L172 24 L200 29 C210 31 213 37 212 46 L210 56 C209 60 207 62 202 62 H14 C7 62 5 58 4 52 Z"
						fill="#e4564f"
					/>
					<path
						d="M48 25 L68 9 C70 7 72 7 75 7 H100 V25 Z M107 7 H132 C137 7 140 8 143 11 L158 25 H107 Z"
						fill="#ffe2b8"
					/>
					<rect x="202" y="33" width="10" height="9" rx="3" fill="#fff6d8" />
					<rect x="3" y="34" width="7" height="9" rx="2" fill="#ff9a86" />
					<Wheel x={48} />
					<Wheel x={166} />
				</g>
			</g>
		</svg>
	);
}
