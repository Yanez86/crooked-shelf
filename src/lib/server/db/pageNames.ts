import type Database from 'better-sqlite3';
import { extract } from '../../content/extract.ts';
import { mapLinks, pageRef } from '../../content/links.ts';
import { isDoc, type DocNode, type PageField } from '../../content/types.ts';
import { slugify } from '../../slug.ts';

/**
 * Migrazione dopo la 0.24: i collegamenti puntano alla pagina e non più al suo indirizzo, che ora segue il titolo
 * (vedi server/pageNames.ts).
 * - Testi, versioni, pin ed elementi degli esagoni: l'indirizzo di una pagina diventa «#<id>», così tutto porta dove
 *   portava. Chi puntava a una pagina che non c'è resta un collegamento da creare.
 * - Le pagine rinominate prendono l'indirizzo del titolo che hanno; quello di prima porta ancora a loro.
 * - Le pagine nel cestino lasciano libero il loro nome.
 */
export function pageNamesMigration(db: Database.Database) {
	db.exec(`
	CREATE TABLE page_aliases (
		campaign_id INTEGER NOT NULL,
		slug TEXT NOT NULL,
		page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
		PRIMARY KEY (campaign_id, slug)
	);
	CREATE INDEX page_aliases_page ON page_aliases(page_id);
	`);
	const parse = <T>(raw: string, ok: (v: unknown) => boolean, none: T): T => {
		try {
			const v = JSON.parse(raw);
			return ok(v) ? v : none;
		} catch {
			return none;
		}
	};
	type Row = { id: number; campaign_id: number; slug: string; title: string; content: string; fields: string; deleted_at: number | null };
	const rows = db.prepare('SELECT id, campaign_id, slug, title, content, fields, deleted_at FROM pages ORDER BY id').all() as Row[];
	const idOf = new Map(rows.map((p) => [`${p.campaign_id}/${p.slug}`, p.id]));
	const bound = (campaign: number, doc: DocNode) =>
		mapLinks(doc, (target) => {
			const id = idOf.get(`${campaign}/${target}`);
			return id === undefined ? {} : { target: pageRef(id) };
		});

	// I collegamenti.
	const setPage = db.prepare('UPDATE pages SET content = ? WHERE id = ?');
	const clearLinks = db.prepare('DELETE FROM page_links WHERE from_page_id = ?');
	const addLink = db.prepare('INSERT INTO page_links (from_page_id, target_slug, secret) VALUES (?, ?, ?)');
	for (const p of rows) {
		const doc = parse<DocNode | null>(p.content, isDoc, null);
		const next = doc && bound(p.campaign_id, doc);
		if (!next || next === doc) continue;
		setPage.run(JSON.stringify(next), p.id);
		// Le pagine nel cestino non hanno collegamenti nell'indice: li riavranno se tornano.
		if (p.deleted_at !== null) continue;
		clearLinks.run(p.id);
		for (const l of extract(next, parse<PageField[]>(p.fields, Array.isArray, [])).links) addLink.run(p.id, l.target, l.secret ? 1 : 0);
	}
	const setRevision = db.prepare('UPDATE page_revisions SET content = ? WHERE id = ?');
	const revisionIds = db.prepare('SELECT r.id, p.campaign_id FROM page_revisions r JOIN pages p ON p.id = r.page_id').all() as { id: number; campaign_id: number }[];
	// Una alla volta: tutte insieme possono essere tante.
	const revision = db.prepare('SELECT content FROM page_revisions WHERE id = ?').pluck();
	for (const r of revisionIds) {
		const doc = parse<DocNode | null>(revision.get(r.id) as string, isDoc, null);
		const next = doc && bound(r.campaign_id, doc);
		if (next && next !== doc) setRevision.run(JSON.stringify(next), r.id);
	}
	for (const [table, owner] of [
		['map_pins', 'maps'],
		['hex_features', 'hex_maps']
	]) {
		const set = db.prepare(`UPDATE ${table} SET page_slug = ? WHERE id = ?`);
		const pins = db.prepare(`SELECT x.id, x.page_slug, p.campaign_id FROM ${table} x JOIN ${owner} m ON m.id = x.map_id JOIN pages p ON p.id = m.page_id WHERE x.page_slug IS NOT NULL`).all();
		for (const x of pins as { id: number; page_slug: string; campaign_id: number }[]) {
			const id = idOf.get(`${x.campaign_id}/${x.page_slug}`);
			if (id !== undefined) set.run(pageRef(id), x.id);
		}
	}

	// Gli indirizzi: prima si tengono quelli che vanno già bene, poi si danno gli altri in ordine di età.
	const setSlug = db.prepare('UPDATE pages SET slug = ? WHERE id = ?');
	const alias = db.prepare('INSERT INTO page_aliases (campaign_id, slug, page_id) VALUES (?, ?, ?)');
	const fits = (p: Row) => {
		const base = slugify(p.title);
		return p.slug === base || (p.slug.startsWith(`${base}-`) && /^\d+$/.test(p.slug.slice(base.length + 1)));
	};
	const taken = new Set(rows.filter((p) => p.deleted_at === null && fits(p)).map((p) => `${p.campaign_id}/${p.slug}`));
	const moving = rows.filter((p) => p.deleted_at !== null || !fits(p));
	for (const p of moving) setSlug.run(pageRef(p.id), p.id);
	for (const p of moving) {
		if (p.deleted_at !== null) continue;
		const base = slugify(p.title);
		let slug = base;
		for (let i = 2; taken.has(`${p.campaign_id}/${slug}`); i++) slug = `${base}-${i}`;
		taken.add(`${p.campaign_id}/${slug}`);
		setSlug.run(slug, p.id);
	}
	for (const p of moving) if (!taken.has(`${p.campaign_id}/${p.slug}`)) alias.run(p.campaign_id, p.slug, p.id);
}
