import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { getDb, getSqlite, schema } from './db/index.ts';
import { slugify } from '../slug.ts';
import { mapLinks, pageRef, refId } from '../content/links.ts';
import { bindLinks, bindName, claimName, forgetPins, keepAlias, resolveName, resolveNames, slugFor, targetsOf, uniquePageSlug, writeLinks } from './pageNames.ts';
import { extract, uploadedImages } from '../content/extract.ts';
import { mergeBlocks, visibleBlocks } from '../content/blocks.ts';
import { renderDoc, type LinkTarget, type RenderOptions } from '../content/render.ts';
import { fromMarkdown } from '../content/markdown.ts';
import { EMPTY_DOC, isDoc, type DocNode, type PageField, type SessionInfo } from '../content/types.ts';
import { authorKey, canSeeBlock, canView, isMaster, SHEET_VISIBILITIES, type Viewer } from '../access.ts';
import type { Visibility } from '../roles.ts';
import type { PageKind } from '../pageKinds.ts';
import { visibleTo } from './visibility.ts';
import { campaignId, currentCampaign, isMember, ofCampaign } from './campaigns.ts';
import { isHomePage } from './settings.ts';
import { ensureTags, pageTree, syncBranch, tagsForPages } from './taxonomy.ts';
import { syncSessionEvent } from './timeline.ts';
import { hasRule } from './rules/index.ts';
import { addFileUses, clearFileUses, getFile } from './files.ts';
import { clearRollTables, writeRollTables } from './rollTables.ts';
import type { PageCover } from '../covers.ts';
import { childrenOf, locate, type TreeNode } from '../tree.ts';

const { pages, pageAliases, pageTags, pageLinks, users, categories, pageRevisions } = schema;

export type PageRow = typeof pages.$inferSelect;

export const TITLE_MAX = 200;

export function getPageBySlug(slug: string): PageRow | undefined {
	return getDb()
		.select()
		.from(pages)
		.where(and(ofCampaign(pages), eq(pages.slug, slug), sql`${pages.deletedAt} IS NULL`))
		.get();
}

/** La pagina a questo indirizzo, anche uno che aveva prima (o «#12», come nei collegamenti dell'editor). */
export function findPage(slug: string): PageRow | undefined {
	const id = refId(slug);
	if (id !== null) return getPageById(id);
	const page = getPageBySlug(slug);
	if (page) return page;
	const old = getDb()
		.select({ id: pageAliases.pageId })
		.from(pageAliases)
		.where(and(eq(pageAliases.campaignId, campaignId()), eq(pageAliases.slug, slug)))
		.get();
	return old && getPageById(old.id);
}

export interface PageInput {
	title: string;
	content: unknown;
	visibility: Visibility;
	playersCanEdit: boolean;
	categoryId: number | null;
	tags: string[];
	/** Indirizzo richiesto (da un collegamento rosso), solo alla creazione: se il titolo ne dà un altro, porta comunque alla pagina. */
	slug?: string;
	fields: PageField[];
	/** Da dove viene (vedi la colonna `template`), solo informativo. */
	template?: string | null;
	/** Tipo di pagina: alla creazione (predefinito «page»); in modifica solo tra pagina e template. */
	kind?: PageKind;
	/** Dati del resoconto di sessione, se la pagina lo è. */
	session: SessionInfo | null;
	/** Icona nell'albero; undefined = lascia quella che c'è. */
	icon?: string | null;
	/** Copertina in alto; undefined = lascia quella che c'è. */
	cover?: PageCover | null;
	/** Solo alla creazione: la scheda di questo giocatore (vedi sheets.ts). */
	sheetOf?: number | null;
	/** Solo alla creazione: la pagina che la contiene nell'albero (una pagina nuova dentro una scheda). */
	parentPageId?: number | null;
}

/** Le colonne della copertina (null = nessuna copertina). */
function coverColumns(c: PageCover | null) {
	return { coverImageId: c?.image ?? null, coverColor: c?.color ?? null, coverY: c?.y ?? 50 };
}

/** La copertina di una pagina, se ce l'ha (un'immagine che non c'è più non conta). */
export function pageCover(p: Pick<PageRow, 'coverImageId' | 'coverColor' | 'coverY'>): PageCover | null {
	if (p.coverImageId && getFile(p.coverImageId)) return { image: p.coverImageId, color: null, y: p.coverY };
	if (p.coverColor) return { image: null, color: p.coverColor, y: p.coverY };
	return null;
}

/** Il testo di una pagina come lo vede chi guarda: senza i blocchi che non può vedere (i segreti, se non è il Master). */
export function viewContent(content: unknown, u: Viewer | null): DocNode {
	return visibleBlocks(isDoc(content) ? content : EMPTY_DOC, (v) => canSeeBlock(v, u));
}

/**
 * Il testo da salvare (vedi mergeBlocks): chi scrive non crea blocchi che non vede (solo il Master scrive segreti),
 * e i blocchi della pagina che non vede (`stored`, la pagina di prima) tornano al loro posto.
 */
function normalizeContent(raw: unknown, u: Viewer, stored: unknown = null): DocNode {
	return mergeBlocks(isDoc(raw) ? raw : EMPTY_DOC, isDoc(stored) ? stored : null, (v) => canSeeBlock(v, u));
}

/** Una scheda giocatore: sta nella cartella PG e la vedono tutti i giocatori. */
export const isSheet = (p: Pick<PageRow, 'sheetOf'>) => p.sheetOf !== null;

/** La scheda di chi è al tavolo non va nel cestino; quella di chi ha lasciato la campagna il Master la può eliminare. */
export const lockedSheet = (p: Pick<PageRow, 'sheetOf'>) => p.sheetOf !== null && isMember(campaignId(), p.sheetOf);

/** La prima immagine della colonna a lato è l'immagine della pagina (galleria, anteprima dei collegamenti). */
function coverOf(fields: PageField[]): string | null {
	return fields.find((f) => f.image && getFile(f.image))?.image ?? null;
}

/** I file della pagina (testo, colonna a lato, copertina) segnati come usati da lei: da qui si decide chi li può scaricare. */
function noteFiles(id: number, doc: DocNode, fields: PageField[], cover: string | null | undefined) {
	addFileUses('page', id, [...uploadedImages(doc).map((i) => i.id), ...fields.map((f) => f.image), cover]);
}

function writeIndex(id: number, title: string, doc: DocNode, fields: PageField[]) {
	const ex = extract(doc, fields);
	writeLinks(id, ex.links);
	const s = getSqlite();
	s.prepare('DELETE FROM pages_fts WHERE rowid = ?').run(id);
	s.prepare('INSERT INTO pages_fts (rowid, title, body, secret_body) VALUES (?, ?, ?, ?)').run(
		id,
		title,
		ex.body,
		ex.secretBody
	);
	writeRollTables(id, doc);
	return ex;
}

/** Salva una versione della pagina così com'è dopo una modifica. */
function writeRevision(id: number) {
	const p = getDb().select().from(pages).where(eq(pages.id, id)).get();
	if (!p) return;
	getDb()
		.insert(pageRevisions)
		.values({
			pageId: id,
			title: p.title,
			content: p.content,
			fields: p.fields ?? [],
			visibility: p.visibility,
			hasSecret: p.hasSecret,
			editedBy: p.updatedBy,
			createdAt: p.updatedAt
		})
		.run();
}

function writeTags(id: number, names: string[]) {
	const db = getDb();
	db.delete(pageTags).where(eq(pageTags.pageId, id)).run();
	const ids = [...new Set(ensureTags(names))];
	if (ids.length) db.insert(pageTags).values(ids.map((tagId) => ({ pageId: id, tagId }))).run();
}

/** Un template non è un resoconto: i suoi dati di sessione dicono solo che le sue copie lo saranno. */
const sessionOf = (kind: PageKind, session: SessionInfo | null) => (kind === 'template' ? null : session);

/** `extra` scrive, nella stessa transazione, ciò che serve al tipo di pagina (mappa, cronologia). */
export function createPage(input: PageInput, u: Viewer, extra?: (page: PageRow) => void): PageRow {
	const doc = bindLinks(normalizeContent(input.content, u));
	const now = Date.now();
	const kind = input.kind ?? 'page';
	return getDb().transaction(() => {
		const row = getDb()
			.insert(pages)
			.values({
				campaignId: campaignId(),
				slug: uniquePageSlug(slugify(input.title)),
				title: input.title,
				content: doc,
				visibility: input.visibility,
				playersCanEdit: input.playersCanEdit,
				hasSecret: extract(doc).hasSecret,
				categoryId: input.categoryId,
				fields: input.fields,
				imageId: coverOf(input.fields),
				template: input.template ?? null,
				session: input.session,
				icon: input.icon ?? null,
				...coverColumns(input.cover ?? null),
				kind,
				authorId: u.id,
				updatedBy: u.id,
				createdAt: now,
				updatedAt: now,
				sheetOf: input.sheetOf ?? null,
				parentPageId: input.parentPageId ?? null
			})
			.returning()
			.get();
		writeIndex(row.id, row.title, doc, input.fields);
		noteFiles(row.id, doc, input.fields, row.coverImageId);
		writeTags(row.id, input.tags);
		syncSessionEvent(row, sessionOf(kind, input.session));
		writeRevision(row.id);
		claimName(row.slug, row.id);
		const asked = input.slug ? slugify(input.slug) : row.slug;
		if (asked !== row.slug && !findPage(asked)) {
			keepAlias(asked, row.id);
			bindName(asked, row.id);
		}
		extra?.(row);
		// Un collegamento a sé stessa si è legato adesso.
		return getPageById(row.id)!;
	});
}

/** Pagina e template si scambiano; mappe e cronologie restano quello che sono. */
const nextKind = (page: PageRow, want: PageKind | undefined): PageKind =>
	want && page.kind !== want && ['page', 'template'].includes(page.kind) && ['page', 'template'].includes(want) ? want : page.kind;

/** Aggiorna una pagina. `manage` = può cambiare visibilità e permessi. Restituisce il suo indirizzo, che segue il titolo. */
export function updatePage(page: PageRow, input: PageInput, u: Viewer, manage: boolean, extra?: () => void): string {
	const sheet = isSheet(page);
	const doc = bindLinks(normalizeContent(input.content, u, page.content));
	// La scheda resta una pagina, nella sua cartella, visibile ai giocatori.
	const kind = sheet ? page.kind : nextKind(page, input.kind);
	const categoryId = sheet ? page.categoryId : input.categoryId;
	const visibility = manage && (!sheet || SHEET_VISIBILITIES.includes(input.visibility)) ? input.visibility : page.visibility;
	// Scegliere un'altra cartella la porta fuori dalla pagina che la conteneva.
	const moved = categoryId !== page.categoryId;
	return getDb().transaction(() => {
		const slug = slugFor(page, input.title);
		getDb()
			.update(pages)
			.set({
				slug,
				title: input.title,
				content: doc,
				hasSecret: extract(doc).hasSecret,
				categoryId,
				fields: input.fields,
				imageId: coverOf(input.fields),
				session: input.session,
				...(input.icon !== undefined ? { icon: input.icon } : {}),
				...(input.cover !== undefined ? coverColumns(input.cover) : {}),
				kind,
				updatedBy: u.id,
				updatedAt: Math.max(Date.now(), page.updatedAt + 1),
				...(manage ? { visibility, playersCanEdit: input.playersCanEdit } : {}),
				...(moved ? { parentPageId: null } : {})
			})
			.where(eq(pages.id, page.id))
			.run();
		if (moved) syncBranch(page.id, categoryId);
		writeIndex(page.id, input.title, doc, input.fields);
		noteFiles(page.id, doc, input.fields, input.cover !== undefined ? input.cover?.image : page.coverImageId);
		writeTags(page.id, input.tags);
		syncSessionEvent({ id: page.id, title: input.title, visibility, authorId: page.authorId }, sessionOf(kind, input.session));
		writeRevision(page.id);
		if (slug !== page.slug) {
			claimName(slug, page.id);
			keepAlias(page.slug, page.id);
		}
		extra?.();
		return slug;
	});
}

/** La home non si elimina: per cambiarla si sceglie un'altra pagina. Neanche la scheda di chi è al tavolo. */
export function deletePage(id: number, at = Date.now()) {
	if (isHomePage(id)) return;
	const page = getDb().select({ sheetOf: pages.sheetOf, slug: pages.slug }).from(pages).where(and(eq(pages.id, id), sql`${pages.deletedAt} IS NULL`)).get();
	if (!page || lockedSheet(page)) return;
	getDb().transaction(() => {
		getDb().update(pages).set({ deletedAt: at, slug: pageRef(id) }).where(eq(pages.id, id)).run();
		// Il nome è libero; se nessuno lo prende, l'indirizzo torna con la pagina.
		keepAlias(page.slug, id);
		getDb().delete(pageLinks).where(eq(pageLinks.fromPageId, id)).run();
		clearRollTables(id);
		getSqlite().prepare('DELETE FROM pages_fts WHERE rowid = ?').run(id);
		syncSessionEvent({ id, title: '', visibility: 'personal', authorId: null }, null);
	});
}

/** Titoli e visibilità delle pagine collegate, per disegnare i collegamenti. */
export function linkResolver(doc: DocNode, u: Viewer | null, fields: PageField[] = []): (slug: string) => LinkTarget | undefined {
	return resolverFor(
		extract(doc, fields).links.map((l) => l.target),
		u
	);
}

/** Primi ~200 caratteri, tagliati a fine parola. */
export function excerptOf(body: string | null): string | undefined {
	const t = (body ?? '').replace(/\s+/g, ' ').trim();
	if (t.length <= 200) return t || undefined;
	return t.slice(0, 200).replace(/\s+\S*$/, '') + '…';
}

/** Il primo paragrafo del documento che abbia testo visibile a tutti (i segreti restano fuori), per l'anteprima dei collegamenti. */
function firstParagraph(content: unknown): string | undefined {
	if (!isDoc(content)) return;
	for (const n of content.content ?? []) {
		const t = n.type === 'paragraph' ? extract(n).body : '';
		if (t) return excerptOf(t);
	}
}

/** Come linkResolver, partendo da un elenco di bersagli («#12» o nomi, vedi content/links.ts). */
export function resolverFor(slugs: string[], u: Viewer | null): (slug: string) => LinkTarget | undefined {
	const map = new Map<string, LinkTarget>();
	const names = resolveNames(slugs);
	const targets = new Map<number, string[]>();
	for (const s of new Set(slugs)) {
		const id = refId(s) ?? names.get(s);
		if (id !== undefined) targets.set(id, [...(targets.get(id) ?? []), s]);
	}
	if (targets.size) {
		const rows = getDb()
			.select({
				id: pages.id,
				slug: pages.slug,
				title: pages.title,
				visibility: pages.visibility,
				authorId: pages.authorId,
				imageId: pages.imageId,
				content: pages.content
			})
			.from(pages)
			.where(and(ofCampaign(pages), inArray(pages.id, [...targets.keys()]), sql`${pages.deletedAt} IS NULL`))
			.all();
		for (const r of rows) {
			const visible = canView({ ...r, playersCanEdit: false, hasSecret: false }, u);
			const target: LinkTarget = { slug: r.slug, title: r.title, visible, ...(visible ? { excerpt: firstParagraph(r.content), image: r.imageId ?? undefined } : {}) };
			for (const s of targets.get(r.id)!) map.set(s, target);
		}
	}
	return (slug) => map.get(slug);
}

export function renderPage(page: PageRow, u: Viewer | null, labels: RenderOptions['labels']) {
	const doc = isDoc(page.content) ? page.content : EMPTY_DOC;
	const fields = page.fields ?? [];
	const resolve = linkResolver(doc, u, fields);
	const opt: RenderOptions = { sees: (v) => canSeeBlock(v, u), resolve, labels, hasRule };
	return {
		html: renderDoc(doc, { ...opt, pageId: page.id }),
		// I riquadri di testo accettano un Markdown semplice: grassetto, corsivo, __sottolineato__, elenchi.
		// I riquadri immagine il cui file non c'è più (es. risorsa eliminata) non si mostrano.
		fields: fields.flatMap((f): { label: string; html: string; title?: string; image?: { url: string; width: number; height: number } }[] => {
			if (f.image === undefined) return [{ label: f.label, html: renderDoc({ type: 'doc', content: fromMarkdown(f.value) }, opt) }];
			const file = getFile(f.image);
			return file ? [{ label: f.label, html: '', title: f.title, image: { url: `/files/${file.id}`, width: file.width, height: file.height } }] : [];
		})
	};
}

/** La pagina collegata a un pin o a un elemento di un esagono: visibile, da creare, oppure nascosta (null, niente collegamento). */
export function linkedPage(ref: string | null, resolve: (ref: string) => LinkTarget | undefined, u: Viewer | null): { slug: string; title: string; missing?: boolean } | null {
	if (!ref) return null;
	const p = resolve(ref);
	if (p) return p.visible ? { slug: p.slug, title: p.title } : null;
	const id = refId(ref);
	if (id === null) return { slug: ref, title: '', missing: true };
	const gone = trashedFor(id, u);
	return gone ? { slug: slugify(gone.title), title: '', missing: true } : null;
}

/** Una pagina nel cestino, solo per il Master che la vedrebbe. */
function trashedFor(id: number, u: Viewer | null) {
	const p = isMaster(u) ? getDeletedPage(id) : undefined;
	return p && canView(p, u) ? p : undefined;
}

/** Quello che il Master trova scritto nel campo «Pagina collegata» (vedi pageRefFrom). */
export function linkedLabel(ref: string, choices: ReturnType<typeof pageChoices>, u: Viewer | null): string {
	const id = refId(ref);
	return (id !== null && (choices.find((c) => c.id === id)?.label ?? trashedFor(id, u)?.title)) || ref;
}

/** Il bersaglio scritto nel campo «Pagina collegata»: una pagina che non c'è ancora resta un collegamento da creare con quel titolo. */
export function pageRefFrom(text: string, u: Viewer | null): string | null {
	if (!text) return null;
	// Una pagina che chi scrive non vede: nel campo c'è solo il suo numero, e resta com'è.
	if (refId(text) !== null) return text;
	const id = findPageChoice(text, u)?.id ?? resolveName(slugify(text));
	return id === undefined ? slugify(text) : pageRef(id);
}

/** Il testo per l'editor: i collegamenti senza un testo loro mostrano il titolo di adesso delle pagine che chi scrive vede. */
export function freshTitles(doc: DocNode, u: Viewer | null): DocNode {
	const resolve = linkResolver(doc, u);
	return mapLinks(doc, (target) => {
		const p = resolve(target);
		return p?.visible ? { title: p.title } : {};
	});
}

/** Pagine visibili che collegano a questa, o a una regola (i collegamenti nei segreti solo per il Master). */
export function backlinks(target: string, u: Viewer | null) {
	const id = refId(target) ?? resolveName(target);
	const targets = id === undefined ? [target] : targetsOf(id);
	const secretOk = isMaster(u) ? sql`1=1` : sql`${pageLinks.secret} = 0`;
	return getDb()
		.selectDistinct({ slug: pages.slug, title: pages.title })
		.from(pageLinks)
		.innerJoin(pages, eq(pages.id, pageLinks.fromPageId))
		.where(and(inArray(pageLinks.targetSlug, targets), visibleTo(u), secretOk))
		.orderBy(pages.title)
		.all();
}

export function getPageById(id: number): PageRow | undefined {
	return getDb()
		.select()
		.from(pages)
		.where(and(ofCampaign(pages), eq(pages.id, id), sql`${pages.deletedAt} IS NULL`))
		.get();
}

export interface ListOptions {
	categoryIds?: number[];
	tagId?: number;
	kind?: PageKind;
	/** Tutti i tipi tranne i template (es. le ultime modifiche della home). */
	noTemplates?: boolean;
	/** Una pagina da lasciare fuori (es. la home dai propri elenchi). */
	exclude?: number | null;
	/** Senza le schede giocatore (che nascono da sole). */
	noSheets?: boolean;
	limit?: number;
	offset?: number;
	sort?: 'updated' | 'created' | 'title';
}

export function listPages(u: Viewer | null, o: ListOptions = {}) {
	const db = getDb();
	const conds: SQL[] = [visibleTo(u)];
	if (o.categoryIds) conds.push(inArray(pages.categoryId, o.categoryIds.length ? o.categoryIds : [-1]));
	if (o.kind) conds.push(eq(pages.kind, o.kind));
	if (o.noTemplates) conds.push(sql`${pages.kind} <> 'template'`);
	if (o.exclude) conds.push(sql`${pages.id} <> ${o.exclude}`);
	if (o.noSheets) conds.push(sql`${pages.sheetOf} IS NULL`);
	if (o.tagId)
		conds.push(
			sql`${pages.id} IN (SELECT ${pageTags.pageId} FROM ${pageTags} WHERE ${pageTags.tagId} = ${o.tagId})`
		);
	const where = and(...conds);
	const total = db.select({ n: sql<number>`count(*)` }).from(pages).where(where).get()?.n ?? 0;
	const rows = db
		.select({
			id: pages.id,
			slug: pages.slug,
			title: pages.title,
			icon: pages.icon,
			kind: pages.kind,
			visibility: pages.visibility,
			createdAt: pages.createdAt,
			updatedAt: pages.updatedAt,
			category: categories.name,
			categorySlug: categories.slug,
			editor: users.displayName
		})
		.from(pages)
		.leftJoin(categories, eq(categories.id, pages.categoryId))
		.leftJoin(users, eq(users.id, pages.updatedBy))
		.where(where)
		.orderBy(o.sort === 'title' ? sql`${pages.title} COLLATE NOCASE` : desc(o.sort === 'created' ? pages.createdAt : pages.updatedAt))
		.limit(o.limit ?? 50)
		.offset(o.offset ?? 0)
		.all();
	const tagMap = tagsForPages(rows.map((r) => r.id));
	return { total, rows: rows.map((r) => ({ ...r, tags: tagMap.get(r.id) ?? [] })) };
}

/** Suggerimenti per il collegamento [[...]] mentre si scrive. */
export function suggestPages(q: string, u: Viewer | null, limit = 8) {
	const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
	return getDb()
		.select({ slug: pages.slug, title: pages.title })
		.from(pages)
		.where(and(visibleTo(u), sql`${pages.title} LIKE ${like} ESCAPE '\\'`))
		.orderBy(sql`CASE WHEN ${pages.title} LIKE ${q.replace(/[\\%_]/g, (c) => '\\' + c) + '%'} ESCAPE '\\' THEN 0 ELSE 1 END`, sql`${pages.title} COLLATE NOCASE`)
		.limit(limit)
		.all();
}

/**
 * Le pagine da scegliere nei campi «Pagina collegata» (pin, eventi), per titolo. Se due pagine si chiamano
 * uguale, ad esempio dopo aver importato un pacchetto mondo, si aggiunge l'indirizzo: «Elminster (elminster-2)».
 */
export function pageChoices(u: Viewer | null) {
	const rows = getDb()
		.select({ id: pages.id, slug: pages.slug, title: pages.title })
		.from(pages)
		.where(visibleTo(u))
		.orderBy(sql`${pages.title} COLLATE NOCASE`, pages.id)
		.all();
	const count = new Map<string, number>();
	for (const r of rows) count.set(r.title.toLowerCase(), (count.get(r.title.toLowerCase()) ?? 0) + 1);
	return rows.map((r) => ({ id: r.id, slug: r.slug, label: count.get(r.title.toLowerCase())! > 1 ? `${r.title} (${r.slug})` : r.title }));
}

/** La pagina scritta in un campo «Pagina collegata»: un nome dell'elenco, oppure un titolo o un indirizzo. */
export function findPageChoice(text: string, u: Viewer | null) {
	if (!text) return undefined;
	const choices = pageChoices(u);
	const key = text.toLowerCase();
	const slug = slugify(text);
	// Col solo titolo, tra due pagine omonime vince la prima (quella che ha l'indirizzo senza numero).
	const hit = choices.find((c) => c.label.toLowerCase() === key) ?? choices.find((c) => c.slug === slug);
	if (hit) return hit;
	const id = resolveName(slug);
	return choices.find((c) => c.id === id);
}

export function pageMeta(page: PageRow) {
	const db = getDb();
	const name = (id: number | null) =>
		id ? (db.select({ n: users.displayName }).from(users).where(eq(users.id, id)).get()?.n ?? null) : null;
	return {
		author: name(page.authorId),
		editor: name(page.updatedBy),
		tags: tagsForPages([page.id]).get(page.id) ?? []
	};
}

// --- Cestino ---

/**
 * Pagine eliminate che chi guarda può recuperare: il Master tutte (tranne le personali altrui), il giocatore le sue.
 * Per il Master, quelle finite nel cestino con una cartella stanno nella cartella: tornano con lei.
 */
export function listTrash(u: Viewer) {
	const mine = sql`${pages.authorId} = ${authorKey(u)}`;
	const cond = isMaster(u)
		? sql`(${pages.visibility} <> 'personal' OR ${mine}) AND ${pages.deletedAt} NOT IN (SELECT ${categories.deletedAt} FROM ${categories} WHERE ${categories.campaignId} = ${campaignId()} AND ${categories.deletedAt} IS NOT NULL)`
		: sql`(${mine} AND ${pages.hasSecret} = 0)`;
	return getDb()
		.select({
			id: pages.id,
			slug: pages.slug,
			title: pages.title,
			deletedAt: pages.deletedAt,
			visibility: pages.visibility,
			createdAt: pages.createdAt,
			updatedAt: pages.updatedAt,
			author: users.displayName
		})
		.from(pages)
		.leftJoin(users, eq(users.id, pages.authorId))
		.where(and(ofCampaign(pages), sql`${pages.deletedAt} IS NOT NULL`, cond))
		.orderBy(desc(pages.deletedAt))
		.all();
}

export function getDeletedPage(id: number) {
	return getDb()
		.select()
		.from(pages)
		.where(and(ofCampaign(pages), eq(pages.id, id), sql`${pages.deletedAt} IS NOT NULL`))
		.get();
}

export function restorePage(id: number) {
	restorePages([id]);
}

function restorePages(ids: number[]) {
	getDb().transaction(() => {
		const back = ids.map(getDeletedPage).filter((p) => !!p);
		// Prima tornano tutte, poi si rifanno i collegamenti: possono portare da una all'altra.
		for (const p of back) {
			// Se intanto un'altra pagina ha preso il suo nome, riceve un numero.
			const slug = uniquePageSlug(slugify(p.title), p.id);
			getDb().update(pages).set({ deletedAt: null, slug }).where(eq(pages.id, p.id)).run();
		}
		for (const p of back) {
			const doc = bindLinks(isDoc(p.content) ? p.content : EMPTY_DOC);
			getDb().update(pages).set({ content: doc }).where(eq(pages.id, p.id)).run();
			writeIndex(p.id, p.title, doc, p.fields ?? []);
			syncSessionEvent(p, sessionOf(p.kind, p.session ?? null));
		}
		for (const p of back) claimName(getPageById(p.id)!.slug, p.id);
	});
}

/** Elimina per sempre (con versioni e collegamenti). */
export function purgePage(id: number) {
	getDb().transaction(() => {
		const map = getDb().select({ id: schema.maps.id }).from(schema.maps).where(eq(schema.maps.pageId, id)).get();
		if (map) clearFileUses('map', map.id);
		clearFileUses('page', id);
		getSqlite().prepare('DELETE FROM pages_fts WHERE rowid = ?').run(id);
		const page = getDeletedPage(id);
		if (page) forgetPins(id, page.title);
		getDb().delete(pages).where(and(eq(pages.id, id), sql`${pages.deletedAt} IS NOT NULL`)).run();
	});
}

/**
 * Sposta nel cestino una cartella con tutto quello che contiene e che chi la sposta può eliminare:
 * il resto (le pagine personali altrui) esce dalla cartella. Tutti con la stessa ora, per farli tornare insieme.
 */
export function trashFolder(id: number, u: Viewer) {
	const pc = currentCampaign().pcFolderId;
	const folder = locate(pageTree(u).items, `folder-${id}`)?.node;
	if (folder?.type !== 'folder' || folder.id === pc) return;
	const at = Date.now();
	const walk = (n: TreeNode) => {
		// La cartella PG non va nel cestino: esce da quella che la conteneva e risale alla radice, con le schede.
		if (n.type === 'folder' && n.id === pc) {
			getDb().update(categories).set({ parentId: null, parentPageId: null }).where(eq(categories.id, n.id)).run();
			return;
		}
		if (n.type === 'folder') getDb().update(categories).set({ deletedAt: at }).where(eq(categories.id, n.id)).run();
		else if (n.type === 'page' && n.canTrash) deletePage(n.id, at);
		childrenOf(n).forEach(walk);
	};
	getDb().transaction(() => walk(folder));
}

/**
 * Visibilità cambiata dalla barra a sinistra, dal Master. Con `branch` vale anche per ciò che la pagina contiene
 * nell'albero (nelle sue cartelle, nelle pagine dentro di lei), tranne i template e la home.
 * «Personale» vale solo per le pagine di chi la sceglie: su quelle degli altri le nasconderebbe a tutti tranne che all'autore.
 * Le pagine personali altrui il Master non le vede, e restano come sono. Le schede giocatore restano Pubbliche o Giocatori.
 * Restituisce quante pagine sono cambiate, o null se la pagina non si può cambiare.
 */
export function setVisibility(id: number, visibility: Visibility, u: Viewer, branch: boolean): number | null {
	if (!isMaster(u) || isHomePage(id)) return null;
	const node = locate(pageTree(u).items, `page-${id}`)?.node;
	const page = getPageById(id);
	const sheetOk = (p: PageRow) => !isSheet(p) || SHEET_VISIBILITIES.includes(visibility);
	if (node?.type !== 'page' || !page || (visibility === 'personal' && page.authorId !== u.id) || !sheetOk(page)) return null;
	const db = getDb();
	let changed = 0;
	const set = (p: PageRow | undefined) => {
		if (!p || p.visibility === visibility || (visibility === 'personal' && p.authorId !== u.id) || !sheetOk(p)) return;
		db.update(pages)
			.set({ visibility, updatedBy: u.id, updatedAt: Math.max(Date.now(), p.updatedAt + 1) })
			.where(eq(pages.id, p.id))
			.run();
		syncSessionEvent({ id: p.id, title: p.title, visibility, authorId: p.authorId }, sessionOf(p.kind, p.session));
		writeRevision(p.id);
		changed++;
	};
	const walk = (n: TreeNode) => {
		for (const c of childrenOf(n)) {
			if (c.type === 'page' && c.kind !== 'template' && !c.home) set(getPageById(c.id));
			walk(c);
		}
	};
	db.transaction(() => {
		set(page);
		if (branch) walk(node);
	});
	return changed;
}

const pagesTrashedAt = (at: number) => getDb().select({ id: pages.id }).from(pages).where(and(ofCampaign(pages), eq(pages.deletedAt, at))).all();

/** Le cartelle nel cestino, senza quelle che stanno dentro un'altra finita lì con lei. */
export function listTrashedFolders() {
	const all = getDb().select().from(categories).where(and(ofCampaign(categories), sql`${categories.deletedAt} IS NOT NULL`)).orderBy(desc(categories.deletedAt)).all();
	const top = all.filter((c) => !all.some((p) => p.id === c.parentId && p.deletedAt === c.deletedAt));
	return top.map((c) => ({
		id: c.id,
		name: c.name,
		deletedAt: c.deletedAt,
		pages: pagesTrashedAt(c.deletedAt!).length
	}));
}

const trashedFolder = (id: number) => getDb().select().from(categories).where(and(ofCampaign(categories), eq(categories.id, id), sql`${categories.deletedAt} IS NOT NULL`)).get();

export function restoreFolder(id: number) {
	const c = trashedFolder(id);
	if (!c) return;
	getDb().transaction(() => {
		restorePages(pagesTrashedAt(c.deletedAt!).map((p) => p.id));
		getDb().update(categories).set({ deletedAt: null }).where(and(ofCampaign(categories), eq(categories.deletedAt, c.deletedAt!))).run();
	});
}

/** Elimina per sempre la cartella e ciò che è finito nel cestino con lei. */
export function purgeFolder(id: number) {
	const c = trashedFolder(id);
	if (!c) return;
	getDb().transaction(() => {
		for (const p of pagesTrashedAt(c.deletedAt!)) purgePage(p.id);
		getDb().delete(categories).where(and(ofCampaign(categories), eq(categories.deletedAt, c.deletedAt!))).run();
	});
}

// --- Versioni ---

export type RevisionRow = typeof pageRevisions.$inferSelect;

/** Versioni che chi guarda può vedere (non quelle di quando la pagina era nascosta per lui). */
export function listRevisions(page: PageRow, u: Viewer | null) {
	return getDb()
		.select({
			id: pageRevisions.id,
			title: pageRevisions.title,
			visibility: pageRevisions.visibility,
			createdAt: pageRevisions.createdAt,
			editor: users.displayName
		})
		.from(pageRevisions)
		.leftJoin(users, eq(users.id, pageRevisions.editedBy))
		.where(eq(pageRevisions.pageId, page.id))
		.orderBy(desc(pageRevisions.id))
		.all()
		.filter((r) => canView({ visibility: r.visibility, authorId: page.authorId, playersCanEdit: false, hasSecret: false }, u));
}

export function getRevision(page: PageRow, id: number, u: Viewer | null): RevisionRow | undefined {
	const r = getDb()
		.select()
		.from(pageRevisions)
		.where(and(eq(pageRevisions.id, id), eq(pageRevisions.pageId, page.id)))
		.get();
	return r && canView({ visibility: r.visibility, authorId: page.authorId, playersCanEdit: false, hasSecret: false }, u) ? r : undefined;
}

/** Testo di una versione per il confronto: chi non è Master non vede i segreti (dopo `secretLabel`). */
export function revisionText(r: Pick<RevisionRow, 'title' | 'content' | 'fields'>, u: Viewer | null, secretLabel = '—'): string {
	const ex = extract(isDoc(r.content) ? r.content : EMPTY_DOC, r.fields ?? []);
	const parts = [r.title, '', ex.body];
	if (isMaster(u) && ex.secretBody) parts.push('', secretLabel, ex.secretBody);
	return parts.join('\n');
}
