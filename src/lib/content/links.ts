import type { DocNode } from './types.ts';

/**
 * Il bersaglio di un collegamento (`target` nel testo, `page_links`, pin ed elementi degli esagoni) è una di due cose:
 * - «#12», la pagina con quell'id: resta giusto anche se la pagina cambia titolo e indirizzo;
 * - un nome («locanda-del-grifone»), per una pagina che non c'è ancora: si lega alla pagina quando nasce.
 * Un nome non comincia mai con «#» (vedi slugify), quindi i due casi non si confondono.
 */
export const pageRef = (id: number) => `#${id}`;

/** L'id di un bersaglio «#12», o null se è un nome. */
export function refId(target: string): number | null {
	const m = /^#(\d{1,15})$/.exec(target);
	return m ? Number(m[1]) : null;
}

/** Il documento coi collegamenti cambiati da `f`, che riceve bersaglio e titolo; lo stesso oggetto se non cambia niente. */
export function mapLinks(n: DocNode, f: (target: string, title: string) => { target?: string; title?: string }): DocNode {
	if (n.type === 'wikiLink') {
		const target = String(n.attrs?.target ?? '');
		const title = String(n.attrs?.title ?? '');
		const next = f(target, title);
		if ((next.target ?? target) === target && (next.title ?? title) === title) return n;
		return { ...n, attrs: { ...n.attrs, ...next } };
	}
	if (!n.content) return n;
	const content = n.content.map((c) => mapLinks(c, f));
	return content.some((c, i) => c !== n.content![i]) ? { ...n, content } : n;
}
