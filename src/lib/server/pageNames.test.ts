import { beforeEach, describe, expect, it } from 'vitest';
import { getSqlite, migrate, schema, useMemoryDb } from './db/index.ts';
import { MIGRATIONS } from './db/migrations.ts';
import { pageNamesMigration } from './db/pageNames.ts';
import { backlinks, createPage, deletePage, findPage, freshTitles, getPageById, getPageBySlug, getRevision, linkedPage, listRevisions, pageRefFrom, purgePage, renderPage, resolverFor, restorePage, updatePage, type PageRow } from './pages.ts';
import { createMap, getMapOfPage, mapsForPage, pinsOf, savePin } from './maps.ts';
import { exportWorld, importPack, readPack } from './worldpack.ts';
import type { DocNode } from '../content/types.ts';
import type { Viewer } from '../access.ts';

const master: Viewer = { id: 1, role: 'master' };
const alice: Viewer = { id: 2, role: 'player' };
const labels = { secret: 'S', note: 'N', tip: 'T', warning: 'W', missing: 'M' };
const EMPTY: DocNode = { type: 'doc', content: [{ type: 'paragraph' }] };
const base = { content: EMPTY as unknown, visibility: 'players' as const, playersCanEdit: false, categoryId: null, tags: [], fields: [], session: null };
const links = (...to: [target: string, title: string][]): DocNode => ({ type: 'doc', content: [{ type: 'paragraph', content: to.map(([target, title]) => ({ type: 'wikiLink', attrs: { target, title, label: null } })) }] });

const users = () => {
	for (const [id, role] of [[1, 'master'], [2, 'player']]) getSqlite().prepare("INSERT INTO users (id, username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, 'x', 'player', 0)").run(id, `u${id}`, role);
};
const make = (title: string, more: Partial<Parameters<typeof createPage>[0]> = {}) => createPage({ ...base, title, ...more }, master);
const now = (p: PageRow) => getPageById(p.id)!;
const rename = (p: PageRow, title: string) => updatePage(now(p), { ...base, visibility: now(p).visibility, content: now(p).content, fields: now(p).fields, title }, master, true);
const hrefs = (p: PageRow, u: Viewer = master) => [...renderPage(now(p), u, labels).html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const side = (value: string) => [{ label: 'L', value }];
const sideHtml = (p: PageRow) => renderPage(now(p), master, labels).fields[0].html;

beforeEach(() => {
	useMemoryDb();
	users();
});

describe('indirizzi', () => {
	it('seguono il titolo; quello di prima porta alla pagina finché nessuno prende il nome', () => {
		const inn = make('Locanda');
		expect(rename(inn, 'Tempio')).toBe('tempio');
		expect(getPageBySlug('locanda')).toBeUndefined();
		expect(findPage('locanda')?.id).toBe(inn.id);
		const other = make('Locanda');
		expect(other.slug).toBe('locanda');
		expect(findPage('locanda')?.id).toBe(other.id);
		// Tornata al nome di prima, che adesso è di un'altra.
		expect(rename(inn, 'Locanda')).toBe('locanda-2');
		// Salvare senza cambiare titolo non cambia l'indirizzo, neanche se il nome si è liberato.
		rename(other, 'Porto');
		expect(rename(inn, 'Locanda')).toBe('locanda-2');
		expect(findPage('tempio')?.id).toBe(inn.id);
	});

	it('il cestino libera il nome, e chi torna prende un numero se serve', () => {
		const a = make('Porto');
		deletePage(a.id);
		expect(findPage('porto')).toBeUndefined();
		const b = make('Porto');
		expect(b.slug).toBe('porto');
		restorePage(a.id);
		expect(now(a).slug).toBe('porto-2');
		const c = make('Faro');
		deletePage(c.id);
		restorePage(c.id);
		expect(now(c).slug).toBe('faro');
	});
});

describe('collegamenti', () => {
	it('seguono la pagina anche se un’altra prende il suo nome, versioni comprese', () => {
		const inn = make('Locanda');
		const from = make('Diario', { content: links(['locanda', 'Locanda']) });
		rename(inn, 'Tempio');
		make('Locanda');
		expect(hrefs(from)).toEqual(['/wiki/tempio']);
		expect(backlinks('tempio', master)).toEqual([{ slug: 'diario', title: 'Diario' }]);
		expect(backlinks('locanda', master)).toEqual([]);
		const rev = getRevision(now(from), listRevisions(now(from), master)[0].id, master)!;
		expect(JSON.stringify(rev.content)).toContain(`"#${inn.id}"`);
		expect(JSON.stringify(freshTitles(now(from).content as DocNode, master))).toContain('"title":"Tempio"');
	});

	it('uno rosso si lega alla pagina quando nasce, anche col titolo cambiato prima di salvare', () => {
		const from = make('Diario', { content: links(['porto', 'Porto'], ['torre', 'Torre']) });
		const port = make('Porto');
		const tower = make('Torre alta', { slug: 'torre' });
		expect(tower.slug).toBe('torre-alta');
		rename(port, 'Rada');
		make('Porto');
		make('Torre');
		expect(hrefs(from)).toEqual(['/wiki/rada', '/wiki/torre-alta']);
	});

	it('a una pagina nel cestino è rosso; torna con lei, o passa a una nuova con quel nome', () => {
		const a = make('Porto');
		const from = make('Diario', { content: links(['porto', 'Porto']) });
		deletePage(a.id);
		expect(hrefs(from)).toEqual(['/wiki/new?title=Porto&amp;slug=porto']);
		restorePage(a.id);
		expect(hrefs(from)).toEqual(['/wiki/porto']);
		deletePage(a.id);
		purgePage(a.id);
		const b = make('Porto');
		expect(hrefs(from)).toEqual(['/wiki/porto']);
		expect(backlinks('porto', master)).toHaveLength(1);
		expect(JSON.stringify(now(from).content)).toContain(`"#${b.id}"`);
	});

	it('scritti a mano nella colonna a lato: chi si chiama così adesso, poi chi si chiamava così', () => {
		const inn = make('Locanda');
		rename(inn, 'Tempio');
		const a = make('A', { fields: side('[[Tempio]]') });
		const b = make('B', { fields: side('[[Locanda]]') });
		expect(sideHtml(a)).toContain('href="/wiki/tempio"');
		expect(sideHtml(b)).toContain('href="/wiki/tempio"');
		expect(backlinks('tempio', master).map((x) => x.title)).toEqual(['A', 'B']);
		make('Locanda');
		expect(sideHtml(b)).toContain('href="/wiki/locanda"');
	});

	it('tra due omonime vale la prima, e l’altra quando resta sola', () => {
		const one = make('Porto');
		const two = make('Porto');
		expect(resolverFor(['porto'], master)('porto')?.slug).toBe('porto');
		rename(one, 'Rada');
		expect(resolverFor(['porto'], master)('porto')?.slug).toBe(two.slug);
	});

	it('chi non vede la pagina non ne scopre il nome nuovo', () => {
		const inn = make('Locanda', { visibility: 'master' });
		const from = make('Diario', { content: links(['locanda', 'Locanda']) });
		rename(inn, 'Covo segreto');
		expect(renderPage(now(from), alice, labels).html).toBe('<p><span class="wikilink-hidden">Locanda</span></p>');
		expect(JSON.stringify(freshTitles(now(from).content as DocNode, alice))).not.toContain('Covo');
	});
});

const mapWithPin = (page: string) => {
	getSqlite().prepare("INSERT OR IGNORE INTO files (id, sha256, name, mime, size, width, height, created_at) VALUES ('ffffffffffffffff', 'x', 'm', 'image/png', 1, 10, 10, 0)").run();
	const map = make('Mappa', { kind: 'map' });
	const m = createMap(map, { parentId: null, scale: null, unit: '' }, { id: 'ffffffffffffffff', width: 10, height: 10 }, 1);
	savePin(m.id, { x: 1, y: 1, label: 'P', description: '', icon: 'pin', color: 'red', pageSlug: page, targetMapId: null, layerId: null, visibility: 'players' });
	return m;
};

it('i pin seguono la pagina, dal collegamento da creare al cestino', () => {
	const m = mapWithPin('porto');
	const pin = () => pinsOf(m.id, master)[0].pageSlug;
	const see = (u: Viewer) => linkedPage(pin(), resolverFor([pin()!], u), u);
	expect(see(alice)).toEqual({ slug: 'porto', title: '', missing: true });
	const port = make('Porto');
	rename(port, 'Rada');
	expect(see(alice)).toEqual({ slug: 'rada', title: 'Rada' });
	expect(mapsForPage(port.id, alice)).toEqual([{ slug: 'mappa', title: 'Mappa' }]);
	deletePage(port.id);
	expect(see(master)).toEqual({ slug: 'rada', title: '', missing: true });
	expect(see(alice)).toBeNull();
	purgePage(port.id);
	expect(pin()).toBe('rada');
	expect(pageRefFrom('Porto nuovo', master)).toBe('porto-nuovo');
	expect(pageRefFrom('Mappa', master)).toBe(`#${getPageBySlug('mappa')!.id}`);
});

it('il pacchetto mondo porta indirizzi, non numeri, e nella campagna nuova i collegamenti tornano giusti', () => {
	const inn = make('Locanda');
	const hidden = make('Covo', { visibility: 'master' });
	make('Diario', { content: links(['locanda', 'Locanda'], ['covo', 'Covo']) });
	rename(inn, 'Tempio');
	rename(hidden, 'Covo del drago');
	const opts = { name: 'W', allPages: true, categoryIds: [], tagIds: [], maps: true, timeline: true, templates: true, calendar: false, themes: false, secrets: false };
	const r = readPack(Buffer.from(exportWorld(opts as unknown as Parameters<typeof exportWorld>[0], master)));
	if (!r.ok) throw new Error('pacchetto');
	const json = new TextDecoder().decode(r.pack.entries['pages.json']);
	expect(json).toContain('"target": "tempio"');
	expect(json).not.toMatch(/"#\d+"|covo-del-drago/);
	useMemoryDb();
	users();
	// Una pagina che c'è già non si prende i collegamenti del pacchetto.
	const mine = make('Tempio');
	importPack(r.pack, { conflict: 'rename', calendar: false }, master);
	expect(getPageBySlug('tempio')?.id).toBe(mine.id);
	expect(hrefs(getPageBySlug('diario')!)[0]).toBe('/wiki/tempio-2');
	expect(getSqlite().prepare("SELECT count(*) FROM page_links WHERE target_slug LIKE 'pack:%'").pluck().get()).toBe(0);
});

it('migrazione: tutto porta dove portava, e gli indirizzi si allineano ai titoli', () => {
	useMemoryDb(MIGRATIONS.indexOf(pageNamesMigration));
	users();
	const db = getSqlite();
	if (!db.prepare('SELECT 1 FROM campaigns WHERE id = 1').get()) db.prepare("INSERT INTO campaigns (id, name, master_id, created_at) VALUES (1, 'C', 1, 0)").run();
	const add = db.prepare("INSERT INTO pages (id, campaign_id, slug, title, content, visibility, created_at, updated_at, deleted_at, fields, kind) VALUES (?, 1, ?, ?, ?, 'players', 0, 7, ?, '[]', ?)");
	const text = JSON.stringify(links(['locanda', 'Locanda'], ['porto', 'Porto'], ['cestinata', 'Cestinata'], ['nuova', 'Nuova']));
	add.run(1, 'locanda', 'Tempio', JSON.stringify(EMPTY), null, 'page');
	add.run(2, 'porto-2', 'Porto', JSON.stringify(EMPTY), null, 'page');
	add.run(3, 'porto', 'Porto', JSON.stringify(EMPTY), null, 'page');
	add.run(4, 'cestinata', 'Cestinata', JSON.stringify(EMPTY), 5, 'page');
	add.run(5, 'diario', 'Diario', text, null, 'page');
	add.run(6, 'mappa', 'Tempio', 'rotto', null, 'map');
	db.prepare("INSERT INTO page_revisions (page_id, title, content, fields, visibility, has_secret, created_at) VALUES (5, 'Diario', ?, '[]', 'players', 0, 0)").run(text);
	db.exec("INSERT INTO page_links (from_page_id, target_slug) VALUES (5, 'locanda')");
	db.exec("INSERT INTO files (id, sha256, name, mime, size, width, height, created_at) VALUES ('f1', 'x', 'm', 'image/png', 1, 10, 10, 0)");
	db.exec("INSERT INTO maps (id, page_id, slug, title, file_id, width, height, visibility, created_at, updated_at) VALUES (1, 6, 'mappa', 'M', 'f1', 10, 10, 'players', 0, 0)");
	db.exec("INSERT INTO map_pins (map_id, x, y, label, page_slug, visibility) VALUES (1, 1, 1, 'P', 'locanda', 'players'), (1, 1, 1, 'Q', 'nuova', 'players')");
	migrate(db);
	const slugs = db.prepare('SELECT slug FROM pages ORDER BY id').pluck().all();
	expect(slugs).toEqual(['tempio', 'porto-2', 'porto', '#4', 'diario', 'tempio-2']);
	expect(findPage('locanda')?.id).toBe(1);
	expect(hrefs(getPageById(5)!)).toEqual(['/wiki/tempio', '/wiki/porto', '/wiki/new?title=Cestinata&amp;slug=cestinata', '/wiki/new?title=Nuova&amp;slug=nuova']);
	expect(getPageById(5)!.updatedAt).toBe(7);
	expect(db.prepare('SELECT content FROM page_revisions').pluck().get()).toContain('"#1"');
	expect(backlinks('tempio', master)).toEqual([{ slug: 'diario', title: 'Diario' }]);
	expect(pinsOf(getMapOfPage(6)!.id, master).map((p) => p.pageSlug)).toEqual(['#1', 'nuova']);
	restorePage(4);
	expect(hrefs(getPageById(5)!)[2]).toBe('/wiki/cestinata');
	expect(schema.pageAliases).toBeDefined();
});
