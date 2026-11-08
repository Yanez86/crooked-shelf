<script lang="ts">
	import { deserialize, enhance } from '$app/forms';
	import { refreshAll } from '$app/navigation';
	import { tick } from 'svelte';
	import { getT } from '../i18n/index.ts';
	import FormError from './FormError.svelte';
	import Icon from './Icon.svelte';

	type Card = { id: number; title: string; body: string; html: string; color: string; author: string | null };
	type Column = { id: number; title: string; cards: Card[] };

	/** La bacheca di una pagina «bacheca»: colonne di schede da spostare con le frecce o trascinandole. */
	let {
		data,
		slug,
		form
	}: {
		data: { id: number; canUse: boolean; canManage: boolean; colors: string[]; columns: Column[]; deleted: { id: number; title: string }[] };
		slug: string;
		form: { error?: string | null } | null;
	} = $props();
	const t = getT();
	let announce = $state('');
	let editing = $state<number | null>(null);
	let dragId = $state<number | null>(null);

	const KEY_DIRS: Record<string, string> = { ArrowLeft: 'left', ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'right' };

	/** Da tastiera si sposta con Alt e le frecce sulla matita; il fuoco resta sulla matita, così si può continuare. */
	async function moveKeys(e: KeyboardEvent, id: number) {
		const dir = e.altKey ? KEY_DIRS[e.key] : undefined;
		if (!dir) return;
		e.preventDefault();
		await act('moveCard', { id: String(id), dir }, 'boards.moved');
		document.getElementById(`edit-${id}`)?.focus();
	}

	/** Un'azione della pagina senza modulo (tastiera, trascinamento): annuncia com'è andata e ricarica la bacheca. */
	async function act(name: string, fields: Record<string, string>, ok: string) {
		const f = new FormData();
		for (const [k, v] of Object.entries(fields)) f.set(k, v);
		const r = await fetch(`?/${name}`, { method: 'POST', body: f, headers: { 'x-sveltekit-action': 'true' } });
		announce = deserialize(await r.text()).type === 'success' ? t(ok) : t('errors.generic');
		await refreshAll();
	}

	/**
	 * Trascinando si vede solo un riquadro col titolo e il colore della scheda; nella bacheca un segnaposto uguale
	 * si aggancia al posto dove andrebbe, e la scheda vera sparisce finché non è arrivata.
	 * Sul cestino sopra la bacheca la scheda si elimina. Da tastiera c'è il cestino della scheda in modifica.
	 * Cliccato, il cestino mostra le ultime schede eliminate, da ripristinare.
	 */
	let dropAt = $state<{ col: number; index: number } | null>(null);
	let hidden = $state<number | null>(null);
	let overBin = $state(false);
	let ghost = $state<HTMLElement>();
	let dragged = $state<Card | null>(null);

	const others = (col: Column) => col.cards.filter((c) => c.id !== dragId);

	function startDrag(e: DragEvent, col: Column, card: Card) {
		dragId = card.id;
		dragged = card;
		ghost!.textContent = card.title;
		ghost!.style.setProperty('--card', getComputedStyle(e.currentTarget as HTMLElement).getPropertyValue('--card'));
		e.dataTransfer?.setData('text/plain', card.title);
		e.dataTransfer?.setDragImage(ghost!, 16, 16);
		// Nascosta subito, il browser annullerebbe il trascinamento.
		setTimeout(() => {
			hidden = card.id;
			dropAt = { col: col.id, index: col.cards.indexOf(card) };
		});
	}

	function overCard(e: DragEvent, col: Column, card: Card) {
		if (dragId === null) return;
		e.preventDefault();
		e.stopPropagation();
		if (card.id === dragId) return;
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		dropAt = { col: col.id, index: others(col).indexOf(card) + (e.clientY > r.top + r.height / 2 ? 1 : 0) };
	}

	function overColumn(e: DragEvent, col: Column) {
		if (dragId === null) return;
		e.preventDefault();
		if (dropAt?.col !== col.id) dropAt = { col: col.id, index: others(col).length };
	}

	function endDrag() {
		dragId = dragged = hidden = dropAt = null;
		overBin = false;
	}

	async function drop(e: DragEvent) {
		e.preventDefault();
		e.stopPropagation();
		const id = dragId;
		const at = dropAt;
		if (id === null) return;
		// La scheda resta nascosta e il segnaposto al suo posto finché la bacheca non torna coi dati nuovi.
		dragId = null;
		if (overBin) await act('deleteCard', { id: String(id) }, 'boards.cardDeleted');
		else if (at) {
			const r = await fetch(`/api/pages/${encodeURIComponent(slug)}/cards/${id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ columnId: at.col, index: at.index })
			});
			announce = r.ok ? t('boards.moved') : t('errors.generic');
			await refreshAll();
		}
		endDrag();
	}

	// Il fuoco deve restare nella scheda in modifica, se no si chiude: torna sul bollino prima che i colori si chiudano,
	// e a cosa fatta si ricaricano solo i dati (update() riporterebbe il fuoco in cima alla pagina).
	const backToDot = (menu: HTMLElement) => {
		document.querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`)?.focus();
		menu.hidePopover();
	};
	const pickColor = ({ formElement }: { formElement: HTMLFormElement }) => {
		backToDot(formElement);
		return async ({ result, update }: { result: { type: string }; update: () => Promise<void> }) =>
			result.type === 'success' ? await refreshAll() : await update();
	};

	/**
	 * Scheda nuova e scheda in modifica sono la stessa cosa: titolo e testo si scrivono nella scheda,
	 * che si salva da sola quando il fuoco ne esce (clic fuori, Tab, Invio nel titolo).
	 * Senza titolo prende la prima riga del testo; con titolo e testo vuoti si chiude senza salvare.
	 */
	let drafting = $state<number | null>(null);
	let draftColor = $state('yellow');
	let sending = false;

	async function open(field: string, set: () => void) {
		set();
		await tick();
		document.getElementById(field)?.focus();
	}

	// Si guarda dove è finito il fuoco solo dopo: la matita sparisce mentre ce l'ha, e il fuoco passa al titolo un attimo dopo.
	function leave(e: FocusEvent) {
		const box = e.currentTarget as HTMLElement;
		setTimeout(() => {
			if (box.isConnected && !box.contains(document.activeElement)) box.querySelector<HTMLFormElement>('form.note')?.requestSubmit();
		});
	}

	function enterLeaves(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		(e.currentTarget as HTMLElement).blur();
	}

	/** `close` chiude il riquadro: se intanto se n'è aperto un altro (un'altra scheda), quello resta. */
	const autosave = (close: () => void) => ({ formData, cancel }: { formData: FormData; cancel: () => void }) => {
		const title = String(formData.get('title')).trim();
		const body = String(formData.get('body')).trim();
		if (sending) return cancel();
		if (!title && !body) {
			close();
			return cancel();
		}
		if (!title) formData.set('title', body.split('\n')[0].slice(0, 120));
		sending = true;
		return async ({ update, result }: { update: (o?: { reset?: boolean }) => Promise<void>; result: { type: string } }) => {
			await update({ reset: false });
			sending = false;
			if (result.type === 'success') close();
		};
	};

	/** La scheda in modifica resta aperta finché il fuoco è dentro (es. sulle frecce per spostarla). */
	const closeEdit = (id: number) => () => {
		if (editing === id && !document.getElementById(`box-${id}`)?.contains(document.activeElement)) editing = null;
	};

	/**
	 * Il menu della colonna sotto l'ingranaggio, allineato a destra; se l'ingranaggio è in basso nello schermo, sopra.
	 * Con data-above (i colori della scheda) sempre sopra.
	 */
	function placeMenu(e: ToggleEvent) {
		if (e.newState !== 'open') return;
		const menu = e.currentTarget as HTMLElement;
		const box = document.querySelector(`[popovertarget="${menu.id}"]`)!.getBoundingClientRect();
		const below = !('above' in menu.dataset) && box.bottom < innerHeight / 2;
		menu.style.top = below ? `${box.bottom + 4}px` : 'auto';
		menu.style.bottom = below ? 'auto' : `${innerHeight - box.top + 4}px`;
		menu.style.right = `${Math.max(8, innerWidth - box.right)}px`;
	}

</script>

{#snippet fields(id: string, title: string, body: string)}
	<input {id} class="bare title" name="title" type="text" maxlength="120" value={title} placeholder={t('page.title')} aria-label={t('page.title')} onkeydown={enterLeaves} />
	<textarea class="bare" name="body" rows="3" maxlength="2000" placeholder={t('boards.body')} aria-label={t('boards.body')} title={t('boards.bodyHint')}>{body}</textarea>
{/snippet}

{#snippet dot(menu: string, label: string)}
	<button class="dot" type="button" popovertarget={menu} title={t('tags.color')}>
		<span class="visually-hidden">{t('tags.color')}: {label}</span>
	</button>
{/snippet}

{#snippet slot()}
	{#if dragged}<li class="card-item slot color-{dragged.color}" aria-hidden="true">{dragged.title}</li>{/if}
{/snippet}

{#if data.canUse}
	<!-- Quello che si vede sotto il puntatore mentre si trascina una scheda: fuori dallo schermo, il browser ne fa una foto. -->
	<div class="card-item ghost" bind:this={ghost} aria-hidden="true"></div>
	<div class="top">
		<p class="muted how">{t('boards.howTo')}</p>
		<button
			class="board-bin"
			class:over={overBin}
			type="button"
			popovertarget="board-bin-menu"
			title={t('boards.dropToDelete')}
			ondragover={(e) => {
				if (dragId === null) return;
				e.preventDefault();
				overBin = true;
				dropAt = null;
			}}
			ondragleave={() => (overBin = false)}
			ondrop={drop}
		>
			<!-- Il cestino col coperchio a parte: si apre quando ci si passa sopra con una scheda. -->
			<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path class="lid" d="M4 7h16M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13M10 11v6M14 11v6" /></svg>
			<span class="visually-hidden">{t('boards.bin')}</span>
		</button>
	</div>
	<div id="board-bin-menu" class="col-menu bin-menu" popover="auto" role="dialog" aria-labelledby="bin-title" onbeforetoggle={placeMenu}>
		<h2 id="bin-title">{t('boards.bin')}</h2>
		{#if data.deleted.length}
			<p class="muted">{t('boards.binHint')}</p>
			<ul class="list-plain">
				{#each data.deleted as k (k.id)}
					<li>
						<span>{k.title}</span>
						<form method="post" action="?/restoreCard" use:enhance>
							<input type="hidden" name="id" value={k.id} />
							<button class="btn btn-small" type="submit">{t('boards.restore')}<span class="visually-hidden">: {k.title}</span></button>
						</form>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="muted">{t('boards.noneDeleted')}</p>
		{/if}
	</div>
{/if}
<FormError error={form?.error ?? null} />
<p class="visually-hidden" aria-live="polite">{announce}</p>

<div class="board" role="list" hidden={!data.columns.length} aria-label={t('boards.columnsLabel')}>
	{#each data.columns as col, ci (col.id)}
		<section
			class="board-col"
			role="listitem"
			aria-labelledby="col-{col.id}"
			ondragover={(e) => overColumn(e, col)}
			ondrop={drop}
		>
			<div class="col-head">
				<h2 id="col-{col.id}">{col.title} <span class="count">({col.cards.length})</span></h2>
				{#if data.canManage}
					<button class="corner" type="button" popovertarget="col-menu-{col.id}" title={t('boards.columnSettings')}>
						<Icon name="cog" /><span class="visually-hidden">{t('boards.columnSettings')}: {col.title}</span>
					</button>
				{/if}
			</div>
			{#if data.canManage}
				<div id="col-menu-{col.id}" class="col-menu" popover="auto" role="dialog" aria-label="{t('boards.columnSettings')}: {col.title}" onbeforetoggle={placeMenu}>
					<form method="post" action="?/renameColumn" use:enhance class="inline">
						<input type="hidden" name="id" value={col.id} />
						<label class="visually-hidden" for="cn-{col.id}">{t('boards.columnName')}</label>
						<input id="cn-{col.id}" name="title" type="text" required maxlength="60" value={col.title} />
						<button class="btn btn-small" type="submit"><Icon name="save" />{t('common.save')}</button>
					</form>
					<div class="inline">
						<form method="post" action="?/shiftColumn" use:enhance>
							<input type="hidden" name="id" value={col.id} /><input type="hidden" name="dir" value="left" />
							<button class="btn btn-small" type="submit" disabled={ci === 0}><Icon name="arrowLeft" />{t('boards.colLeft')}</button>
						</form>
						<form method="post" action="?/shiftColumn" use:enhance>
							<input type="hidden" name="id" value={col.id} /><input type="hidden" name="dir" value="right" />
							<button class="btn btn-small" type="submit" disabled={ci === data.columns.length - 1}>{t('boards.colRight')}<Icon name="arrowRight" /></button>
						</form>
					</div>
					<form method="post" action="?/deleteColumn" use:enhance>
						<input type="hidden" name="id" value={col.id} />
						<button class="btn btn-small btn-danger" type="submit">{t('boards.deleteColumn')}</button>
					</form>
				</div>
			{/if}
			<ol class="list-plain cards">
				{#each col.cards as card (card.id)}
					{#if dropAt?.col === col.id && dropAt.index === others(col).indexOf(card)}{@render slot()}{/if}
					<li
						class="card-item color-{card.color}"
						class:gone={hidden === card.id}
						draggable={data.canUse}
						ondragstart={(e) => startDrag(e, col, card)}
						ondragend={() => dragId !== null && endDrag()}
						ondragover={(e) => overCard(e, col, card)}
						ondrop={drop}
					>
						<article id="box-{card.id}" aria-labelledby="card-{card.id}" onfocusout={editing === card.id ? leave : undefined}>
							<h3 id="card-{card.id}" tabindex="-1" class:visually-hidden={editing === card.id}>{card.title}</h3>
							{#if editing === card.id}
								<form id="note-{card.id}" class="note" method="post" action="?/updateCard" use:enhance={autosave(closeEdit(card.id))}>
									<input type="hidden" name="id" value={card.id} />
									<input type="hidden" name="color" value={card.color} />
									{@render fields(`t-${card.id}`, card.title, card.body)}
								</form>
							{:else}
								{#if card.html}<p class="body">{@html card.html}</p>{/if}
								{#if card.author}<p class="by">{card.author}</p>{/if}
							{/if}
							{#if data.canUse}
							{#if editing === card.id}
								<div class="tools">
									<form method="post" action="?/deleteCard" use:enhance>
										<input type="hidden" name="id" value={card.id} />
										<button class="mini" type="submit" title={t('common.delete')}><Icon name="trash" /><span class="visually-hidden">{t('common.delete')}: {card.title}</span></button>
									</form>
									{@render dot(`card-color-${card.id}`, card.title)}
								</div>
							{/if}
							{#if editing !== card.id}
								<button
									id="edit-{card.id}"
									class="corner"
									type="button"
									title={t('page.edit')}
									aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
									onclick={() => open(`t-${card.id}`, () => (editing = card.id))}
									onkeydown={(e) => moveKeys(e, card.id)}
								>
									<Icon name="edit" /><span class="visually-hidden">{t('page.edit')}: {card.title}</span>
								</button>
							{/if}
							<!-- Ogni colore è un pulsante che salva la scheda con quel colore. -->
							<form id="card-color-{card.id}" class="col-menu swatches" data-above popover="auto" method="post" action="?/updateCard" aria-label="{t('tags.color')}: {card.title}" use:enhance={pickColor} onbeforetoggle={placeMenu}>
								<input type="hidden" name="id" value={card.id} />
								<input type="hidden" name="title" value={card.title} />
								<input type="hidden" name="body" value={card.body} />
								{#each data.colors as c (c)}
									<button class="dot color-{c}" type="submit" name="color" value={c} title={t('colors.' + c)} aria-pressed={card.color === c}>
										<span class="visually-hidden">{t('colors.' + c)}</span>
									</button>
								{/each}
							</form>
							{/if}
						</article>
					</li>
				{/each}
				{#if dropAt?.col === col.id && dropAt.index >= others(col).length}{@render slot()}{/if}
				{#if drafting === col.id}
					<li class="card-item color-{draftColor}" onfocusout={leave}>
						<form class="note" method="post" action="?/addCard" use:enhance={autosave(() => drafting === col.id && (drafting = null))}>
							<input type="hidden" name="columnId" value={col.id} />
							<input type="hidden" name="color" value={draftColor} />
							{@render fields(`nt-${col.id}`, '', '')}
						</form>
						<div class="tools">{@render dot(`draft-color-${col.id}`, t('boards.addCard'))}</div>
						<!-- La scheda non c'è ancora: il colore si salva con lei. -->
						<div id="draft-color-{col.id}" class="col-menu swatches" data-above popover="auto" role="group" aria-label="{t('tags.color')}: {t('boards.addCard')}" onbeforetoggle={placeMenu}>
							{#each data.colors as c (c)}
								<button
									class="dot color-{c}"
									type="button"
									title={t('colors.' + c)}
									aria-pressed={draftColor === c}
									onclick={(e) => {
										draftColor = c;
										backToDot((e.currentTarget as HTMLElement).parentElement!);
									}}
								>
									<span class="visually-hidden">{t('colors.' + c)}</span>
								</button>
							{/each}
						</div>
					</li>
				{/if}
			</ol>

			{#if data.canUse && drafting !== col.id}
				<button class="btn btn-small btn-ghost add" type="button" onclick={() => open(`nt-${col.id}`, () => ((drafting = col.id), (draftColor = 'yellow')))}>
					<Icon name="plus" />{t('boards.addCard')}<span class="visually-hidden">: {col.title}</span>
				</button>
			{/if}
		</section>
	{/each}
</div>
{#if !data.columns.length}<p class="muted">{t('boards.noColumns')}</p>{/if}

{#if data.canManage}
	<form method="post" action="?/addColumn" use:enhance class="inline new-col">
		<label for="new-col">{t('boards.newColumn')}</label>
		<input id="new-col" name="title" type="text" required maxlength="60" />
		<button class="btn btn-small" type="submit"><Icon name="plus" />{t('categories.add')}</button>
	</form>
{/if}

<style>
	.board {
		/* Riferimento per i .visually-hidden delle schede: senza, fanno sforare la pagina. */
		position: relative;
		display: flex;
		gap: 1rem;
		overflow-x: auto;
		scroll-snap-type: x proximity;
		padding-bottom: 1rem;
		align-items: flex-start;
	}
	/* Si dividono il riquadro centrale, ma sotto i 16rem non scendono: se non ci stanno, la bacheca scorre di lato. Sul telefono una per schermata. */
	/* Non «column»: i temi Aria danno a .column (la colonna della pagina) margini larghi e tutta l'altezza dello schermo. */
	.board-col {
		flex: 1 0 16rem;
		min-width: 0;
		background: var(--c-surface2);
		border: 1px solid var(--c-border);
		border-radius: var(--radius);
		padding: 0.25rem 0 0.4rem;
		position: relative;
	}
	@container (max-width: 44rem) {
		.board-col {
			flex: 0 0 min(19rem, 85vw);
			scroll-snap-align: start;
		}
	}
	.col-head {
		margin: 0 0 0.5rem;
	}
	/* Lo spazio a destra è dell'ingranaggio. */
	.board-col h2 {
		font-size: var(--fs-md);
		margin: 0.5rem 2rem 0 0.4rem;
		overflow-wrap: anywhere;
	}
	/* Ingranaggio della colonna e matita della scheda: solo l'icona, nell'angolo in alto a destra. */
	.corner {
		position: absolute;
		top: 0.1rem;
		right: 0.1rem;
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		padding: 0;
		border: 0;
		border-radius: var(--radius);
		background: none;
		color: var(--c-muted);
		cursor: pointer;
	}
	.corner:hover {
		color: var(--c-text);
	}
	.col-menu {
		position: fixed;
		inset: auto;
		width: max-content;
		max-width: min(22rem, calc(100vw - 1rem));
		margin: 0;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--c-border);
		border-radius: var(--radius);
		background: var(--c-bg);
		color: var(--c-text);
		box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.25);
	}
	.note {
		display: grid;
		gap: 0.25rem;
	}
	/* I campi della scheda nuova o in modifica sembrano la scheda stessa: niente bordo finché non hanno il fuoco. */
	.bare {
		width: 100%;
		padding: 0.15rem 0.25rem;
		border: 1px solid transparent;
		border-radius: var(--radius);
		background: none;
		color: inherit;
		font: inherit;
		resize: vertical;
	}
	.bare:focus-visible {
		border-color: var(--c-control);
	}
	.bare.title {
		font-size: var(--fs-md);
		font-weight: 700;
	}
	.count {
		font-weight: 400;
		color: var(--c-muted);
		font-size: var(--fs-sm);
	}
	/* Le schede sono larghe il 95% della colonna, al centro. */
	.cards {
		display: grid;
		grid-template-columns: 95%;
		justify-content: center;
		gap: 0.6rem;
		min-height: 2rem;
	}
	.card-item[draggable='false'] {
		cursor: auto;
	}
	/* Il colore tinge tutta la scheda; mescolato allo sfondo del tema, il testo resta leggibile anche al buio. */
	.card-item {
		background: color-mix(in srgb, var(--card) 22%, var(--c-surface));
		border: 1px solid color-mix(in srgb, var(--card) 55%, var(--c-border));
		border-radius: var(--radius);
		padding: 0.4rem 0.45rem;
		position: relative;
		cursor: grab;
	}
	.dot {
		width: 1.4rem;
		height: 1.4rem;
		/* L'area da toccare resta grande anche se il bollino è piccolo. */
		margin: 0.4rem;
		padding: 0;
		border: 2px solid var(--c-surface);
		border-radius: 50%;
		background: var(--card);
		box-shadow: 0 0 0 1px var(--c-control);
		cursor: pointer;
	}
	.dot[aria-pressed='true'] {
		box-shadow: 0 0 0 2px var(--c-text);
	}
	/* Solo da aperto: un display qualsiasi batterebbe quello che il browser dà al popover chiuso. */
	.swatches:popover-open {
		display: flex;
		gap: 0.1rem;
		padding: 0.25rem;
	}
	.color-yellow { --card: #e8c534; }
	.color-blue { --card: #3b73d1; }
	.color-green { --card: #3fa45b; }
	.color-pink { --card: #d6559b; }
	.color-purple { --card: #8a55c9; }
	.color-gray { --card: #8a8a8a; }
	h3 {
		font-size: var(--fs-md);
		margin: 0 1.5rem 0.25rem 0;
	}
	.body {
		margin: 0 0 0.25rem;
		overflow-wrap: anywhere;
	}
	.by {
		margin: 0;
		font-size: var(--fs-sm);
		color: var(--c-muted);
	}
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.25rem;
		margin-top: 0.25rem;
	}
	.mini {
		min-width: 2.25rem;
		min-height: 2.25rem;
		border: 1px solid var(--c-control);
		border-radius: var(--radius);
		background: var(--c-surface);
		color: var(--c-text);
		cursor: pointer;
		font: inherit;
	}
	.mini:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.add {
		margin: 0.75rem 2.5% 0;
	}
	.inline {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		margin: 0.5rem 0;
	}
	.top {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin: 0 0 0.75rem;
	}
	.how {
		margin: 0;
	}
	.board-bin {
		flex: none;
		display: grid;
		place-items: center;
		width: 3.5rem;
		height: 2.75rem;
		border: 1px dashed var(--c-control);
		border-radius: var(--radius);
		padding: 0;
		background: var(--c-surface);
		color: var(--c-muted);
		cursor: pointer;
	}
	.bin-menu h2 {
		font-size: var(--fs-md);
		margin: 0 0 0.25rem;
	}
	.bin-menu p {
		margin: 0 0 0.5rem;
	}
	.bin-menu li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding: 0.25rem 0;
		overflow-wrap: anywhere;
	}
	.board-bin svg {
		width: 1.6rem;
		height: 1.6rem;
		/* Il dragleave non deve scattare passando sopra l'icona. */
		pointer-events: none;
		overflow: visible;
	}
	.lid {
		transform-box: view-box;
		transform-origin: 4px 7px;
		transition: transform 0.15s ease-out;
	}
	.board-bin.over {
		border: 2px solid var(--c-danger);
		color: var(--c-danger);
	}
	.board-bin.over .lid {
		transform: translateY(-1px) rotate(-30deg);
	}
	.gone {
		display: none;
	}
	/* Segnaposto e riquadro sotto il puntatore: solo il titolo, nel colore della scheda. */
	.slot,
	.ghost {
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.slot {
		border-style: dashed;
		opacity: 0.75;
	}
	.ghost {
		position: fixed;
		top: 0;
		left: -100vw;
		width: 14rem;
	}
	.new-col {
		max-width: 32rem;
	}
</style>
