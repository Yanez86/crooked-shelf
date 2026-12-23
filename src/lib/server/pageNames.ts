import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb, schema } from './db/index.ts';
import { slugify } from '../slug.ts';
import { extract } from '../content/extract.ts';
import { mapLinks, pageRef, refId } from '../content/links.ts';
import { isDoc, type DocNode, type PageField } from '../content/types.ts';
import { campaignId, ofCampaign } from './campaigns.ts';

/**
 * Nomi e indirizzi delle pagine. L'indirizzo segue il titolo; quelli di prima restano in `page_aliases` e portano alla
 * pagina finché un'altra non prende quel nome. I collegamenti puntano alla pagina (vedi content/links.ts), non al nome.
 * Una pagina nel cestino non occupa un nome: il suo indirizzo è un segnaposto («#12») finché non torna.
 */
const { pages, pageAliases, pageLinks, pageRevisions, maps, mapPins, hexMaps, hexFeatures } = schema;

const live = sql`${pages.deletedAt} IS NULL`;

/** Se `slug` è `base` col numero che distingue le pagine omonime («porto-2»). */
const numbered = (slug: string, base: string) => slug.startsWith(`${base}-`) && /^\d+$/.test(slug.slice(base.length + 1));

export function uniquePageSlug(base: string, excludeId?: number): string {
	const taken = (slug: string) => {
		const hit = getDb().select({ id: pages.id }).from(pages).where(and(ofCampaign(pages), eq(pages.slug, slug))).get();
		return !!hit && hit.id !== excludeId;
	};
	let slug = base;
	for (let i = 2; taken(slug); i++) slug = `${base}-${i}`;
	return slug;
}

/** L'indirizzo che spetta alla pagina con questo titolo: quello che ha, se va ancora bene. */
export function slugFor(page: { id: number; slug: string; title: string }, title: string): string {
	const base = slugify(title);
	if (page.slug === base || (slugify(page.title) === base && numbered(page.slug, base))) return page.slug;
	return uniquePageSlug(base, page.id);
}

/**
 * Le pagine che si chiamano così, tra quelle non nel cestino: chi ha quell'indirizzo, se no una pagina con quel titolo
 * (il suo indirizzo ha un numero), se no chi lo aveva prima.
 */
export function resolveNames(names: string[]): Map<string, number> {
	const out = new Map<string, number>();
	const want = [...new Set(names)].filter((n) => n && !n.startsWith('#'));
	if (!want.length) return out;
	const db = getDb();
	for (const r of db.select({ id: pages.id, slug: pages.slug }).from(pages).where(and(ofCampaign(pages), inArray(pages.slug, want), live)).all()) out.set(r.slug, r.id);
	for (const name of want) {
		if (out.has(name)) continue;
		// «.» viene subito dopo «-»: sono gli indirizzi che cominciano con «nome-».
		const twin = db
			.select({ id: pages.id, slug: pages.slug, title: pages.title })
			.from(pages)
			.where(and(ofCampaign(pages), sql`${pages.slug} > ${`${name}-`} AND ${pages.slug} < ${`${name}.`}`, live))
			.orderBy(pages.id)
			.all()
			.find((p) => numbered(p.slug, name) && slugify(p.title) === name);
		if (twin) out.set(name, twin.id);
	}
	const rest = want.filter((n) => !out.has(n));
	if (rest.length)
		for (const r of db
			.select({ slug: pageAliases.slug, id: pages.id })
			.from(pageAliases)
			.innerJoin(pages, eq(pages.id, pageAliases.pageId))
			.where(and(eq(pageAliases.campaignId, campaignId()), inArray(pageAliases.slug, rest), live))
			.all())
			out.set(r.slug, r.id);
	return out;
}

export const resolveName = (name: string) => resolveNames([name]).get(name);

/** Il bersaglio per una pagina scritta per nome: la pagina, se c'è, o il nome di quella da creare. */
export function refOfName(name: string): string {
	const id = resolveName(name);
	return id === undefined ? name : pageRef(id);
}

/** Come può essere scritto un collegamento a questa pagina: il suo id, e i nomi che oggi portano a lei. */
export function targetsOf(id: number): string[] {
	const db = getDb();
	const p = db.select({ slug: pages.slug, title: pages.title }).from(pages).where(eq(pages.id, id)).get();
	if (!p) return [pageRef(id)];
	const names = [p.slug, slugify(p.title), ...db.select({ slug: pageAliases.slug }).from(pageAliases).where(eq(pageAliases.pageId, id)).all().map((a) => a.slug)];
	const now = resolveNames(names);
	return [pageRef(id), ...new Set(names.filter((n) => now.get(n) === id))];
}

/** Gli id, tra questi, delle pagine che ci sono (di questa campagna e non nel cestino). */
export function liveIds(ids: number[]): Set<number> {
	if (!ids.length) return new Set();
	return new Set(getDb().select({ id: pages.id }).from(pages).where(and(ofCampaign(pages), inArray(pages.id, ids), live)).all().map((r) => r.id));
}

/**
 * Lega alle pagine i collegamenti scritti per nome. Anche quelli a una pagina che non c'è più, se adesso ce n'è un'altra
 * col nome che si legge nel collegamento.
 */
export function bindLinks(doc: DocNode): DocNode {
	const targets = extract(doc).links.map((l) => l.target);
	const alive = liveIds(targets.map(refId).filter((id): id is number => id !== null));
	const names: string[] = [];
	const nameOf = (target: string, title: string) => {
		const id = refId(target);
		return id === null ? target : alive.has(id) ? null : slugify(title, '');
	};
	mapLinks(doc, (target, title) => {
		const n = nameOf(target, title);
		if (n) names.push(n);
		return {};
	});
	const found = resolveNames(names);
	return mapLinks(doc, (target, title) => {
		const id = found.get(nameOf(target, title) ?? '');
		return id === undefined ? {} : { target: pageRef(id) };
	});
}

export function writeLinks(id: number, links: { target: string; secret: boolean }[]) {
	const db = getDb();
	db.delete(pageLinks).where(eq(pageLinks.fromPageId, id)).run();
	if (links.length) db.insert(pageLinks).values(links.map((l) => ({ fromPageId: id, targetSlug: l.target, secret: l.secret }))).run();
}

/** Cambia i collegamenti di una pagina e delle sue versioni, senza farne una modifica (data e autore restano quelli). */
export function rewriteLinks(id: number, f: (doc: DocNode) => DocNode) {
	const db = getDb();
	const p = db.select({ content: pages.content, fields: pages.fields }).from(pages).where(eq(pages.id, id)).get();
	if (!p || !isDoc(p.content)) return;
	const doc = f(p.content);
	if (doc !== p.content) {
		db.update(pages).set({ content: doc }).where(eq(pages.id, id)).run();
		writeLinks(id, extract(doc, (p.fields ?? []) as PageField[]).links);
	}
	for (const r of db.select({ id: pageRevisions.id, content: pageRevisions.content }).from(pageRevisions).where(eq(pageRevisions.pageId, id)).all()) {
		if (!isDoc(r.content)) continue;
		const old = f(r.content);
		if (old !== r.content) db.update(pageRevisions).set({ content: old }).where(eq(pageRevisions.id, r.id)).run();
	}
}

const PIN_TABLES = [
	{ table: mapPins, owner: maps },
	{ table: hexFeatures, owner: hexMaps }
] as const;

/** Sposta su un altro bersaglio i pin e gli elementi degli esagoni di questa campagna. */
function movePins(from: string[], to: string) {
	for (const { table, owner } of PIN_TABLES)
		getDb()
			.update(table)
			.set({ pageSlug: to })
			.where(and(inArray(table.pageSlug, from), sql`${table.mapId} IN (SELECT ${owner.id} FROM ${owner} JOIN ${pages} ON ${pages.id} = ${owner.pageId} WHERE ${ofCampaign(pages)})`))
			.run();
}

/**
 * Una pagina ha preso questo nome: non è più di quella che lo aveva prima, e i collegamenti che la aspettavano (o che
 * portavano a una pagina nel cestino con quel nome) si legano a lei.
 */
export function claimName(slug: string, id: number) {
	const db = getDb();
	db.delete(pageAliases).where(and(eq(pageAliases.campaignId, campaignId()), eq(pageAliases.slug, slug))).run();
	bindName(slug, id);
}

/** I collegamenti e i pin che aspettavano questo nome si legano alla pagina. */
export function bindName(slug: string, id: number) {
	const db = getDb();
	const alive = sql`SELECT '#' || p.id FROM pages p WHERE p.campaign_id = ${campaignId()} AND p.deleted_at IS NULL`;
	const from = db
		.selectDistinct({ id: pageLinks.fromPageId })
		.from(pageLinks)
		.innerJoin(pages, eq(pages.id, pageLinks.fromPageId))
		.where(and(ofCampaign(pages), sql`(${pageLinks.targetSlug} = ${slug} OR (${pageLinks.targetSlug} GLOB '#*' AND ${pageLinks.targetSlug} NOT IN (${alive})))`))
		.all();
	for (const r of from) rewriteLinks(r.id, bindLinks);
	const gone = db
		.select({ id: pages.id, title: pages.title })
		.from(pages)
		.where(and(ofCampaign(pages), sql`${pages.deletedAt} IS NOT NULL`))
		.all()
		.filter((p) => slugify(p.title) === slugify(slug));
	movePins([slug, ...gone.map((p) => pageRef(p.id))], pageRef(id));
}

/** Un indirizzo che la pagina non ha più, o che le era stato chiesto: porta a lei, se non è di un'altra. */
export function keepAlias(slug: string, id: number) {
	const taken = getDb().select({ id: pages.id }).from(pages).where(and(ofCampaign(pages), eq(pages.slug, slug))).get();
	if (taken || slug.startsWith('#')) return;
	getDb()
		.insert(pageAliases)
		.values({ campaignId: campaignId(), slug, pageId: id })
		.onConflictDoUpdate({ target: [pageAliases.campaignId, pageAliases.slug], set: { pageId: id } })
		.run();
}

/** Una pagina eliminata per sempre: i pin tornano ad aspettare una pagina col suo nome. */
export function forgetPins(id: number, title: string) {
	movePins([pageRef(id)], slugify(title));
}
