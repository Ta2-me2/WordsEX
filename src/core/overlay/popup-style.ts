/** Стили попапа слова: общие у субтитров и игры (F16). */
export const POPUP_STYLE = `/* Попап — над словами (z-index): приглушённые слова (opacity) рисуются слоем поверх
   непозиционированного соседа и перехватывали мышь на пути к попапу. */
.pop {
	position: absolute; z-index: 3; transform: translate(-50%, calc(-100% - 10px));
	width: max-content; max-width: 16em; padding: 0.35em 0.8em; border-radius: 8px;
	background: #2563eb; color: #fff; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
	pointer-events: auto; text-align: center; white-space: normal;
	font: 500 20px/1.4 system-ui, sans-serif;
}
.pop .note { font-style: italic; opacity: 0.8; }
/* Начальная форма с родом (Я6b): мелкая приглушённая строка над переводами. */
.pop .word-lemma { font: 400 15px/1.35 system-ui, sans-serif; opacity: 0.75; }
/* Словарь языка грузится (Я6): мелкая приглушённая строка под переводом. */
.pop .dict-progress { font: 400 14px/1.35 system-ui, sans-serif; opacity: 0.75; font-variant-numeric: tabular-nums; }
/* Идиома (этап 16): выражение и значение над переводами слова, под чертой — само слово. */
.pop .idiom-card { padding-bottom: 0.3em; margin-bottom: 0.3em; border-bottom: 1px solid rgba(255, 255, 255, 0.35); }
.pop .idiom-expr { font-weight: 700; }
.pop .idiom-meaning { font: 400 17px/1.35 system-ui, sans-serif; }
.pop[data-idiom], .pop[data-phrase] { max-width: 22em; }
/* Объяснение реплики (этап 15): по клику по слову попап шире, текст слева. */
.pop[data-wide] { max-width: 22em; }
:is(.pop, .talk) .explanation {
	display: flex; align-items: flex-start; gap: 0.5em;
	margin-top: 0.35em; padding-top: 0.4em; border-top: 1px solid rgba(255, 255, 255, 0.35);
	text-align: start; font: 400 16px/1.4 system-ui, sans-serif;
}
/* Ответ компаньона (27c): реплика рядом с ним, появляется вместе с первыми словами. */
:is(.pop, .talk) .thread {
	flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.4em;
	max-height: 14em; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin;
}
:is(.pop, .talk) .say { padding-top: 0.1em; animation: say-in 0.18s ease-out both; }
/* Компаньон думает (27c): три точки по очереди подпрыгивают рядом с ним. */
/* По середине компаньона (34 px): точки на уровне его глаз. */
:is(.pop, .talk) .dots { display: flex; gap: 0.3em; padding: 0.95em 0.1em 0.5em; animation: say-in 0.18s ease-out both; }
:is(.pop, .talk) .dots i {
	width: 0.38em; height: 0.38em; border-radius: 50%; background: rgba(255, 255, 255, 0.85);
	animation: dot-bounce 1.1s ease-in-out infinite;
}
:is(.pop, .talk) .dots i:nth-child(2) { animation-delay: 0.15s; }
:is(.pop, .talk) .dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes dot-bounce {
	0%, 60%, 100% { transform: translateY(0); opacity: 0.45; }
	30% { transform: translateY(-0.3em); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) { :is(.pop, .talk) .dots i { animation: none; } }
/* Клик по ответу — мини-чат (27d): подсказка только при наведении, карточка не шумит. */
:is(.pop, .talk) .say[data-askable] { cursor: pointer; margin: -0.15em -0.35em; padding: 0.25em 0.35em 0.15em; border-radius: 6px; }
:is(.pop, .talk) .say[data-askable]:hover { background: rgba(255, 255, 255, 0.12); }
:is(.pop, .talk) .say[data-askable]:hover::after {
	content: attr(data-askable) " ›"; display: block; margin-top: 0.2em; font-size: 12px; opacity: 0.75;
}
.pop[data-chat] { max-width: 24em; }
:is(.pop, .talk) .q {
	align-self: flex-end; max-width: 85%; padding: 0.2em 0.6em; border-radius: 10px 10px 2px 10px;
	background: rgba(255, 255, 255, 0.18); font-size: 15px; animation: say-in 0.18s ease-out both;
}
:is(.pop, .talk) .ask {
	all: unset; box-sizing: border-box; width: 100%; margin-top: 0.1em; padding: 0.35em 0.6em;
	border-radius: 8px; background: rgba(0, 0, 0, 0.24); color: #fff; cursor: text;
	font: 400 15px/1.3 system-ui, sans-serif; user-select: text; -webkit-user-select: text;
}
:is(.pop, .talk) .ask::placeholder { color: rgba(255, 255, 255, 0.6); }
@keyframes say-in { from { opacity: 0; transform: translateX(-4px); } to { opacity: 1; transform: none; } }
/* Низ попапа (F6, этап 17): «+», после сохранения ✓ в зелёной рамке. Рамка вспыхивает один раз. */
.pop .foot {
	all: unset; box-sizing: border-box; display: block; cursor: pointer; text-align: center;
	width: calc(100% + 1.6em); margin: 0.35em -0.8em -0.35em; padding: 0.05em 0;
	border-top: 1px solid rgba(255, 255, 255, 0.35); border-radius: 0 0 8px 8px;
	font: 600 20px/1.3 system-ui, sans-serif;
}
.pop .foot:hover { background: rgba(255, 255, 255, 0.16); }
.pop .foot[data-saved] {
	background: none; border-top-color: transparent; color: #39ff8a;
	box-shadow: inset 0 0 0 1.5px #39ff8a;
}
.pop .foot[data-saved]:hover { background: rgba(57, 255, 138, 0.14); }
.pop .foot[disabled] { cursor: default; opacity: 0.7; }
.pop .foot[data-fresh] { animation: saved-glow 0.9s ease-out; }
@keyframes saved-glow {
	from { box-shadow: inset 0 0 0 2px #39ff8a, 0 0 18px 3px rgba(57, 255, 138, 0.9); }
	to { box-shadow: inset 0 0 0 1.5px #39ff8a, 0 0 0 0 rgba(57, 255, 138, 0); }
}
/* Хвостик к слову. */
.pop::before {
	content: ""; position: absolute; left: 50%; top: 100%; transform: translateX(-50%);
	border: 7px solid transparent; border-top-color: #2563eb;
}
/* Мостик до слова: мышь проходит щель между словом и попапом, не уходя с него. */
.pop::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 12px; }
`;
