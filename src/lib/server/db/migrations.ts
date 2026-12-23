import type Database from 'better-sqlite3';
import { boardPagesMigration, pageKindsMigration } from './pageKinds.ts';
import { campaignsMigration } from './campaigns.ts';
import { blocksMigration } from './blocks.ts';
import { pageNamesMigration } from './pageNames.ts';

// Migrazioni in ordine: SQL, oppure una funzione per quelle che devono anche tradurre o convertire dati.
// `rebuild` è per quelle che rifanno una tabella a cui altre sono legate (girano a chiavi esterne spente).
// Non modificare quelle già pubblicate: aggiungine una nuova in fondo.
export const MIGRATIONS: (string | ((db: Database.Database) => void) | { rebuild: (db: Database.Database) => void })[] = [
	`
	CREATE TABLE users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE COLLATE NOCASE,
		display_name TEXT NOT NULL,
		password_hash TEXT NOT NULL,
		role TEXT NOT NULL CHECK (role IN ('admin','master','player')),
		disabled INTEGER NOT NULL DEFAULT 0,
		prefs TEXT NOT NULL DEFAULT '{}',
		created_at INTEGER NOT NULL
	);
	CREATE TABLE sessions (
		id TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		expires_at INTEGER NOT NULL
	);
	CREATE INDEX sessions_user ON sessions(user_id);
	CREATE TABLE invites (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		token_hash TEXT NOT NULL UNIQUE,
		role TEXT NOT NULL CHECK (role IN ('admin','master','player')),
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		used_at INTEGER,
		used_by INTEGER REFERENCES users(id) ON DELETE SET NULL
	);
	CREATE TABLE settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);
	CREATE TABLE categories (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		slug TEXT NOT NULL UNIQUE,
		parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
		description TEXT NOT NULL DEFAULT ''
	);
	CREATE TABLE tags (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		slug TEXT NOT NULL UNIQUE,
		color TEXT NOT NULL DEFAULT 'gray'
	);
	CREATE TABLE pages (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		slug TEXT NOT NULL UNIQUE,
		title TEXT NOT NULL,
		content TEXT NOT NULL,
		visibility TEXT NOT NULL CHECK (visibility IN ('public','players','master','personal')),
		players_can_edit INTEGER NOT NULL DEFAULT 0,
		has_secret INTEGER NOT NULL DEFAULT 0,
		category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
		author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
		updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL,
		deleted_at INTEGER
	);
	CREATE INDEX pages_category ON pages(category_id);
	CREATE INDEX pages_updated ON pages(updated_at);
	CREATE TABLE page_tags (
		page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
		tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
		PRIMARY KEY (page_id, tag_id)
	);
	CREATE TABLE page_links (
		from_page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
		target_slug TEXT NOT NULL,
		secret INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX page_links_target ON page_links(target_slug);
	CREATE INDEX page_links_from ON page_links(from_page_id);
	CREATE VIRTUAL TABLE pages_fts USING fts5(
		title, body, secret_body,
		tokenize = 'unicode61 remove_diacritics 2'
	);
	`,
	// Fase 2: campi delle pagine, resoconti di sessione, file, template, mappe, cronologie.
	`
	ALTER TABLE pages ADD COLUMN fields TEXT NOT NULL DEFAULT '[]';
	ALTER TABLE pages ADD COLUMN template TEXT;
	ALTER TABLE pages ADD COLUMN session TEXT;
	CREATE TABLE files (
		id TEXT PRIMARY KEY,
		sha256 TEXT NOT NULL,
		name TEXT NOT NULL,
		mime TEXT NOT NULL,
		size INTEGER NOT NULL,
		width INTEGER NOT NULL,
		height INTEGER NOT NULL,
		uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX files_sha ON files(sha256);
	CREATE TABLE templates (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		fields TEXT NOT NULL DEFAULT '[]',
		content TEXT NOT NULL,
		session INTEGER NOT NULL DEFAULT 0,
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE maps (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		slug TEXT NOT NULL UNIQUE,
		title TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		file_id TEXT NOT NULL REFERENCES files(id),
		width INTEGER NOT NULL,
		height INTEGER NOT NULL,
		visibility TEXT NOT NULL CHECK (visibility IN ('public','players','master')),
		parent_id INTEGER REFERENCES maps(id) ON DELETE SET NULL,
		scale REAL,
		unit TEXT NOT NULL DEFAULT '',
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE map_layers (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
		name TEXT NOT NULL,
		visibility TEXT NOT NULL CHECK (visibility IN ('players','master')),
		sort INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE map_pins (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		map_id INTEGER NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
		layer_id INTEGER REFERENCES map_layers(id) ON DELETE SET NULL,
		x REAL NOT NULL,
		y REAL NOT NULL,
		label TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		icon TEXT NOT NULL DEFAULT 'pin',
		color TEXT NOT NULL DEFAULT 'red',
		page_slug TEXT,
		target_map_id INTEGER REFERENCES maps(id) ON DELETE SET NULL,
		visibility TEXT NOT NULL CHECK (visibility IN ('players','master'))
	);
	CREATE INDEX map_pins_map ON map_pins(map_id);
	CREATE INDEX map_pins_page ON map_pins(page_slug);
	CREATE TABLE timeline_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		timeline TEXT NOT NULL CHECK (timeline IN ('world','campaign')),
		title TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		year INTEGER,
		month INTEGER,
		day INTEGER,
		approx TEXT NOT NULL DEFAULT '',
		sort_key INTEGER,
		real_date TEXT,
		page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
		source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','session')),
		visibility TEXT NOT NULL CHECK (visibility IN ('public','players','master')),
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX timeline_events_sort ON timeline_events(timeline, sort_key);
	CREATE UNIQUE INDEX timeline_events_session ON timeline_events(page_id) WHERE source = 'session';
	`,
	// Fase 3: versioni delle pagine, bacheche.
	`
	CREATE TABLE page_revisions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
		title TEXT NOT NULL,
		content TEXT NOT NULL,
		fields TEXT NOT NULL DEFAULT '[]',
		visibility TEXT NOT NULL,
		has_secret INTEGER NOT NULL DEFAULT 0,
		edited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX page_revisions_page ON page_revisions(page_id, id);
	INSERT INTO page_revisions (page_id, title, content, fields, visibility, has_secret, edited_by, created_at)
		SELECT id, title, content, fields, visibility, has_secret, updated_by, updated_at FROM pages;
	CREATE TABLE boards (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		title TEXT NOT NULL,
		owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
		visibility TEXT NOT NULL CHECK (visibility IN ('players','master')),
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE board_columns (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
		title TEXT NOT NULL,
		sort INTEGER NOT NULL DEFAULT 0
	);
	CREATE TABLE board_cards (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		column_id INTEGER NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
		title TEXT NOT NULL,
		body TEXT NOT NULL DEFAULT '',
		color TEXT NOT NULL DEFAULT 'yellow',
		sort INTEGER NOT NULL DEFAULT 0,
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE INDEX board_cards_column ON board_cards(column_id, sort);
	`,
	// Immagine della pagina (riquadro in alto a destra).
	`
	ALTER TABLE pages ADD COLUMN image_id TEXT REFERENCES files(id) ON DELETE SET NULL;
	`,
	// Icona della pagina (nell'albero a sinistra).
	`
	ALTER TABLE pages ADD COLUMN icon TEXT;
	`,
	// Icone della pagina: dalle emoji ai disegni a tratto (si salva il nome).
	`
	UPDATE pages SET icon = CASE icon
		WHEN '📜' THEN 'scroll'
		WHEN '📖' THEN 'book'
		WHEN '👤' THEN 'person'
		WHEN '👑' THEN 'crown'
		WHEN '🧙' THEN 'hat'
		WHEN '🧝' THEN 'leaf'
		WHEN '⚔️' THEN 'swords'
		WHEN '🛡️' THEN 'shield'
		WHEN '🏹' THEN 'bow'
		WHEN '🐉' THEN 'claws'
		WHEN '👹' THEN 'horns'
		WHEN '💀' THEN 'skull'
		WHEN '🏰' THEN 'castle'
		WHEN '🏘️' THEN 'house'
		WHEN '🍺' THEN 'mug'
		WHEN '⛪' THEN 'temple'
		WHEN '🌲' THEN 'tree'
		WHEN '⛰️' THEN 'mountain'
		WHEN '🌊' THEN 'wave'
		WHEN '🗺️' THEN 'map'
		WHEN '🕯️' THEN 'candle'
		WHEN '💰' THEN 'coins'
		WHEN '💎' THEN 'gem'
		WHEN '🗝️' THEN 'key'
		WHEN '⭐' THEN 'star'
		WHEN '⚠️' THEN 'warning'
		WHEN '🌀' THEN 'spiral'
		WHEN '🔥' THEN 'flame'
		WHEN '🌙' THEN 'moon'
		WHEN '⚙️' THEN 'cog'
	END
	WHERE icon IS NOT NULL;
	`,
	// Risorse: immagini, audio e altri file della campagna, nella seconda linguetta dell'albero.
	`
	CREATE TABLE resources (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		title TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		file_id TEXT NOT NULL REFERENCES files(id),
		visibility TEXT NOT NULL CHECK (visibility IN ('public','players','master')),
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	`,
	// L'immagine della pagina diventa il primo riquadro della colonna a lato.
	`
	UPDATE pages SET fields = CASE
		WHEN json_array_length(fields) = 0 THEN json_array(json_object('label', '', 'value', '', 'image', image_id))
		ELSE '[' || json_object('label', '', 'value', '', 'image', image_id) || ',' || substr(json(fields), 2)
	END
	WHERE image_id IS NOT NULL AND json_valid(fields) AND json_type(fields) = 'array';
	`,
	// Icona dell'utente (nel profilo in alto a destra): il nome di un'icona delle pagine.
	`
	ALTER TABLE users ADD COLUMN icon TEXT;
	`,
	// Template, mappe e cronologie diventano tipi di pagina.
	pageKindsMigration,
	// Copertina della pagina (in alto, come in Notion): un'immagine o un colore, e quale parte dell'immagine si vede.
	`
	ALTER TABLE pages ADD COLUMN cover_image_id TEXT REFERENCES files(id) ON DELETE SET NULL;
	ALTER TABLE pages ADD COLUMN cover_color TEXT;
	ALTER TABLE pages ADD COLUMN cover_y INTEGER NOT NULL DEFAULT 50;
	`,
	// Le bacheche diventano pagine «bacheca».
	boardPagesMigration,
	// Albero ordinato a mano: cartelle e pagine si annidano anche dentro una pagina, più i divisori.
	`
	ALTER TABLE pages ADD COLUMN parent_page_id INTEGER REFERENCES pages(id) ON DELETE SET NULL;
	ALTER TABLE pages ADD COLUMN sort INTEGER;
	ALTER TABLE categories ADD COLUMN parent_page_id INTEGER REFERENCES pages(id) ON DELETE SET NULL;
	ALTER TABLE categories ADD COLUMN sort INTEGER;
	CREATE TABLE tree_dividers (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		category_id INTEGER REFERENCES categories(id) ON DELETE CASCADE,
		parent_page_id INTEGER REFERENCES pages(id) ON DELETE CASCADE,
		sort INTEGER
	);
	`,
	// Le cartelle vanno nel cestino come le pagine.
	`
	ALTER TABLE categories ADD COLUMN deleted_at INTEGER;
	`,
	// Più campagne nella stessa installazione, ognuna col suo Master.
	{ rebuild: campaignsMigration },
	// Il token con cui Claude legge una campagna: uno per persona e campagna.
	`
	CREATE TABLE api_tokens (
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
		token_hash TEXT NOT NULL UNIQUE,
		PRIMARY KEY (user_id, campaign_id)
	);
	`,
	// Il token scrive solo se chi lo crea lo chiede: quelli che c'erano restano in lettura.
	`
	ALTER TABLE api_tokens ADD COLUMN can_write INTEGER NOT NULL DEFAULT 0;
	`,
	// Schede giocatore: una pagina per giocatore nella cartella PG della campagna, fatta col template scelto dal Master.
	// Cartella, template e schede li prepara la wiki alla prima richiesta (vedi sheets.ts): servono le traduzioni e l'indice di ricerca.
	`
	ALTER TABLE campaigns ADD COLUMN pc_folder_id INTEGER;
	ALTER TABLE campaigns ADD COLUMN sheet_template_id INTEGER;
	ALTER TABLE pages ADD COLUMN sheet_of INTEGER REFERENCES users(id) ON DELETE SET NULL;
	CREATE UNIQUE INDEX pages_sheet ON pages(campaign_id, sheet_of) WHERE sheet_of IS NOT NULL;
	`,
	// Appuntamenti: il calendario delle sessioni di gioco, con le risposte dei giocatori e la regola del minimo.
	`
	ALTER TABLE campaigns ADD COLUMN remote_link TEXT;
	ALTER TABLE campaigns ADD COLUMN min_players INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE campaigns ADD COLUMN quorum_hours INTEGER NOT NULL DEFAULT 24;
	CREATE TABLE appointments (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
		title TEXT NOT NULL,
		date TEXT NOT NULL,
		starts TEXT NOT NULL,
		ends TEXT NOT NULL,
		in_person INTEGER NOT NULL,
		remote INTEGER NOT NULL,
		place TEXT NOT NULL DEFAULT '',
		link TEXT,
		repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none','week','2weeks','month')),
		until TEXT,
		skips TEXT NOT NULL DEFAULT '[]',
		created_at INTEGER NOT NULL
	);
	CREATE INDEX appointments_campaign ON appointments(campaign_id);
	CREATE TABLE appointment_answers (
		appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
		date TEXT NOT NULL,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		answer TEXT NOT NULL CHECK (answer IN ('in_person','remote','no')),
		PRIMARY KEY (appointment_id, date, user_id)
	);
	`,
	// Connettore di Claude (OAuth): oltre al token del profilo, uno per ogni app che si collega, col nome del sito a cui è andato.
	`
	CREATE TABLE api_tokens_new (
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
		client TEXT NOT NULL DEFAULT '',
		token_hash TEXT NOT NULL UNIQUE,
		can_write INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (user_id, campaign_id, client)
	);
	INSERT INTO api_tokens_new (user_id, campaign_id, token_hash, can_write) SELECT user_id, campaign_id, token_hash, can_write FROM api_tokens;
	DROP TABLE api_tokens;
	ALTER TABLE api_tokens_new RENAME TO api_tokens;
	`,
	// Stars & Wishes: dopo ogni sessione, due domande a chi è venuto.
	`
	ALTER TABLE campaigns ADD COLUMN star_wishes INTEGER NOT NULL DEFAULT 0;
	CREATE TABLE star_wishes (
		appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
		date TEXT NOT NULL,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		star TEXT NOT NULL,
		wish TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		PRIMARY KEY (appointment_id, date, user_id)
	);
	`,
	// Avatar: un'immagine caricata dall'utente al posto dell'icona.
	`
	ALTER TABLE users ADD COLUMN avatar TEXT REFERENCES files(id) ON DELETE SET NULL;
	`,
	// Appuntamenti: anche il Master dice come gioca, in presenza o da remoto.
	`
	ALTER TABLE appointments ADD COLUMN master_mode TEXT NOT NULL DEFAULT 'in_person' CHECK (master_mode IN ('in_person','remote'));
	UPDATE appointments SET master_mode = 'remote' WHERE in_person = 0;
	`,
	// Dove è usato ogni file: un file si scarica solo da chi può vedere ciò che lo usa (files.ts). Riempita da ciò che c'è già.
	fileUsesMigration,
	// Sessioni con data di inizio (scadenza assoluta) e token di Claude con scadenza e ultimo uso.
	`
	ALTER TABLE sessions ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE api_tokens ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
	ALTER TABLE api_tokens ADD COLUMN last_used_at INTEGER;
	UPDATE sessions SET created_at = expires_at - 30 * 24 * 60 * 60 * 1000;
	CREATE TABLE password_resets (
		token_hash TEXT PRIMARY KEY,
		user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
		created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
		expires_at INTEGER NOT NULL
	);
	CREATE TABLE audit_log (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		at INTEGER NOT NULL,
		user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
		ip TEXT NOT NULL DEFAULT '',
		action TEXT NOT NULL,
		detail TEXT NOT NULL DEFAULT ''
	);
	CREATE INDEX audit_log_at ON audit_log(at);
	`,
	// Il segreto del Master è la visibilità di un blocco, e ogni blocco ha il suo id (vedi db/blocks.ts).
	blocksMigration,
	// Appuntamenti come opzione della campagna: spenti per le nuove, accesi per quelle che c'erano già.
	// Su un database nuovo la prima campagna nasce dalle migrazioni prima che ci siano utenti: quella resta spenta.
	`
	ALTER TABLE campaigns ADD COLUMN schedule INTEGER NOT NULL DEFAULT 0;
	UPDATE campaigns SET schedule = 1 WHERE EXISTS (SELECT 1 FROM users);
	`,
	// Tabelle di tiro: l'indice per trovarle col «/». Prima non c'erano, quindi non c'è niente da riempire.
	`
	CREATE TABLE roll_tables (
		page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
		block_id TEXT NOT NULL,
		name TEXT NOT NULL,
		secret INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (page_id, block_id)
	);
	`,
	// Temi Lago e Lago di notte tolti: chi li usava passa ad Aria, chiara o scura come prima. Un profilo con le preferenze
	// rovinate resta com'è (CASE: json_extract su un testo che non è JSON fermerebbe la migrazione).
	themesRemovedMigration,
	// Ogni account crea le sue campagne, fino a un tetto che l'Admin cambia persona per persona.
	`ALTER TABLE users ADD COLUMN campaign_limit INTEGER NOT NULL DEFAULT 3;`,
	oneAdminMigration,
	// Mappe a esagoni: un tipo di pagina nuovo, con i suoi esagoni e quello che c'è dentro.
	hexMapsMigration,
	// Le schede eliminate restano finché non sono più tra le ultime 5 della bacheca: si possono ripristinare (boards.ts).
	`ALTER TABLE board_cards ADD COLUMN deleted_at INTEGER;`,
	// I collegamenti puntano alla pagina, e l'indirizzo segue il titolo.
	pageNamesMigration
];

/**
 * Il tipo «hexmap» entra nel vincolo dei tipi di pagina (SQLite non sa cambiare un CHECK: si toglie e si rimette la
 * colonna, come in boardPagesMigration) e nascono le tabelle delle mappe a esagoni. Prima non c'erano: niente da convertire.
 */
export function hexMapsMigration(db: Database.Database) {
	db.exec(`
	CREATE TEMP TABLE page_kinds_old AS SELECT id, kind FROM pages;
	DROP INDEX pages_kind;
	ALTER TABLE pages DROP COLUMN kind;
	ALTER TABLE pages ADD COLUMN kind TEXT NOT NULL DEFAULT 'page' CHECK (kind IN ('page','template','map','timeline','board','hexmap'));
	UPDATE pages SET kind = (SELECT o.kind FROM temp.page_kinds_old o WHERE o.id = pages.id);
	DROP TABLE temp.page_kinds_old;
	CREATE INDEX pages_kind ON pages(kind);
	CREATE TABLE hex_maps (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		page_id INTEGER NOT NULL UNIQUE REFERENCES pages(id) ON DELETE CASCADE,
		orientation TEXT NOT NULL DEFAULT 'flat' CHECK (orientation IN ('flat','pointy')),
		scale REAL,
		unit TEXT NOT NULL DEFAULT '',
		tileset TEXT NOT NULL DEFAULT 'tratto',
		party_q INTEGER,
		party_r INTEGER,
		origin_col INTEGER,
		origin_row INTEGER,
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE hex_cells (
		map_id INTEGER NOT NULL REFERENCES hex_maps(id) ON DELETE CASCADE,
		q INTEGER NOT NULL,
		r INTEGER NOT NULL,
		terrain TEXT NOT NULL,
		state TEXT NOT NULL DEFAULT 'hidden' CHECK (state IN ('hidden','glimpsed','explored')),
		note TEXT NOT NULL DEFAULT '',
		revealed_at INTEGER,
		PRIMARY KEY (map_id, q, r)
	);
	CREATE TABLE hex_features (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		map_id INTEGER NOT NULL REFERENCES hex_maps(id) ON DELETE CASCADE,
		q INTEGER NOT NULL,
		r INTEGER NOT NULL,
		icon TEXT NOT NULL DEFAULT 'pin',
		name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '',
		page_slug TEXT,
		visibility TEXT NOT NULL CHECK (visibility IN ('players','master')),
		sort INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX hex_features_cell ON hex_features(map_id, q, r);
	`);
}

/**
 * Un solo Admin, e Master e Giocatore si è nelle campagne, non nell'account: gli account Master diventano account
 * normali (`player`), come gli inviti in attesa. Degli Admin resta il più vecchio tra quelli attivi (di solito chi ha
 * installato la wiki); gli altri diventano account normali, e il registro lo dice. L'indice tiene un Admin solo.
 */
export function oneAdminMigration(db: Database.Database) {
	const keep = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY disabled, id LIMIT 1").get() as { id: number } | undefined;
	const now = Date.now();
	const log = db.prepare("INSERT INTO audit_log (at, user_id, action, detail) VALUES (?, NULL, 'user_updated', ?)");
	for (const u of db.prepare("SELECT username FROM users WHERE role = 'admin' AND id <> ?").all(keep?.id ?? 0) as { username: string }[])
		log.run(now, `${u.username}: admin → player (one admin)`);
	db.prepare("UPDATE users SET role = 'player' WHERE role <> 'player' AND id <> ?").run(keep?.id ?? 0);
	db.exec(`
	UPDATE invites SET role = 'player' WHERE role <> 'player';
	CREATE UNIQUE INDEX users_one_admin ON users(role) WHERE role = 'admin';
	`);
}

export const REMOVED_THEMES: Record<string, string> = { lake: 'aria', 'lake-dark': 'aria-dark' };

export function themesRemovedMigration(db: Database.Database) {
	const upd = db.prepare(`UPDATE users SET prefs = json_set(prefs, '$.theme', ?) WHERE CASE WHEN json_valid(prefs) THEN json_extract(prefs, '$.theme') END = ?`);
	for (const [from, to] of Object.entries(REMOVED_THEMES)) upd.run(to, from);
}

/** Tabella file_uses, riempita da pagine (testo, colonna a lato, copertina, anche nel cestino e nelle versioni), mappe, risorse, temi e avatar. */
function fileUsesMigration(db: Database.Database) {
	db.exec(`
	CREATE TABLE file_uses (
		file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
		kind TEXT NOT NULL CHECK (kind IN ('page','map','resource','theme','avatar')),
		ref_id INTEGER NOT NULL,
		PRIMARY KEY (file_id, kind, ref_id)
	);
	CREATE INDEX file_uses_ref ON file_uses(kind, ref_id);
	`);
	const files = new Set((db.prepare('SELECT id FROM files').all() as { id: string }[]).map((r) => r.id));
	const ins = db.prepare('INSERT OR IGNORE INTO file_uses (file_id, kind, ref_id) VALUES (?, ?, ?)');
	const add = (id: unknown, kind: string, ref: number) => {
		if (typeof id === 'string' && files.has(id)) ins.run(id, kind, ref);
	};
	const walk = (n: unknown, pageId: number) => {
		if (!n || typeof n !== 'object') return;
		const node = n as { type?: string; attrs?: { src?: unknown }; content?: unknown[] };
		if (node.type === 'image') add(/^\/files\/([\w-]+)$/.exec(String(node.attrs?.src ?? ''))?.[1], 'page', pageId);
		for (const c of Array.isArray(node.content) ? node.content : []) walk(c, pageId);
	};
	const page = (pageId: number, content: string, fields: string, ...extra: unknown[]) => {
		try {
			walk(JSON.parse(content), pageId);
		} catch {
			/* contenuto non valido: nessuna immagine */
		}
		try {
			for (const f of JSON.parse(fields || '[]')) add(f?.image, 'page', pageId);
		} catch {
			/* campi non validi */
		}
		for (const e of extra) add(e, 'page', pageId);
	};
	for (const r of db.prepare('SELECT id, content, fields, image_id, cover_image_id FROM pages').all() as { id: number; content: string; fields: string; image_id: unknown; cover_image_id: unknown }[])
		page(r.id, r.content, r.fields, r.image_id, r.cover_image_id);
	for (const r of db.prepare('SELECT page_id, content, fields FROM page_revisions').all() as { page_id: number; content: string; fields: string }[]) page(r.page_id, r.content, r.fields);
	for (const r of db.prepare('SELECT id, file_id FROM maps').all() as { id: number; file_id: string }[]) add(r.file_id, 'map', r.id);
	for (const r of db.prepare('SELECT id, file_id FROM resources').all() as { id: number; file_id: string }[]) add(r.file_id, 'resource', r.id);
	for (const r of db.prepare('SELECT id, avatar FROM users WHERE avatar IS NOT NULL').all() as { id: number; avatar: string }[]) add(r.avatar, 'avatar', r.id);
	const themes = db.prepare("SELECT value FROM settings WHERE key = 'themes'").get() as { value: string } | undefined;
	try {
		for (const t of themes ? JSON.parse(themes.value) : []) add(t?.background, 'theme', 0);
	} catch {
		/* temi non validi */
	}
}
