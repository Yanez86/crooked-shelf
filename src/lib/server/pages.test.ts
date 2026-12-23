import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb, getSqlite, migrate, useMemoryDb, schema } from './db/index.ts';
import { MIGRATIONS } from './db/migrations.ts';
import { blocksMigration } from './db/blocks.ts';
import { backlinks, createPage, deletePage, findPageChoice, getPageById, getPageBySlug, getRevision, listPages, listRevisions, listTrash, listTrashedFolders, pageChoices, pageMeta, purgeFolder, renderPage, restoreFolder, restorePage, revisionText, suggestPages, trashFolder, updatePage, viewContent } from './pages.ts';
import { blockVisibility, isBlockId } from '../content/blocks.ts';
import { searchPages } from './search.ts';
import { categoryPath, categoryTree, createCategory, createDivider, listCategories, listTags, moveTreeNode, pageTree } from './taxonomy.ts';
import { cleanFields, readPageForm } from './pageForm.ts';
import type { Viewer } from '../access.ts';
import type { DocNode } from '../content/types.ts';

const master = { id: 1, role: 'master' as const };
const alice = { id: 2, role: 'player' as const };
const labels = { secret: 'S', note: 'N', tip: 'T', warning: 'W', missing: 'M' };

const doc = (...content: DocNode[]): DocNode => ({ type: 'doc', content });
const p = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const link = (target: string): DocNode => ({
	type: 'paragraph',
	content: [{ type: 'wikiLink', attrs: { target, title: target } }]
});

beforeEach(() => {
	const db = useMemoryDb();
	for (const [id, role] of [
		[1, 'master'],
		[2, 'player']
	] as const)
		db.insert(schema.users)
			.values({ id, username: 'u' + id, displayName: 'U' + id, passwordHash: 'x', role, createdAt: 0 })
			.run();
});

const base = { visibility: 'players' as const, playersCanEdit: false, categoryId: null, tags: [], fields: [], session: null };

describe('pagine', () => {
	it("l'icona scelta arriva nell'albero; una modifica senza icona la lascia", () => {
		const form = (icon: string) => {
			const f = new FormData();
			f.set('title', 'Drago');
			f.set('content', JSON.stringify(doc(p('x'))));
			f.set('visibility', 'players');
			f.set('icon', icon);
			return f;
		};
		const cal = { months: [] } as never;
		const bad = readPageForm(form('<b>'), master, cal);
		expect(bad.ok && bad.input.icon).toBeNull();
		// Le emoji di prima diventano il nome dell'icona.
		expect(readPageForm(form('🐉'), master, cal)).toMatchObject({ ok: true, input: { icon: 'claws' } });
		const r = readPageForm(form('claws'), master, cal);
		if (!r.ok) throw new Error(r.error);
		const row = createPage(r.input, master);
		expect(pageTree(alice).items).toMatchObject([{ type: 'page', slug: 'drago', title: 'Drago', icon: 'claws', kind: 'page' }]);
		updatePage(row, { ...base, title: 'Drago', content: doc(p('y')) }, master, true);
		expect(getPageBySlug('drago')!.icon).toBe('claws');
	});

	it('crea, collega e trova i backlink', () => {
		createPage({ ...base, title: 'Bartolo', content: doc(p('Il locandiere')) }, master);
		createPage({ ...base, title: 'Locanda del Grifone', content: doc(link('bartolo')) }, master);
		expect(backlinks('bartolo', alice).map((b) => b.title)).toEqual(['Locanda del Grifone']);
		const html = renderPage(getPageBySlug('locanda-del-grifone')!, alice, labels).html;
		expect(html).toContain('href="/wiki/bartolo" data-title="Bartolo" data-excerpt="Il locandiere">Bartolo</a>');
	});

	it('i riquadri di testo della colonna a lato in Markdown semplice', () => {
		const fields = [{ label: 'Note', value: '**forte**, *scaltro*, __zoppo__\n- [[Bartolo]]\n- <b>no</b>\n\n1. primo' }];
		const row = createPage({ ...base, title: 'Scheda', content: doc(p('x')), fields }, master);
		expect(renderPage(row, alice, labels).fields[0].html).toBe(
			'<p><strong>forte</strong>, <em>scaltro</em>, <u>zoppo</u></p>' +
				'<ul><li><p><a class="wikilink missing" href="/wiki/new?title=Bartolo&amp;slug=bartolo" title="M">Bartolo<span class="visually-hidden"> (M)</span></a></p></li><li><p>&lt;b&gt;no&lt;/b&gt;</p></li></ul>' +
				'<ol><li><p>primo</p></li></ol>'
		);
	});

	it('ordina per data di creazione, a prescindere dalle modifiche', () => {
		const db = getDb();
		for (const [i, title] of ['Vecchia', 'Nuova'].entries()) {
			createPage({ ...base, title, content: doc(p(title)) }, master);
			db.update(schema.pages).set({ createdAt: i + 1, updatedAt: 10 - i }).where(eq(schema.pages.title, title)).run();
		}
		expect(listPages(master).rows.map((r) => r.title)).toEqual(['Vecchia', 'Nuova']);
		expect(listPages(master, { sort: 'created' }).rows.map((r) => r.title)).toEqual(['Nuova', 'Vecchia']);
	});

	it("l'anteprima del collegamento non mostra i segreti", () => {
		createPage(
			{ ...base, title: 'Bartolo', content: doc(p('Il locandiere'), { type: 'secret', content: [p('è una spia')] }) },
			master
		);
		createPage({ ...base, title: 'Locanda', content: doc(link('bartolo')) }, master);
		const html = renderPage(getPageBySlug('locanda')!, master, labels).html;
		expect(html).toContain('data-excerpt="Il locandiere"');
		expect(html).not.toContain('spia');
	});

	it("l'anteprima del collegamento mostra solo il primo paragrafo, senza la colonna a lato", () => {
		createPage(
			{
				...base,
				title: 'Bartolo',
				fields: [{ label: 'Razza', value: 'umano' }],
				content: doc(
					{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Chi è' }] },
					{ type: 'secret', content: [p('è una spia')] },
					p('Il locandiere'),
					p('Ha un cane')
				)
			},
			master
		);
		createPage({ ...base, title: 'Locanda', content: doc(link('bartolo')) }, master);
		expect(renderPage(getPageBySlug('locanda')!, master, labels).html).toContain('data-title="Bartolo" data-excerpt="Il locandiere">');
	});

	it('indirizzi unici', () => {
		const a = createPage({ ...base, title: 'Drago', content: doc() }, master);
		const b = createPage({ ...base, title: 'Drago', content: doc() }, master);
		expect([a.slug, b.slug]).toEqual(['drago', 'drago-2']);
	});

	it('i giocatori non vedono pagine e segreti del Master, neanche cercando', () => {
		createPage({ ...base, visibility: 'master', title: 'Piano malvagio', content: doc(p('drago nascosto')) }, master);
		createPage(
			{
				...base,
				title: 'Torre',
				content: doc(p('Una torre antica'), { type: 'secret', content: [p('tesoro sotterraneo'), link('piano-malvagio')] })
			},
			master
		);
		expect(listPages(alice).rows.map((r) => r.title)).toEqual(['Torre']);
		expect(searchPages('drago', alice)).toEqual([]);
		expect(searchPages('tesoro', alice)).toEqual([]);
		expect(searchPages('tesoro', master).map((h) => h.title)).toEqual(['Torre']);
		expect(searchPages('antica', alice).map((h) => h.title)).toEqual(['Torre']);
		expect(backlinks('piano-malvagio', alice)).toEqual([]);
		expect(backlinks('piano-malvagio', master).map((b) => b.title)).toEqual(['Torre']);
		expect(suggestPages('pia', alice)).toEqual([]);
		expect(suggestPages('pia', master).map((s) => s.slug)).toEqual(['piano-malvagio']);
		expect(renderPage(getPageBySlug('torre')!, alice, labels).html).not.toContain('tesoro');
	});

	it('un giocatore non può scrivere segreti né cambiare la visibilità altrui', () => {
		const pg = createPage(
			{ ...base, title: 'Diario', content: doc({ type: 'secret', content: [p('furbata')] }) },
			alice
		);
		expect(pg.hasSecret).toBe(false);
		updatePage(pg, { ...base, visibility: 'master', title: 'Diario', content: doc(p('ok')) }, alice, false);
		expect(getPageBySlug('diario')!.visibility).toBe('players');
	});

	it('un giocatore modifica una pagina col segreto del Master: il segreto resta al suo posto e non gli arriva mai', () => {
		const hidden = (text: string): DocNode => ({ type: 'paragraph', attrs: { visibility: 'master' }, content: [{ type: 'text', text }] });
		createPage({ ...base, playersCanEdit: true, title: 'Torre', content: doc(p('Una torre antica'), hidden('tesoro sotterraneo'), p('In cima vive un gufo')) }, master);
		const page = getPageBySlug('torre')!;
		expect(page.hasSecret).toBe(true);
		// Nell'editor del giocatore il segreto non c'è; gli id dei blocchi sì.
		const mine = viewContent(page.content, alice);
		expect(JSON.stringify(mine)).not.toContain('tesoro');
		expect(mine.content!.every((b) => isBlockId(b.attrs?.id))).toBe(true);
		const [first, last] = mine.content!;
		updatePage(page, { ...base, title: 'Torre', content: doc({ ...first, content: [{ type: 'text', text: 'Una torre in rovina' }] }, last, p('Aggiunto da Alice')) }, alice, false);

		const after = getPageBySlug('torre')!;
		const texts = (after.content as DocNode).content!.map((b) => [b.content?.[0]?.text, blockVisibility(b)]);
		expect(texts).toEqual([
			['Una torre in rovina', null],
			['tesoro sotterraneo', 'master'],
			['In cima vive un gufo', null],
			['Aggiunto da Alice', null]
		]);
		expect(after.hasSecret).toBe(true);
		expect(searchPages('tesoro', alice)).toEqual([]);
		expect(searchPages('tesoro', master).map((h) => h.title)).toEqual(['Torre']);
		expect(renderPage(after, alice, labels).html).not.toContain('tesoro');
		expect(renderPage(after, master, labels).html).toContain('<aside class="secret"');

		// Le versioni: Alice le vede senza il segreto, e ripristinandone una il segreto di adesso resta.
		const [, older] = listRevisions(after, alice);
		const rev = getRevision(after, older.id, alice)!;
		expect(revisionText(rev, alice)).not.toContain('tesoro');
		expect(revisionText(rev, master)).toContain('tesoro');
		updatePage(after, { ...base, title: 'Torre', content: rev.content }, alice, false);
		const restored = (getPageBySlug('torre')!.content as DocNode).content!.map((b) => b.content?.[0]?.text);
		expect(restored).toEqual(['Una torre antica', 'tesoro sotterraneo', 'In cima vive un gufo']);
	});

	it('nella vista giocatore il Master non vede le sue pagine personali, neanche cercando o nel cestino', () => {
		const asPlayer = { ...master, role: 'player' as const, asPlayer: true };
		createPage({ ...base, visibility: 'personal', title: 'Appunti del Master', content: doc(p('idee segrete')) }, master);
		const vecchia = createPage({ ...base, visibility: 'personal', title: 'Vecchia nota', content: doc(p('x')) }, master);
		deletePage(vecchia.id);
		expect(listPages(master).rows.map((r) => r.title)).toEqual(['Appunti del Master']);
		expect(listPages(asPlayer).rows).toEqual([]);
		expect(pageTree(asPlayer).items).toEqual([]);
		expect(searchPages('idee', master).map((h) => h.title)).toEqual(['Appunti del Master']);
		expect(searchPages('idee', asPlayer)).toEqual([]);
		expect(listTrash(master).map((r) => r.title)).toEqual(['Vecchia nota']);
		expect(listTrash(asPlayer)).toEqual([]);
	});

	it('pagine con lo stesso titolo: nei suggerimenti hanno anche l’indirizzo e si possono scegliere', () => {
		createPage({ ...base, title: 'Elminster', content: doc(p('a')) }, master);
		expect(createPage({ ...base, title: 'Elminster', content: doc(p('b')) }, master).slug).toBe('elminster-2');
		createPage({ ...base, visibility: 'master', title: 'Torre', content: doc(p('c')) }, master);
		expect(pageChoices(master).map((c) => c.label)).toEqual(['Elminster (elminster)', 'Elminster (elminster-2)', 'Torre']);
		expect(findPageChoice('Elminster (elminster-2)', master)?.slug).toBe('elminster-2');
		expect(findPageChoice('elminster (elminster-2)', master)?.slug).toBe('elminster-2');
		// Col solo titolo vince la prima, come prima.
		expect(findPageChoice('Elminster', master)?.slug).toBe('elminster');
		// Il giocatore non sceglie (e non vede) le pagine del Master.
		expect(pageChoices(alice).map((c) => c.label)).toEqual(['Elminster (elminster)', 'Elminster (elminster-2)']);
		expect(findPageChoice('Torre', alice)).toBeUndefined();
	});

	it('una pagina rinominata si collega col titolo nuovo', () => {
		const pg = createPage({ ...base, title: 'Locanda del Grifone', content: doc(p('x')) }, master);
		updatePage(pg, { ...base, title: 'Locanda', content: doc(p('x')) }, master, true);
		expect(findPageChoice('Locanda', master)?.slug).toBe('locanda');
		expect(findPageChoice('Locanda del Grifone', master)?.slug).toBe('locanda');
		expect(findPageChoice('Taverna nuova', master)).toBeUndefined();
	});

	it("chi l'ha creata resta, l'ultima modifica cambia con chi salva", () => {
		const pg = createPage({ ...base, playersCanEdit: true, title: 'Taverna', content: doc(p('x')) }, master);
		expect(pageMeta(pg)).toMatchObject({ author: 'U1', editor: 'U1' });
		updatePage(pg, { ...base, playersCanEdit: true, title: 'Taverna', content: doc(p('y')) }, alice, false);
		const after = getPageBySlug('taverna')!;
		expect(pageMeta(after)).toMatchObject({ author: 'U1', editor: 'U2' });
		expect(after.updatedAt).toBeGreaterThan(pg.updatedAt);
	});

	it('ricerca con accenti e prefissi', () => {
		createPage({ ...base, title: 'Città', content: doc(p('Neverwinter è grande')) }, master);
		expect(searchPages('citta', alice).map((h) => h.title)).toEqual(['Città']);
		expect(searchPages('never', alice)[0].snippet).toContain('\u0001');
		expect(searchPages('"; DROP TABLE pages; --', alice)).toEqual([]);
	});

	it('categorie e tag contano solo le pagine visibili', () => {
		const c = createCategory('Luoghi', null);
		createPage({ ...base, title: 'A', categoryId: c.id, tags: ['Nord', 'nord', 'Città'], content: doc() }, master);
		createPage({ ...base, visibility: 'master', title: 'B', categoryId: c.id, tags: ['Segreto'], content: doc() }, master);
		expect(categoryTree(alice).flat[0].count).toBe(1);
		expect(categoryTree(master).flat[0].count).toBe(2);
		expect(listTags(alice).map((t) => t.name)).toEqual(['Città', 'Nord']);
	});
});

describe('riordino e cestino nell\'albero', () => {
	const base = { content: doc(), visibility: 'players' as const, playersCanEdit: false, categoryId: null, tags: [], fields: [], session: null };
	const titles = (u: Viewer = master) => pageTree(u).items.map((n) => (n.type === 'folder' ? n.name : n.type === 'page' ? n.title : '---'));
	const key = (id: number) => `page-${id}`;

	it('ordina cartelle, pagine e divisori nella stessa lista', () => {
		const a = createPage({ ...base, title: 'Alba' }, master);
		const b = createPage({ ...base, title: 'Bosco' }, master);
		const c = createCategory('Luoghi', null);
		const line = createDivider();
		expect(titles()).toEqual(['Luoghi', 'Alba', 'Bosco', '---']);
		expect(moveTreeNode(master, `divider-${line.id}`, { parent: null, before: key(b.id) })).toBe(true);
		expect(moveTreeNode(master, key(b.id), { parent: null, before: `folder-${c.id}` })).toBe(true);
		expect(titles()).toEqual(['Bosco', 'Luoghi', 'Alba', '---']);
	});

	it('una pagina dentro una pagina prende la sua cartella, e la segue quando cambia', () => {
		const luoghi = createCategory('Luoghi', null);
		const fazioni = createCategory('Fazioni', null);
		const citta = createPage({ ...base, title: 'Città', categoryId: luoghi.id }, master);
		const porto = createPage({ ...base, title: 'Porto' }, master);
		expect(moveTreeNode(master, key(porto.id), { parent: key(citta.id), before: null })).toBe(true);
		expect(getPageById(porto.id)).toMatchObject({ parentPageId: citta.id, categoryId: luoghi.id });
		updatePage(getPageById(citta.id)!, { ...base, title: 'Città', categoryId: fazioni.id }, master, true);
		expect(getPageById(porto.id)).toMatchObject({ parentPageId: citta.id, categoryId: fazioni.id });
		// Scelta un'altra cartella dal modulo, la pagina esce da quella che la conteneva.
		updatePage(getPageById(porto.id)!, { ...base, title: 'Porto', categoryId: luoghi.id }, master, true);
		expect(getPageById(porto.id)).toMatchObject({ parentPageId: null, categoryId: luoghi.id });
	});

	it('non accetta un posto impossibile, né voci che non si vedono', () => {
		const a = createCategory('A', null);
		const b = createCategory('B', a.id);
		expect(moveTreeNode(master, `folder-${a.id}`, { parent: `folder-${b.id}`, before: null })).toBe(false);
		expect(moveTreeNode(master, 'page-999', { parent: null, before: null })).toBe(false);
		const nota = createPage({ ...base, visibility: 'personal', title: 'Nota' }, alice);
		expect(moveTreeNode(master, key(nota.id), { parent: null, before: null })).toBe(false);
	});

	it('una pagina nel cestino lascia le sue alla cartella; recuperata le riprende', () => {
		const citta = createPage({ ...base, title: 'Città' }, master);
		const porto = createPage({ ...base, title: 'Porto' }, master);
		moveTreeNode(master, key(porto.id), { parent: key(citta.id), before: null });
		deletePage(citta.id);
		expect(titles()).toEqual(['Porto']);
		restorePage(citta.id);
		expect(titles()).toEqual(['Città']);
	});

	it('una cartella va nel cestino con quello che contiene e torna intera', () => {
		const luoghi = createCategory('Luoghi', null);
		const regni = createCategory('Regni', luoghi.id);
		const citta = createPage({ ...base, title: 'Città', categoryId: regni.id }, master);
		const nota = createPage({ ...base, visibility: 'personal', title: 'Nota', categoryId: luoghi.id }, alice);
		createPage({ ...base, title: 'Fuori' }, master);

		trashFolder(luoghi.id, master);
		expect(titles()).toEqual(['Fuori']);
		expect(listCategories()).toEqual([]);
		expect(categoryPath(regni.id)).toEqual([]);
		expect(listTrashedFolders()).toMatchObject([{ name: 'Luoghi', pages: 1 }]);
		// Le pagine della cartella non compaiono una per una: tornano con lei.
		expect(listTrash(master)).toEqual([]);
		// La pagina personale di Alice non è del Master: resta sua, fuori dalla cartella.
		expect(getPageById(nota.id)).toBeDefined();
		expect(titles(alice)).toContain('Nota');

		restoreFolder(luoghi.id);
		expect(listTrashedFolders()).toEqual([]);
		expect(listCategories().map((c) => c.name)).toEqual(['Luoghi', 'Regni']);
		expect(getPageById(citta.id)).toBeDefined();
		expect(titles()).toEqual(['Luoghi', 'Fuori']);
	});

	it('eliminata per sempre, la cartella porta via solo ciò che era nel cestino con lei', () => {
		const luoghi = createCategory('Luoghi', null);
		const citta = createPage({ ...base, title: 'Città', categoryId: luoghi.id }, master);
		const nota = createPage({ ...base, visibility: 'personal', title: 'Nota', categoryId: luoghi.id }, alice);
		trashFolder(luoghi.id, master);
		purgeFolder(luoghi.id);
		expect(listTrashedFolders()).toEqual([]);
		expect(getDb().select().from(schema.pages).where(eq(schema.pages.id, citta.id)).get()).toBeUndefined();
		expect(getPageById(nota.id)).toMatchObject({ categoryId: null });
	});
});

describe('colonna a lato', () => {
	it('il titoletto resta solo sulle immagini, ripulito', () => {
		const keep = (id: string) => id;
		expect(
			cleanFields(
				[
					{ label: ' Didascalia ', value: '', image: 'abc', title: '  Ritratto  ' },
					{ label: 'Senza', value: '', image: 'def', title: '   ' },
					{ label: 'Ruolo', value: 'Fixer', title: 'ignorato' },
					{ label: '', value: '', image: 'ghi', title: 'x'.repeat(100) }
				],
				keep
			)
		).toEqual([
			{ label: 'Didascalia', value: '', image: 'abc', title: 'Ritratto' },
			{ label: 'Senza', value: '', image: 'def' },
			{ label: 'Ruolo', value: 'Fixer' },
			{ label: '', value: '', image: 'ghi', title: 'x'.repeat(60) }
		]);
	});
});

describe('migrazione dei segreti', () => {
	it('il riquadro del segreto diventa blocchi oscurati, ogni blocco ha il suo id, le versioni riprendono quelli della pagina', () => {
		useMemoryDb(MIGRATIONS.indexOf(blocksMigration));
		const s = getSqlite();
		const legacy = JSON.stringify(
			doc(p('Pubblico'), { type: 'secret', content: [p('Segreto uno'), p('Segreto due')] }, { type: 'callout', attrs: { kind: 'note' }, content: [p('Nota'), { type: 'secret', content: [p('Nascosto')] }] })
		);
		s.prepare('INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (1, ?, ?, ?, ?, 0)').run('dm', 'DM', 'x', 'master');
		s.prepare("INSERT INTO pages (id, campaign_id, slug, title, content, visibility, has_secret, created_at, updated_at) VALUES (1, 1, 'torre', 'Torre', ?, 'players', 1, 0, 0)").run(legacy);
		s.prepare("INSERT INTO page_revisions (page_id, title, content, visibility, created_at) VALUES (1, 'Torre', ?, 'players', 0)").run(legacy);
		s.prepare("INSERT INTO pages_fts (rowid, title, body, secret_body) VALUES (1, 'Torre', 'Pubblico Nota', 'Segreto uno Segreto due Nascosto')").run();
		migrate(s);

		const page = getPageById(1)!;
		const blocks = (page.content as DocNode).content!;
		expect(blocks.map((b) => [b.type, blockVisibility(b)])).toEqual([
			['paragraph', null],
			['paragraph', 'master'],
			['paragraph', 'master'],
			// Il segreto dentro il riquadro nasconde tutto il riquadro: nel dubbio si nasconde di più.
			['callout', 'master']
		]);
		expect(blocks.every((b) => isBlockId(b.attrs?.id))).toBe(true);
		expect(new Set(blocks.map((b) => b.attrs!.id)).size).toBe(4);
		expect(JSON.stringify(blocks)).not.toContain('"secret"');
		expect(page.hasSecret).toBe(true);
		// La nota del riquadro ora è nascosta: il giocatore non la trova più.
		expect(searchPages('nota', alice)).toEqual([]);
		expect(searchPages('pubblico', alice).map((h) => h.title)).toEqual(['Torre']);
		const rev = getDb().select().from(schema.pageRevisions).get()!;
		expect((rev.content as DocNode).content!.map((b) => b.attrs?.id)).toEqual(blocks.map((b) => b.attrs!.id));
	});
});
