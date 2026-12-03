import type { Signal } from "@preact/signals";
import type { Command } from "../runner";
import type { TalkCommand } from "../talk";

export interface HelpItem {
	id: string;
	command: Command | TalkCommand;
	label: string;
	keys: string;
	title?: string;
	/** Новая группа: черта сверху. */
	apart?: boolean;
}

/** Помощь по случаю — в меню над рядом кнопок; клавиши работают и без него. */
export function HelpMenu({
	open,
	label,
	title,
	items,
	onPick,
}: {
	open: Signal<boolean>;
	label: string;
	title?: string;
	items: readonly HelpItem[];
	onPick(command: Command | TalkCommand): void;
}) {
	return (
		<div class="help">
			<button
				type="button"
				data-testid="practice-help"
				aria-expanded={open.value}
				aria-label={title}
				title={title}
				onClick={() => {
					open.value = !open.peek();
				}}
			>
				{label}
				{/* У «⋯» с подписью `title` меню видно и так. */}
				{!title && <span class="chevron" aria-hidden="true" />}
			</button>
			{open.value && (
				<div class="menu" data-testid="practice-menu">
					{items.map(({ id, command, keys, apart, ...item }) => (
						<button
							type="button"
							key={id}
							class={apart ? "apart" : undefined}
							data-testid={`practice-${id}`}
							title={item.title}
							onClick={() => onPick(command)}
						>
							<span>{item.label}</span>
							<kbd>{keys}</kbd>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
