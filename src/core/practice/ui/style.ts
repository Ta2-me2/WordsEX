export const STYLE = `
:host { --bg: #fff; --fg: #0f0f0f; --chip: rgba(0, 0, 0, 0.05); --line: rgba(0, 0, 0, 0.2); }
:host([data-theme="dark"]) { --bg: #0f0f0f; --fg: #f1f1f1; --chip: rgba(255, 255, 255, 0.1); --line: rgba(255, 255, 255, 0.25); }
.root {
	display: flex; flex-direction: column; height: 100%; box-sizing: border-box; overflow: auto;
	padding: 16px 24px; outline: none; color: var(--fg); background: var(--bg);
	font: 400 16px/1.4 Roboto, system-ui, sans-serif;
}
header { display: flex; align-items: center; gap: 16px; }
h1 {
	flex: 1; min-width: 0; margin: 0; font-size: 18px; font-weight: 500;
	overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
button {
	flex: none; height: 36px; padding: 0 16px; border: 0; border-radius: 18px; cursor: pointer;
	font: 500 14px Roboto, system-ui, sans-serif; color: inherit; background: var(--chip);
}
button:focus-visible { outline: 2px solid currentColor; }
p { margin: auto; }
.progress { flex: none; opacity: 0.7; font-size: 14px; font-variant-numeric: tabular-nums; }
button[aria-pressed="true"] { color: var(--bg); background: var(--fg); }
button.main { color: #fff; background: #065fd4; }
button:disabled { opacity: 0.4; cursor: default; }
.body {
	flex: 1 0 auto; display: flex; flex-direction: column; align-items: center;
	justify-content: center; gap: 16px; padding: 16px 0;
}
.body p { margin: 0; text-align: center; }
.passing { opacity: 0.6; font-size: 19px; white-space: pre-line; }
.warn { color: #c77700; }
fieldset {
	display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px;
	margin: 0; padding: 0; border: 0;
}
legend { float: left; margin-right: 4px; padding: 0; font-size: 14px; opacity: 0.7; }
.words { display: flex; flex-wrap: wrap; justify-content: center; gap: 18px 12px; }
.word { position: relative; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.word textarea, .word .text {
	box-sizing: border-box; height: 37px; padding: 5px 8px;
	font-family: inherit; font-size: 19px; font-weight: 500; line-height: 26px;
}
.word textarea {
	width: 100%; margin: 0; border: 0; border-bottom: 1px solid var(--line);
	border-radius: 6px 6px 0 0; outline: none; resize: none; overflow: hidden; text-align: center;
	color: inherit; background: var(--chip);
}
.word textarea:focus { border-bottom: 2px solid #3ea6ff; }
.hint { font: 12px ui-monospace, Menlo, monospace; letter-spacing: 1px; opacity: 0.6; }
.word[data-mark] .text {
	width: 100%; text-align: center; border-bottom: 2px solid currentColor; background: var(--chip);
}
.word[data-mark="right"] .text, .expected { color: #2ba640; }
.word[data-mark="almost"] .text { color: #c77700; }
.word:is([data-mark="wrong"], [data-mark="missing"]) .text, .extra { color: #e5484d; }
.sound { opacity: 0.45; }
button.mute {
	position: absolute; top: 0; right: 0; width: 18px; height: 18px; padding: 0;
	font-size: 10px; line-height: 18px; opacity: 0; background: none; transition: opacity 0.15s;
}
.word:hover button.mute { opacity: 0.4; }
.word button.mute:is(:hover, :focus-visible) { opacity: 0.9; }
button.chip {
	height: 28px; padding: 0 12px; max-width: 260px; overflow: hidden;
	text-overflow: ellipsis; white-space: nowrap; font-weight: 400;
}
.expected { min-height: 20px; font-size: 14px; font-weight: 500; }
/* Низкое окно: «Убрано здесь» и настройки — без прокрутки. */
@media (max-height: 760px) {
	.root { padding: 10px 24px; }
	.summary { gap: 10px; }
	.score b { font-size: 30px; }
	.figures { padding-top: 8px; }
	.body { gap: 8px; padding: 8px 0; }
	fieldset button { height: 30px; }
	fieldset button.chip { height: 26px; }
}
.summary { width: min(640px, 100%); display: flex; flex-direction: column; gap: 16px; }
.score { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; }
.score b { font-size: 40px; font-weight: 500; line-height: 1; }
.score em { margin-left: auto; font-style: normal; font-size: 14px; opacity: 0.7; }
.strip { display: flex; gap: 2px; height: 20px; }
.strip i { flex: 1 1 0; min-width: 2px; border-radius: 3px; }
[data-kind="right"] { background: #2ba640; }
[data-kind="help"] { background: #e5a100; }
[data-kind="wrong"] { background: #e5484d; }
.kinds, .figures { display: flex; flex-wrap: wrap; gap: 4px 28px; font-size: 14px; }
.kinds i { display: inline-block; width: 10px; height: 10px; margin-right: 8px; border-radius: 3px; }
.kinds b { font-size: 16px; font-weight: 500; }
.figures { justify-content: space-between; padding-top: 14px; border-top: 1px solid var(--line); }
.figures b { display: block; font-size: 20px; font-weight: 500; }
.figures span { opacity: 0.7; }
.quiet button { background: none; }
.quiet button:hover, .quiet button[aria-expanded="true"] { background: var(--chip); }
.quiet button.main { background: #065fd4; }
.quiet button[aria-pressed="true"] { background: var(--fg); }
.help { position: relative; }
.menu {
	position: absolute; bottom: calc(100% + 8px); left: 50%; z-index: 1; box-sizing: border-box;
	width: 220px; padding: 6px; transform: translateX(-50%);
	border: 1px solid var(--line); border-radius: 12px; background: var(--bg);
}
.menu button {
	display: flex; align-items: center; justify-content: space-between; width: 100%; height: 32px;
	padding: 0 10px; border-radius: 8px; font-weight: 400;
}
.menu button.apart { margin-top: 9px; }
.menu button.apart::before {
	content: ""; position: absolute; left: 6px; right: 6px; margin-top: -41px; height: 1px;
	background: var(--line);
}
.chevron {
	display: inline-block; width: 6px; height: 6px; margin-left: 8px; translate: 0 1px;
	border: solid currentColor; border-width: 1.5px 0 0 1.5px; rotate: 45deg;
}
[aria-expanded="true"] .chevron { translate: 0 -2px; rotate: 225deg; }
kbd { font: inherit; opacity: 0.6; }
footer {
	position: sticky; bottom: 0; display: flex; align-items: center; justify-content: center;
	flex-wrap: wrap; gap: 8px; padding: 8px 0; background: var(--bg);
}
`;
