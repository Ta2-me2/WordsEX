import { useEffect, useState } from "preact/hooks";
import {
	ANTHROPIC_KEY,
	DEFAULT_PROVIDER,
	extensionSettings,
	isProvider,
	PAID_CONFIRM_KEY,
	PROVIDER_KEY,
	type Provider,
} from "../../adapters/settings";

const PROVIDERS: { id: Provider; label: string; hint: string }[] = [
	{
		id: "chrome",
		label: "Chrome",
		hint: "Без ключа, на устройстве. Только фразы: без идиом и контекста.",
	},
	{
		id: "anthropic",
		label: "Claude Haiku 5.5",
		hint: "Нужен ключ Anthropic. Контекст серии, имена, идиомы; ≈ $0,02 за серию.",
	},
];

/** Хвост ключа: видно, какой сохранён, а сам ключ на экран не попадает. */
const tail = (key: string) => `…${key.slice(-4)}`;

/** «Настройки» (F12): провайдер, ключ и вопрос перед платным переводом; остальное — этап 27. */
export function Settings() {
	const store = extensionSettings();
	const [provider, setProvider] = useState<Provider>(DEFAULT_PROVIDER);
	const [saved, setSaved] = useState<string>("");
	const [key, setKey] = useState("");
	const [confirm, setConfirm] = useState(true);
	// До прочтения сохранённого поля неактивны: иначе чтение затрёт то, что успели выбрать.
	const [loaded, setLoaded] = useState(false);
	const [note, setNote] = useState("");

	useEffect(() => {
		void Promise.all([
			store.get(PROVIDER_KEY),
			store.get(ANTHROPIC_KEY),
			store.get(PAID_CONFIRM_KEY),
		]).then(([p, k, c]) => {
			if (isProvider(p)) setProvider(p);
			if (typeof k === "string") setSaved(k);
			setConfirm(c !== false);
			setLoaded(true);
		});
	}, []);

	const save = async (event: Event) => {
		event.preventDefault();
		const nextKey = key.trim() || saved;
		await store.set(PROVIDER_KEY, provider);
		await store.set(PAID_CONFIRM_KEY, confirm);
		if (key.trim()) await store.set(ANTHROPIC_KEY, nextKey);
		setSaved(nextKey);
		setKey("");
		setNote(
			provider === "anthropic" && !nextKey
				? "Сохранено, но без ключа Claude переводить не будет."
				: "Сохранено. Открытые вкладки переключатся сами.",
		);
	};

	return (
		<form onSubmit={save} data-testid="settings">
			<fieldset disabled={!loaded}>
				<legend>Перевод</legend>
				{PROVIDERS.map((p) => (
					<label key={p.id} class="option">
						<input
							type="radio"
							name="provider"
							value={p.id}
							data-testid={`provider-${p.id}`}
							checked={provider === p.id}
							onChange={() => setProvider(p.id)}
						/>
						<span>
							{p.label}
							<small>{p.hint}</small>
						</span>
					</label>
				))}
			</fieldset>
			<label class="field">
				<span>Ключ Anthropic</span>
				<input
					type="password"
					autocomplete="off"
					spellcheck={false}
					data-testid="anthropic-key"
					placeholder={saved ? `сохранён ${tail(saved)}` : "sk-ant-…"}
					value={key}
					onInput={(e) => setKey(e.currentTarget.value)}
				/>
				<small>
					Хранится только в этом браузере и уходит только в Anthropic.
				</small>
			</label>
			<label class="option">
				<input
					type="checkbox"
					data-testid="paid-confirm"
					disabled={!loaded}
					checked={confirm}
					onChange={(e) => setConfirm(e.currentTarget.checked)}
				/>
				<span>
					Спрашивать перед платным переводом
					<small>
						На новой серии Words EX покажет цену и спросит: Claude или бесплатно
						через Chrome. Без галочки Claude переводит сразу.
					</small>
				</span>
			</label>
			<button type="submit" data-testid="save" disabled={!loaded}>
				Сохранить
			</button>
			{note && (
				<p role="status" data-testid="settings-note">
					{note}
				</p>
			)}
		</form>
	);
}
