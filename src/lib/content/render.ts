import { CALLOUT_KINDS, type DocNode } from './types.ts';
import { inlineNodes } from './markdown.ts';
import { blockId, blockVisibility } from './blocks.ts';
import { isRollTable, tableName } from './rollTables.ts';
import type { Visibility } from '../roles.ts';
import { parseRuleKind, ruleKey, ruleLinks, type RuleKind } from '../rules/index.ts';
import { slugify } from '../slug.ts';
import { refId } from './links.ts';
import { iconPath } from '../icons.ts';

export interface LinkTarget {
	/** L'indirizzo di adesso. */
	slug: string;
	title: string;
	/** false = la pagina esiste ma chi legge non può vederla. */
	visible: boolean;
	/** Inizio del testo e immagine della pagina, per l'anteprima (LinkPreview). */
	excerpt?: string;
	image?: string;
}

export interface RenderOptions {
	/** Chi legge vede i blocchi con questa visibilità? (quelli nascosti non entrano nell'HTML) */
	sees: (v: Visibility) => boolean;
	/** La pagina di un bersaglio (vedi links.ts). */
	resolve: (target: string) => LinkTarget | undefined;
	/** Testi dell'interfaccia (già tradotti). `preview` e `rollOn` contengono {name}. */
	labels: { secret: string; note: string; tip: string; warning: string; missing: string; preview?: string; external?: string; roll?: string; rollOn?: string };
	/** C'è un'anteprima del testo della regola (SRD)? */
	hasRule?: (kind: RuleKind, key: string) => boolean;
	/** La pagina che si disegna: le sue tabelle di tiro hanno il pulsante «Tira» (non nelle versioni vecchie). */
	pageId?: number;
}

export const esc = (s: string) =>
	s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Immagini: solo file caricati nella wiki o indirizzi https. */
export function safeImageSrc(src: unknown): string | null {
	if (typeof src !== 'string') return null;
	if (/^\/files\/[\w-]+$/.test(src)) return src;
	if (/^https:\/\/[^\s"'<>]+$/i.test(src)) return src;
	return null;
}

/**
 * Larghezza di un'immagine nel testo, in percentuale della colonna: un intero da 10 a 100. Null = la sua, fin dove ci sta.
 * Il file resta com'è: cambia solo come si vede.
 */
export function imageSize(v: unknown): number | null {
	const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
	return typeof n === 'number' && Number.isInteger(n) && n >= 10 && n <= 100 ? n : null;
}
/** Le larghezze proposte nell'editor (si può anche trascinare l'angolo dell'immagine). */
export const IMAGE_SIZES = [25, 50, 75, 100] as const;
/** Gli attributi HTML della larghezza: il CSS la misura sulla colonna del testo (app.css, aria.css). */
export const imageSizeAttrs = (size: number) => ({ 'data-size': String(size), style: `--img-scale:${size / 100}` });

/** Solo indirizzi sicuri: http(s), mailto e percorsi interni (una barra sola: `//` e `/\\` portano a un altro sito). */
export function safeHref(href: unknown): string | null {
	if (typeof href !== 'string') return null;
	const h = href.trim();
	if (/^(https?:|mailto:)/i.test(h)) return h;
	if (/^\/(?![/\\])/.test(h) && !h.includes('\\') || h.startsWith('#')) return h;
	return null;
}

function marks(text: string, list: DocNode['marks']): string {
	let html = esc(text);
	for (const m of list ?? []) {
		switch (m.type) {
			case 'bold':
				html = `<strong>${html}</strong>`;
				break;
			case 'italic':
				html = `<em>${html}</em>`;
				break;
			case 'underline':
				html = `<u>${html}</u>`;
				break;
			case 'strike':
				html = `<s>${html}</s>`;
				break;
			case 'code':
				html = `<code>${html}</code>`;
				break;
			case 'link': {
				const href = safeHref(m.attrs?.href);
				if (href) {
					const ext = /^https?:/i.test(href);
					html = `<a href="${esc(href)}"${ext ? ' rel="noopener noreferrer nofollow" target="_blank"' : ''}>${html}</a>`;
				}
				break;
			}
		}
	}
	return html;
}

function cellAttrs(n: DocNode): string {
	const a: string[] = [];
	const cs = Number(n.attrs?.colspan ?? 1);
	const rs = Number(n.attrs?.rowspan ?? 1);
	if (Number.isInteger(cs) && cs > 1 && cs < 100) a.push(` colspan="${cs}"`);
	if (Number.isInteger(rs) && rs > 1 && rs < 100) a.push(` rowspan="${rs}"`);
	return a.join('');
}

/** Trasforma il documento in HTML. Tutto ciò che non è riconosciuto viene ignorato. */
export function renderDoc(doc: DocNode, opt: RenderOptions): string {
	const kids = (n: DocNode) => (n.content ?? []).map(node).join('');
	const secretBox = (html: string) =>
		`<aside class="secret" aria-label="${esc(opt.labels.secret)}"><p class="secret-title">${esc(opt.labels.secret)}</p>${html}</aside>`;

	/** I blocchi di primo livello: quelli segreti uno dopo l'altro stanno in un solo riquadro. */
	function blocks(list: DocNode[]): string {
		let html = '';
		let secret = '';
		for (const b of list) {
			const v = blockVisibility(b);
			if (v && !opt.sees(v)) continue;
			if (v === 'master') secret += b.type === 'secret' ? kids(b) : node(b);
			else {
				if (secret) html += secretBox(secret);
				secret = '';
				html += node(b);
			}
		}
		return html + (secret ? secretBox(secret) : '');
	}

	function node(n: DocNode): string {
		// Anche più in basso nel documento, un nodo nascosto non si disegna.
		const v = blockVisibility(n);
		if (v && !opt.sees(v)) return '';
		switch (n.type) {
			case 'doc':
				return blocks(n.content ?? []);
			case 'text':
			case 'ruleRef':
			case 'wikiLink':
				return inlineHtml(n, opt);
			case 'paragraph':
				return `<p>${kids(n)}</p>`;
			case 'heading': {
				const l = Math.min(4, Math.max(2, Number(n.attrs?.level) || 2));
				return `<h${l}>${kids(n)}</h${l}>`;
			}
			case 'bulletList':
				return `<ul>${kids(n)}</ul>`;
			case 'orderedList': {
				const start = Number(n.attrs?.start ?? 1);
				return `<ol${Number.isInteger(start) && start !== 1 ? ` start="${start}"` : ''}>${kids(n)}</ol>`;
			}
			case 'listItem':
				return `<li>${kids(n)}</li>`;
			case 'blockquote':
				return `<blockquote>${kids(n)}</blockquote>`;
			case 'codeBlock':
				return `<pre><code>${(n.content ?? []).map((c) => esc(c.text ?? '')).join('')}</code></pre>`;
			case 'horizontalRule':
				return '<hr>';
			case 'hardBreak':
				return '<br>';
			case 'image': {
				const src = safeImageSrc(n.attrs?.src);
				if (!src) return '';
				const alt = esc(String(n.attrs?.alt ?? ''));
				const title = n.attrs?.title ? ` title="${esc(String(n.attrs.title))}"` : '';
				const size = imageSize(n.attrs?.size);
				const sized = size ? Object.entries(imageSizeAttrs(size)).map(([k, v]) => ` ${k}="${esc(v)}"`).join('') : '';
				return `<img src="${esc(src)}" alt="${alt}"${title}${sized} loading="lazy">`;
			}
			case 'table': {
				const html = `<div class="table-wrap" tabindex="0"><table><tbody>${kids(n)}</tbody></table></div>`;
				return isRollTable(n) ? rollTableHtml(n, html) : html;
			}
			case 'tableRow':
				return `<tr>${kids(n)}</tr>`;
			case 'tableHeader':
				return `<th scope="col"${cellAttrs(n)}>${kids(n)}</th>`;
			case 'tableCell':
				return `<td${cellAttrs(n)}>${kids(n)}</td>`;
			case 'callout': {
				const k = CALLOUT_KINDS.includes(n.attrs?.kind as never) ? (n.attrs!.kind as string) : 'note';
				const label = opt.labels[k as 'note' | 'tip' | 'warning'];
				return `<aside class="callout callout-${k}" aria-label="${esc(label)}"><p class="callout-title">${esc(label)}</p>${kids(n)}</aside>`;
			}
			case 'secret':
				return secretBox(kids(n));
			default:
				return '';
		}
	}

	/** Tabella di tiro: sotto, il pulsante per tirare e il posto del risultato (lo riempie RollTables.svelte). */
	function rollTableHtml(n: DocNode, table: string): string {
		const id = blockId(n);
		const { roll, rollOn } = opt.labels;
		if (!id || opt.pageId === undefined || !roll) return table;
		const name = tableName(n);
		const label = name && rollOn ? ` aria-label="${esc(rollOn.replace('{name}', name))}"` : '';
		return (
			`<div class="roll-table">${table}<p class="roll-tools">` +
			`<button type="button" class="btn btn-small roll-button" data-roll-page="${opt.pageId}" data-roll-block="${id}"${label}>` +
			`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${iconPath('dice')}"/></svg>${esc(roll)}</button>` +
			`<output class="roll-out" aria-live="polite"></output></p></div>`
		);
	}
	return node(doc);
}

type LinkOpts = Pick<RenderOptions, 'resolve' | 'labels' | 'hasRule'>;

/** I nodi in linea: testo coi suoi segni, collegamento, riferimento a una regola. */
function inlineHtml(n: DocNode, opt: LinkOpts): string {
	switch (n.type) {
		case 'text':
			return marks(n.text ?? '', n.marks);
		case 'ruleRef': {
			const kind = parseRuleKind(String(n.attrs?.kind ?? ''));
			const name = String(n.attrs?.name ?? '');
			if (!kind || !name) return '';
			return ruleRefHtml(kind, name, n.attrs?.label ? String(n.attrs.label) : null, opt);
		}
		case 'wikiLink':
			return wikiLinkHtml(
				String(n.attrs?.target ?? ''),
				String(n.attrs?.title ?? n.attrs?.target ?? ''),
				n.attrs?.label ? String(n.attrs.label) : null,
				opt
			);
		default:
			return '';
	}
}

/** Riferimento a una regola: link al sito di un plugin acceso, se no alla scheda della regola; se c'è il testo, il pulsante dell'anteprima. */
function ruleRefHtml(kind: RuleKind, name: string, label: string | null, opt: LinkOpts): string {
	const key = ruleKey(name);
	const known = opt.hasRule?.(kind, key);
	const url = ruleLinks(name)[0]?.url;
	const ext = opt.labels.external ? `<span class="visually-hidden"> ${esc(opt.labels.external)}</span>` : '';
	const link = url
		? `<a class="ruleref-link" href="${esc(url)}" rel="noopener noreferrer nofollow" target="_blank">${esc(label ?? name)}${ext}</a>`
		: known
			? `<a class="ruleref-link" href="/rules/${kind}/${esc(key)}">${esc(label ?? name)}</a>`
			: esc(label ?? name);
	const info =
		known && opt.labels.preview
			? `<button type="button" class="rule-info" data-rule="${kind}/${esc(key)}" aria-label="${esc(opt.labels.preview.replace('{name}', label ?? name))}" aria-expanded="false" aria-haspopup="dialog"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${iconPath('info')}"/></svg></button>`
			: '';
	return `<span class="ruleref">${link}${info}</span>`;
}

function wikiLinkHtml(target: string, fallback: string, label: string | null, opt: LinkOpts): string {
	const page = target ? opt.resolve(target) : undefined;
	if (page?.visible) {
		const tip =
			page.excerpt || page.image
				? ` data-title="${esc(page.title)}"` +
					(page.excerpt ? ` data-excerpt="${esc(page.excerpt)}"` : '') +
					(page.image ? ` data-image="${esc(page.image)}"` : '')
				: '';
		return `<a class="wikilink" href="/wiki/${encodeURIComponent(page.slug)}"${tip}>${esc(label ?? page.title)}</a>`;
	}
	if (page) return `<span class="wikilink-hidden">${esc(label ?? fallback)}</span>`;
	const q = new URLSearchParams({ title: fallback, slug: refId(target) === null ? target : slugify(fallback) });
	return `<a class="wikilink missing" href="/wiki/new?${esc(q.toString())}" title="${esc(opt.labels.missing)}">${esc(label ?? fallback)}<span class="visually-hidden"> (${esc(opt.labels.missing)})</span></a>`;
}

/**
 * Testo semplice con [[collegamenti]] e il Markdown di base: **grassetto**, *corsivo*, __sottolineato__, [testo](https://…)
 * (campi della scheda, schede della bacheca, descrizioni di eventi e pin).
 */
export function renderInline(text: string, opt: LinkOpts): string {
	return inlineNodes(text)
		.map((n) => inlineHtml(n, opt))
		.join('');
}
