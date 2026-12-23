# Crooked Shelf — Documento di progetto

Wiki self-hosted per creare, curare e registrare campagne di giochi di ruolo da tavolo, con ogni sistema di gioco.

> Stato: **in uso**, versione 0.17.0. Le novità di ogni versione sono in [CHANGELOG.md](../CHANGELOG.md).

## 1. Obiettivi

- Una wiki per **ogni gruppo di gioco**, anche più campagne nella stessa installazione: mondo, personaggi, luoghi, sessioni.
- Facile da ospitare in casa (Docker, Raspberry Pi, VPS) e da trasferire.
- Scrittura comoda a blocchi con Markdown e collegamenti tra pagine.
- Accessibile (WCAG 2.2 AA), in italiano e inglese, estendibile con plugin.
- Software libero con licenza **AGPL-3.0**.

## 2. Tecnologie

| Parte | Scelta | Perché |
|---|---|---|
| Linguaggio | TypeScript | Un solo linguaggio per server e interfaccia |
| Applicazione | SvelteKit (Node.js) | Leggero, veloce anche su telefono, server e interfaccia nello stesso progetto |
| Database | SQLite (predefinito), PostgreSQL (opzionale) | SQLite = un file solo, backup copiandolo |
| Accesso ai dati | Drizzle ORM | Supporta sia SQLite sia PostgreSQL |
| Editor | TipTap (ProseMirror) | Blocchi, scorciatoie Markdown, blocchi personalizzati |
| Mappe | Leaflet (`CRS.Simple`) | Mappe da immagine con zoom e pin |
| Traduzioni | File JSON per lingua | Traducibile senza toccare il codice |
| Ricerca | SQLite FTS5 / PostgreSQL full-text | Nessun servizio esterno |
| Distribuzione | Immagine Docker + `docker compose` | Un comando per avviare |

## 3. Utenti e permessi

### Ruoli
| Ruolo | Cosa può fare |
|---|---|
| **Admin** | Uno solo. Il sito: impostazioni, utenti, campagne, temi, plugin, backup, esportazioni. Nelle campagne nessun potere in più (vedi sotto) |
| **Master** | Crea e modifica tutte le pagine, vede e scrive i contenuti segreti, gestisce mappe, cronologie e template |
| **Giocatore** | Legge le pagine per giocatori, modifica quelle consentite (es. il proprio personaggio, i resoconti), usa la bacheca |
| **Visitatore** | Solo lettura delle pagine pubbliche (accesso anonimo attivabile o disattivabile) |

Un utente può essere Admin e Master insieme: Admin vale per il sito, Master solo nella campagna che tiene. Un Admin che non tiene una campagna ci entra solo se è invitato, da giocatore, e non ne vede i segreti. Non può nominarsi Master di una campagna che esiste già (`canAppoint`), così i segreti non se li apre da solo; una campagna nuova, che segreti non ne ha, la può tenere.

Master e Giocatore non sono ruoli dell'account. L'Admin è uno solo: l'indice `users_one_admin` non ne accetta un secondo, e Amministrazione › Utenti (`transfer`) passa l'amministrazione a un altro account attivo, togliendola a chi la dà nella stessa transazione.

### Visibilità
Ogni **pagina** e ogni **singolo blocco** ha una visibilità:
- `pubblica` — anche i visitatori
- `giocatori` — utenti registrati
- `master` — solo il Master della campagna
- `personale` — solo l'autore (es. appunti privati di un giocatore)

Così una pagina "Locanda del Grifone" può avere la descrizione pubblica e, nello stesso testo, un blocco segreto "Il locandiere è una spia".

**Blocchi** (`content/blocks.ts`): i blocchi sono i nodi di primo livello del documento (paragrafo, titolo, elenco, immagine, tabella, riquadro…). Ognuno ha in `attrs`:
- `id`: casuale e stabile, uno per blocco nella pagina; il server lo dà a chi non ce l'ha, e a quelli doppi (dividendo un blocco l'editor copia l'id in tutte e due le parti: lo tiene la seconda, quella con la fine del blocco);
- `visibility`: assente se il blocco lo vede chi vede la pagina, altrimenti una visibilità più stretta. Oggi un blocco può avere solo `master`, il segreto del Master (`BLOCK_VISIBILITIES`); `canSeeBlock` dice chi vede cosa, ed è già pronta per altre (es. `players` in una pagina pubblica).

La visibilità sta solo nel primo livello: `liftBlocks` porta su quella di un nodo più in basso, e un pezzo nascosto dentro un blocco nasconde il blocco intero (nel dubbio si nasconde di più). Il vecchio riquadro `secret` (fino alla 0.13) vale come i blocchi che conteneva, oscurati; la migrazione li ha già convertiti (`db/blocks.ts`), e chi legge lo capisce ancora (versioni, pacchetti vecchi, plugin).

**Chi non vede un blocco non lo riceve mai**: né nella pagina, né nell'editor (`viewContent`), né in ricerca, collegamenti, versioni, galleria, esportazioni o `/mcp`. Quando salva, `mergeBlocks` (in `updatePage`) unisce quello che manda alla pagina di prima:
- un blocco che non può vedere, se lo manda, non entra (un giocatore non crea segreti, e ripristinando una versione vecchia non ne tira fuori);
- i blocchi della pagina che non vede tornano ognuno subito dopo il blocco visibile che lo precedeva; se l'ha eliminato, dopo il primo prima di quello che c'è ancora; se non ce n'è nessuno, in cima;
- un suo blocco con l'id di uno che non vede ne riceve uno nuovo.

Per questo `canEdit` non guarda più i segreti: un giocatore modifica anche le pagine in cui il Master ha oscurato qualcosa, schede comprese. `canManage` invece sì: con un segreto dentro, visibilità, permessi ed eliminazione restano al Master (l'autore renderebbe la pagina personale, o la eliminerebbe, portandosi via il segreto). La modifica concorrente si ferma come sempre (`updatedAt`): l'unione avviene con la pagina che chi salva ha aperto.

### Accesso
- Utente + password (hash Argon2), sessioni con cookie sicuri.
- Inviti via link generati dall'Admin o, per la sua campagna, dal Master (niente registrazione aperta di default).
- Predisposizione per accesso esterno (OIDC: Google, Discord…) come plugin futuro.

### Campagne
- Una installazione contiene più campagne. Una campagna (`campaigns`) ha **un solo Master** (`master_id`), la sua home e il suo calendario; i giocatori stanno in `campaign_members`. Gli account sono dell'installazione, così una persona può giocare in una campagna e fare il Master in un'altra.
- `pages`, `categories`, `tags`, `tree_dividers` e `resources` hanno `campaign_id`; le tabelle legate a una pagina (mappe, cronologie, bacheche, versioni, collegamenti) dipendono dalla pagina. Indirizzi, nomi delle cartelle e dei tag sono unici nella campagna, altrimenti un collegamento rosso creerebbe `porto-2` e resterebbe rosso. I file restano dell'installazione: l'indirizzo casuale non si indovina.
- Sito: nome, lingua, visitatori, temi e plugin restano unici per l'installazione.
- **Campagna della richiesta**: `hooks.server.ts` la sceglie tra quelle accessibili (cookie `cs_campaign`, altrimenti la prima) e fa girare la richiesta dentro `inCampaign`. Le query usano `ofCampaign`/`pageInCampaign`; `visibleTo` lo fa da sé. Gli indirizzi non contengono la campagna: `/wiki/porto` è la pagina della campagna corrente.
- **Ruolo nella campagna**: l'hook sostituisce `locals.user.role` con `roleIn`: Master solo chi tiene la campagna, tutti gli altri giocatori, Admin compresi; che l'account sia Admin resta in `locals.user.admin` e serve solo all'amministrazione. Così `isMaster` e gli altri controlli non sanno che esistono più campagne. `users.role` dice solo se l'account è l'Admin (`admin`) o no (`player`): gli account Master e gli Admin in più li ha resi normali `oneAdminMigration`, che tiene Admin il più vecchio tra quelli attivi. Le campagne l'Admin le affida a ogni account attivo (`masterCandidates`), e gli inviti creano sempre account normali.
- **Creare una campagna** (`/campaign`, azione `newCampaign`): ogni account, anche da giocatore o nella vista giocatore, ne crea una e ne è il Master, fino al suo limite (`users.campaign_limit`, 3 di partenza; lo cambia l'Admin in Amministrazione › Utenti). Contano le campagne di cui è Master (`campaignAllowance`), anche quelle avute dall'Admin, che da Amministrazione › Campagne ne crea per chiunque anche oltre il limite. Il controllo è sul server, nella stessa richiesta che la crea.
- Chi ha un account ma nessuna campagna vede solo `/campaign` (le proprie campagne e una nuova), `/profile` e l'uscita.
- **Il pannello Campagne** (`/campaign`): è dell'account, con le proprie campagne e una nuova. Le opzioni di una campagna stanno in `/campaign/<id>`, solo per il suo Master e non nella vista giocatore (`mine` in `routes/campaign/[id=id]/+page.server.ts`), anche se non è la campagna in cui si è; template e schede si leggono dentro quella campagna (`inCampaign`). Nella barra, «Impostazioni campagna» porta a quella corrente. `NO_CAMPAIGN` ha un id che non esiste: non si legge niente, e scrivere fallisce sul vincolo.
- La migrazione crea la campagna 1 anche su un database vuoto, per la configurazione iniziale; fuori da una richiesta, ad esempio nei test, `currentCampaign` restituisce lei.
- **Schede giocatore** (`sheets.ts`): ogni campagna ha la cartella PG (`campaigns.pc_folder_id`) e una scheda per giocatore, la pagina con `pages.sheet_of` = il suo account (indice unico per campagna e giocatore, anche nel cestino). L'autore è il giocatore: così con le regole di sempre la modificano lui e il Master. `ensureSheets` gira in `hooks.server.ts` a ogni richiesta, dentro la campagna: con tutto pronto sono due letture; se manca la cartella la crea (o prende quella che si chiama già «PG»), la prima volta anche il template «Scheda giocatore» (`template = 'b:sheet'`, autore il Master) che diventa `campaigns.sheet_template_id`; poi fa le schede che mancano ai membri di `campaign_members`, come fotocopia del template vista dal giocatore (quindi senza segreti; null = pagina bianca), o ripristina quella nel cestino. Così valgono le campagne di prima e ogni modo di entrare (invito, `setMaster`, pacchetto mondo) senza toccarli uno per uno; la lingua è quella della wiki. Una migrazione non basta: servono traduzioni, indice di ricerca e versioni.
- **Regole della scheda**: `updatePage` tiene cartella, tipo e una visibilità tra `SHEET_VISIBILITIES` (Pubblica, Giocatori); `setVisibility` e il modulo di modifica fanno lo stesso (`errors.sheetVisibility`). Il Master può oscurare blocchi anche nella scheda: il giocatore la modifica lo stesso (vedi **Blocchi**). La scheda nuova, fotocopia del template vista dal giocatore, nasce senza segreti. `lockedSheet`: finché il giocatore è al tavolo `deletePage` non la elimina e l'albero non mostra il cestino. Nell'albero la pagina ha `sheet` e la cartella `pc`: `canHold` tiene la scheda dentro la cartella PG (vale nel browser e in `moveTreeNode`). La cartella PG non va nel cestino né si elimina (`isPcFolder`); se va nel cestino la cartella che la contiene, risale alla radice. Pagine dentro una scheda: `/wiki/new?in=<id>` (`nestTarget`: il giocatore nella sua, il Master in tutte), con `parent_page_id` e la cartella della scheda, Personali di base. Nel pacchetto mondo non entrano schede e pagine dentro di loro, e importando con «sostituisci» una scheda non si sovrascrive.
- **Al tavolo** (`tableOf`): Master e membri con icona e scheda, nella colonna a destra della home; per i visitatori niente, per non mostrare i nomi degli account. Il Master sceglie il template delle schede nuove in Impostazioni campagna › Giocatori (`setSheetTemplate`).
- **Eliminare una campagna** (`deleteCampaign`): il Master le sue (l'id viene dall'indirizzo e lo controlla `mine`, non dal modulo), l'Admin qualsiasi, anche l'ultima: resta senza campagne e riparte da `/admin/campaigns`. Tolte le pagine il resto va via a cascata. I file non hanno `campaign_id`: quelli della campagna si ricavano da pagine, versioni, mappe e risorse, e restano se li usa anche un'altra campagna. Le immagini caricate e mai salvate in una pagina, che già oggi nessuna riga usa, rimangono sul disco.

## 4. Pagine

### Struttura
- Titolo, indirizzo leggibile (`/wiki/locanda-del-grifone`), contenuto a blocchi, categoria, tag, immagine della pagina (riquadro in alto a destra), visibilità.
- **Cronologia delle modifiche** per ogni pagina, con confronto e ripristino.
- Cestino con recupero.

### Editor a blocchi + Markdown
- Blocchi base: paragrafo, titoli, elenchi, citazione, tabella, immagine, separatore, codice, riquadro (nota/attenzione).
- Blocchi GdR: **statblock**, **scheda PNG**, **tiro di dado** (`2d6+3` cliccabile), **citazione di regola**, **tabella di tiro** (fatta, vedi sotto).
- **Tabelle di tiro** (`content/rollTables.ts`): una tabella con `attrs.roll` nel primo livello, quindi con l'id del blocco. Prima riga: il dado (d4…d100, d%, d66, NdM sommati) e il nome; prima colonna: i numeri; senza numeri le righe sono equiprobabili. `readRollTable` controlla che ogni risultato possibile del dado stia in una riga sola, e dice cosa non va (`RollProblem`, lo stato sotto gli strumenti della tabella). L'indice `roll_tables` (pagina, blocco, nome, oscurata) si rifà in `writeIndex` come i collegamenti, si svuota nel cestino e serve al «/» dell'editor (`GET /api/roll-tables`). Il tiro lo fa il server (`POST /api/roll-tables/<pagina>/<blocco>`, `crypto.getRandomValues` scartando i valori in eccesso) sulla pagina come la vede chi tira (`visibleTo` e `visibleBlocks`): per un giocatore una tabella oscurata non esiste. Nell'editor il risultato è il testo della riga col segno `rollResult` (pagina, blocco, id del tiro), che lo fa ritirare (`Ritira`) o lo toglie (`Fissa`); `render.ts` non conosce il segno, quindi nella pagina è testo normale e cambiare la tabella non cambia le pagine. Sotto la tabella `render.ts` mette «Tira» solo con `pageId` (non nelle versioni vecchie); il risultato lo mostra `RollTables.svelte`. Il pulsante per crearle l'ha solo il Master; l'attributo `roll` esiste nell'editor di tutti, così un giocatore che modifica la pagina non lo perde.
- **Segreto del Master**: non è un blocco a parte ma la visibilità di un blocco qualsiasi (vedi §3, Blocchi). Sul blocco sotto il mouse ci sono il più (testo o immagine subito dopo), l'occhio (oscura o mostra, solo il Master) e il cestino; da tastiera l'occhio e il cestino nella barra. Nell'editor (`Blocks` in `editor/extensions.ts`) il blocco oscurato ha `data-visibility`, che resta copiando e incollando, e sopra il primo di una fila un'etichetta col lucchetto (una decorazione: c'è anche sopra le immagini); l'id invece non va nell'HTML, così una copia ne riceve uno nuovo. Un blocco nuovo prende la visibilità del blocco dove stava il cursore (andare a capo, inserire un'immagine o una tabella, incollare), come prima dentro il riquadro del segreto. Nella pagina i blocchi oscurati di fila stanno in un solo riquadro `aside.secret`, e nel Markdown in un solo callout `[!secret]`.
- Scorciatoie Markdown mentre si scrive (`# `, `- `, `**grassetto**`…).
- Le pagine si salvano come JSON di blocchi e si esportano anche in Markdown.

### Collegamenti
- `[[Nome pagina]]` con autocompletamento; `[[Nome pagina|testo]]` per cambiare il testo.
- Collegamento a pagina inesistente = link rosso, cliccando la si crea.
- **Bersagli** (`content/links.ts`): nel testo, in `page_links`, nei pin e negli elementi degli esagoni un collegamento punta alla pagina (`#<id>`), non al suo indirizzo. Un nome resta solo per una pagina che non c'è ancora: si lega al salvataggio (`bindLinks`) o quando la pagina nasce, si rinomina o torna dal cestino (`claimName`). Nei testi semplici (colonna a lato, schede, descrizioni) `[[Titolo]]` resta scritto com'è e si cerca ogni volta (`resolveNames`): chi si chiama così adesso, poi chi si chiamava così.
- **Indirizzi** (`server/pageNames.ts`): seguono il titolo. Quelli di prima stanno in `page_aliases` e rimandano alla pagina finché un'altra non prende quel nome (307, mai permanente). Una pagina nel cestino ha per indirizzo `#<id>` e lascia libero il nome.
- Fuori dalla campagna gli id non valgono: il pacchetto mondo esporta gli indirizzi, e all'importazione i collegamenti si rilegano quando le pagine ci sono tutte.
- **Backlink**: ogni pagina mostra chi la cita.
- Anteprima al passaggio del mouse (e tocco prolungato su telefono).

### Tipi di pagina
Tutto ciò che si scrive è una pagina, nell'albero a sinistra e all'indirizzo `/wiki/…`. Le pagine hanno un tipo:
- **pagina**: bianca, oppure fotocopiata da un template;
- **template**: una pagina da fotocopiare, con la struttura base (blocchi, colonna a lato, icona) decisa da chi la scrive;
- **mappa**: una pagina con un'immagine, pin e livelli (vedi §6);
- **mappa a esagoni**: una pagina con esagoni da costruire e scoprire (vedi §24);
- **cronologia**: una pagina con eventi in ordine di data (vedi §8).

### Template
- Alla creazione della wiki diventano pagine «template» della cartella **Template**: PNG, Personaggio giocante, Luogo, Fazione, Oggetto, Divinità, Mostro, Resoconto di sessione, Regola della casa. Da lì sono pagine come le altre: si modificano, si eliminano, se ne aggiungono.
- Una pagina nuova è bianca o la fotocopia di un template: blocchi, colonna a lato (es. "Ruolo", "Luogo di residenza" collegato a una pagina) e icona. Cambiare il template non cambia le copie già fatte.

## 5. Categorie e tag

- **Categorie** gerarchiche (es. Luoghi › Regni › Città); ogni pagina ne ha una.
- **Tag** liberi, multipli, con colore.
- Pagina indice per categoria e per tag, filtri combinati, ricerca nel testo.

## 6. Mappe

- Ogni mappa è una pagina di tipo «mappa»: titolo, testo, cartella, tag e visibilità sono quelli della pagina.
- Importazione di un'immagine (PNG/JPG/WebP), anche molto grande: il server la divide in tasselli per uno zoom fluido.
- **Pin** con icona, colore, etichetta e collegamento a una pagina. Senza un livello scelto (`layer_id` nullo) stanno nel Livello base, che c'è sempre, è di tutti e non si rinomina né si elimina.
- **Livelli** (es. città, dungeon, percorsi) attivabili; livelli e pin possono essere visibili solo al Master.
- Mappe annidate: un pin può aprire un'altra mappa (regno → città → edificio).
- Scala e misura delle distanze opzionali.

### Mappe a esagoni

Una pagina di tipo `hexmap` (vedi §24): esagoni da costruire e scoprire, invece di un'immagine con i pin.

## 7. Riferimenti alle regole

- Il sistema di regole è un **modulo** (`ruleset`); il primo porta i testi dell'**SRD 5.2**, gli altri possono arrivare dai plugin.
- Sintassi nel testo: `@incantesimo[Palla di fuoco]`, `@mostro[Goblin]`, `@condizione[Prono]`, `@oggetto[...]`, `@regola[...]`.
- Il riferimento diventa un link alla scheda della regola; con il plugin incluso **D&D Beyond** (spento di base), un link alla ricerca del sito.
- Se il contenuto è nell'**SRD 5.2** (licenza CC-BY-4.0), al passaggio del mouse compare il testo con l'attribuzione richiesta.
- D&D Beyond non offre API pubbliche e i suoi contenuti sono protetti: **nessun contenuto viene copiato da D&D Beyond**, solo collegamenti.
- Le **regole della casa** sono pagine normali (template "Regola della casa") che possono sostituire o annotare un riferimento.
- Altri sistemi (Pathfinder, OSR…) si aggiungono come nuovi moduli.

## 8. Cronologie

- Ogni cronologia è una pagina di tipo «cronologia», e se ne fanno quante se ne vogliono. Ognuna è **del mondo** (storia, ere, leggende) o **della campagna** (cosa è successo al tavolo); alla creazione della wiki ce n'è una per tipo.
- **Calendario personalizzabile**: nomi e durata dei mesi, giorni della settimana, ere, feste, lune. Calendari preimpostati (gregoriano, Harptos dei Forgotten Realms come esempio).
- Eventi con data (anche approssimata: "circa 300 anni fa"), descrizione, pagine collegate, visibilità.
- I **resoconti di sessione** aggiungono in automatico una voce alle cronologie della campagna (data reale + data nel mondo).
- Vista elenco (più accessibile: l'anno a sinistra, i salti lunghi segnati, la riga «Oggi») e linea orizzontale in scala: corsie per gli eventi vicini, salti oltre il 60% dello spazio visibile accorciati e segnati, zoom (pulsanti, Ctrl + rotella, due dita), panoramica che si usa anche da tastiera, frecce tra gli eventi, dettagli sotto la linea. I conti (posizioni, corsie, tacche dei mesi e degli anni) sono in `src/lib/timelineScale.ts`. Ricerca e filtri lavorano nel browser sugli eventi che il server ha già scelto per chi guarda. Sotto i 520 px di spazio la linea lascia il posto all'elenco, che è anche la vista senza JavaScript.
- Si aggiunge, si modifica e si elimina senza ricaricare la pagina: la modifica sul posto usa le azioni della pagina dell'evento (`/wiki/…/events/…`), che resta per chi arriva da un link o non ha JavaScript.

## 9. Bacheca appunti

- Bacheche a colonne (tipo Kanban) o libere (tipo sughero).
- Bacheca **personale** di ogni utente e bacheche **condivise** del gruppo (es. "Indizi", "Missioni aperte", "Domande per il Master").
- Schede con testo Markdown, colore, collegamenti a pagine; trascinabili anche da tastiera.

## 10. Temi

- Temi preinstallati: **Automatico**, il tema di base, che segue il sistema con **Aria** e **Aria di notte**; poi **Aria**, **Aria di notte**, **Neon**, **Vintage bianca** e **Vintage scura** da scegliere nel profilo. Lago e Lago di notte sono stati tolti nella 0.20.0: chi li usava è passato ad Aria (una migrazione del database).
- Ogni tema è un file JSON di variabili (colori, font, arrotondamenti, ombre), applicate come CSS custom properties.
- Aspetto dei temi Vintage (bianca e scura, la forma classica di `app.css`): **angoli vivi** ovunque (`--radius: 0`), **Inter** per il testo e **Archivo** per i titoli (inclusi nella wiki, nessun servizio esterno), **icone a tratto** di un solo colore su una griglia 24×24, le stesse per pagine, cartelle, editor, mappe e pulsanti (`src/lib/icons.ts`, componente `Icon`); nei `::before` le stesse icone come maschere CSS.
- **Pulsanti uguali ovunque**: modificare è la sola matita (il nome nel suggerimento e per i lettori di schermo), Salva ha il dischetto a sinistra, ogni popup si chiude con la X in alto a destra. Fanno eccezione il menu del profilo e i suggerimenti dell'editor, che si chiudono scegliendo o cliccando fuori, e le anteprime al passaggio del mouse.
- Temi con una forma propria, oltre ai colori: il **modello Aria** (`styles/aria.css`), per Aria, Aria di notte, Automatico e Neon; Neon ci aggiunge sopra i suoi effetti (`styles/neon.css`: fondale con aloni, griglia e scanline, bagliori, angoli vivi e tagliati), tenui quanto basta perché il testo, che sta sul fondale, resti leggibile anche nel punto più chiaro (misurato in `themes.test.ts`). Il modello Aria, sullo schermo grande con la barra a sinistra aperta, fonde intestazione, albero, profilo e piè di pagina in una barra a tutta altezza e fa della scheda della pagina una barra a tutta altezza a destra; il centro non ha riquadri, il testo è più grande (15px l'interfaccia, 16px le pagine), gli angoli sono morbidi, le tabelle senza bordi e gli elenchi numerati col numero in un cerchio. È solo CSS: l'ordine della pagina e quello della tastiera non cambiano. Chi copia un tema preinstallato ne copia i colori, non la forma.
- **Editor di temi** per l'Admin con anteprima; il salvataggio è bloccato se i contrasti non rispettano WCAG AA.
- Temi importabili ed esportabili come file.
- Ogni utente sceglie il proprio tema tra quelli installati.

## 11. Lingue

- Interfaccia in **italiano** e **inglese**; lingua scelta per utente, predefinita dall'Admin.
- Testi in `locales/<lingua>.json`; una lingua nuova = un file nuovo, nessuna modifica al codice.
- Le lingue mancanti ricadono sull'inglese.
- I contenuti della wiki restano nella lingua in cui sono scritti (traduzione delle pagine: possibile plugin futuro).

## 12. Accessibilità (WCAG 2.2 AA)

- Testo base 13px, **dimensione regolabile** dall'utente (fino al 200% senza perdere funzioni).
- Contrasto minimo 4.5:1 per il testo, 3:1 per elementi grafici; controllato automaticamente sui temi.
- Uso completo da **tastiera**, focus sempre visibile (il contorno compare da Tab in poi: col mouse no), link "salta al contenuto".
- Struttura semantica (titoli, landmark, etichette) per i **lettori di schermo**; ARIA solo dove serve.
- Opzioni utente: **font ad alta leggibilità** (es. Atkinson Hyperlegible, OpenDyslexic), **riduci movimento**, interlinea ampia.
- Informazioni mai affidate al solo colore (es. link rossi anche sottolineati tratteggiati).
- Bersagli toccabili di almeno 24×24px (44×44 consigliati), layout funzionante su telefono.
- Ogni mappa e cronologia ha anche una vista a elenco.
- Test automatici con axe-core più verifiche manuali.

## 13. Esportazione, importazione e "pacchetto mondo"

### Backup completo
- Un comando/pulsante produce un archivio con database e file caricati; ripristino nella stessa o in un'altra installazione.
- Backup automatico (`src/lib/server/autoBackup.ts`): una volta al giorno, all'ora scelta dall'Admin, nella cartella `CS_BACKUP_DIR` (o `<dati>/backups`). Un timer suo, avviato dall'hook `init`, controlla ogni minuto: se il computer era spento all'orario parte appena si riaccende, dopo un errore riprova ogni ora. Il file nasce come `~….tmp` e prende il nome vero a lavoro finito, così chi sincronizza (OneDrive, Google Drive, Dropbox, rclone) non carica mai un backup a metà; la pulizia cancella solo i backup automatici, riconosciuti dal nome. La cartella la sceglie chi installa, non l'Admin dal browser: dalla pagina non si scrive in giro per il disco. Nessun collegamento diretto ai servizi cloud: niente app da registrare né credenziali da custodire.
- Cifratura facoltativa (`tools/backup-crypto.mjs`, la stessa per la wiki e per gli strumenti): dalla password nasce con scrypt una coppia X25519 e la wiki tiene solo la chiave pubblica, così né il database né un backup in chiaro bastano ad aprire i backup cifrati. Ogni file ha una chiave usa e getta (X25519 + HKDF) ed è cifrato con AES-256-GCM, intestazione compresa nei dati autenticati. La password non si conserva e non si recupera.

### Pacchetto mondo (`.shelf`)
Per riusare un mondo in un'altra campagna. È uno zip con Markdown, immagini e JSON leggibili anche senza Crooked Shelf.

L'Admin sceglie cosa includere:
- mappe con pin e livelli
- regole della casa
- template e categorie
- tema
- calendario e cronologia del mondo
- pagine singole o intere categorie/tag

Esclusi di default: utenti e password, resoconti di sessione, cronologia della campagna, bacheche, contenuti `personale`. I contenuti segreti del Master sono esclusi di default ma includibili.

In importazione: anteprima, poi si sceglie dove metterlo.
- **In questa campagna**: gestione dei conflitti (pagina già esistente → salta / rinomina / sostituisci); il calendario del pacchetto solo se lo si chiede.
- **In una campagna nuova** (nome e Master come in Amministrazione › Campagne): si importa tutto, col calendario del pacchetto; la pagina indicata come `home` nel manifest diventa la home. Dopo arrivano solo le pagine di partenza che mancano: la home vuota se il pacchetto non ne indica una, i template preinstallati se non porta template, la cronologia del mondo se non ne porta una, e sempre la cronologia della campagna; poi i template dei plugin accesi che non ha già. Se l'importazione si interrompe, la campagna viene eliminata.

### Export Markdown
- Esportazione dell'intera wiki in cartelle Markdown, compatibile con altri strumenti (es. Obsidian).

## 14. Estensioni (plugin)

Predisposte fin dall'inizio, anche se il caricamento di plugin esterni arriva nella fase 4.
- Punti di estensione: **tipi di blocco**, **template**, **moduli di regole**, **temi**, **pannelli laterali**, **azioni di esportazione**, **lingue**.
- Ogni plugin dichiara nome, versione, permessi richiesti e punti di estensione in un `plugin.json`.
- Le funzioni interne (es. il modulo delle regole) usano la stessa interfaccia dei plugin, così l'API è sempre collaudata.
- Plugin attivabili/disattivabili dall'Admin.

## 15. Self-hosting e alternative

- **Docker** (consigliato): `docker compose up -d`, dati in un volume.
- **Node.js diretto**: per chi non usa Docker.
- **Raspberry Pi**: immagine multi-architettura (ARM64).
- **VPS / cloud**: guida con reverse proxy (Caddy) e HTTPS automatico.
- **PostgreSQL** al posto di SQLite per installazioni grandi.
- Archiviazione file su disco (predefinita) o compatibile S3 (opzionale).
- Nessuna dipendenza da servizi esterni obbligatori; funziona anche in rete locale senza internet (tranne i link a D&D Beyond).
- GitHub Pages (`yanez86.github.io/crooked-shelf`) può ospitare solo la pagina di presentazione e la documentazione, non la wiki.

## 16. Fasi di sviluppo

1. **Fondamenta**: struttura del progetto, database, accesso e ruoli, pagine con editor a blocchi, collegamenti e backlink, categorie e tag, ricerca, IT/EN, temi preinstallati, accessibilità di base.
2. **Mondo**: template, mappe con pin e livelli, cronologie con calendari personalizzati, resoconti di sessione.
3. **Al tavolo**: bacheca appunti, riferimenti alle regole (D&D Beyond + SRD 5.2), editor dei temi, cronologia delle modifiche.
4. **Apertura**: sistema di plugin, Docker multi-architettura, backup, pacchetto mondo `.shelf`, export Markdown, documentazione utente e sviluppatore.

Ogni fase si chiude con test automatici (unità, interfaccia con Playwright, accessibilità con axe-core) e una verifica su computer e telefono.

## 17. Licenza

- Codice: **GNU AGPL-3.0** (file `LICENSE`). Chi distribuisce o offre online una versione modificata deve renderne disponibile il codice.
- L'interfaccia mostrerà un link "Codice sorgente", come richiesto dalla AGPL.
- I contenuti scritti dagli utenti nella wiki appartengono a loro.
- Testi SRD 5.2: CC-BY-4.0 di Wizards of the Coast, con attribuzione visibile.
- D&D, D&D Beyond e relativi marchi appartengono ai rispettivi proprietari; il progetto non è affiliato.

## 18. Note sulla fase 2

- Le immagini caricate hanno un indirizzo casuale non indovinabile (`/files/<id>`): chi non vede la pagina o la mappa non può risalirci. Formati: PNG, JPEG, WebP, GIF (niente SVG, che può contenere codice), massimo 25 MB.
- Le mappe sono mostrate intere (non ancora divise in tasselli): per immagini molto grandi la divisione in tasselli resta un miglioramento futuro.
- Le lune del calendario non sono ancora gestite.
- Ordine della cronologia della campagna: per data reale (l'ordine in cui si è giocato), poi per data nel mondo.
- Chi può aggiungere eventi: nella cronologia del mondo il Master; in quella della campagna anche i giocatori (non come "Solo Master").

## 19. Note sulla fase 3

- Riferimenti alle regole: `@tipo[Nome inglese|testo mostrato]`; tipi in inglese o italiano (incantesimo, mostro, condizione, oggetto, talento, specie, classe, background, regola). Il link porta alla scheda della regola; col plugin D&D Beyond alla ricerca del sito, che non ha un'API pubblica.
- Testi SRD 5.2 solo in inglese (999 voci), ricavati dal progetto 5e-database con `tools/import-srd.mjs`; attribuzione in `THIRD_PARTY_NOTICES.md` e nell'interfaccia.
- Le pagine che citano una regola compaiono nella sua scheda e nell'anteprima: così le regole della casa sono collegate alle regole ufficiali.
- Versioni: ogni salvataggio crea una versione. Chi guarda vede solo le versioni di quando la pagina era visibile per lui, e i segreti solo se è Master.
- Bacheche: sono pagine «bacheca» (tabella `boards` con `page_id`), con la visibilità della pagina (le personali sono pagine `personale`). Chi vede la pagina e ha fatto l'accesso aggiunge e sposta schede; le colonne le gestisce chi può modificare la pagina. Le vecchie bacheche sono state convertite dalla migrazione della 0.11 nella cartella Bacheche; i vecchi indirizzi `/boards/<id>` rimandano alla pagina.
- Temi personalizzati: salvati nelle impostazioni, accettati solo se tutti i contrasti WCAG AA sono rispettati, anche quando importati da file.

## 20. Note sulla fase 4

- Plugin di **soli dati** (temi, template, calendari, lingue, regole, link a siti esterni): nessun codice eseguito, quindi nessun rischio per il server. Tipi di blocco e pannelli nuovi richiederebbero codice: restano un possibile sviluppo futuro.
- Backup completo in un file .zip (database copiato in modo coerente anche a wiki accesa, immagini, plugin); ripristino con `tools/restore.mjs`, che non cancella il database esistente ma lo rinomina.
- Pacchetto mondo `.shelf`: zip con `manifest.json`, `pages.json` (più una copia `.md` leggibile per pagina), `categories.json`, `maps.json`, `templates.json`, `calendar.json`, `timeline.json`, `themes.json`, `files/`. All'importazione i collegamenti tra pagine rinominate e gli indirizzi delle immagini vengono aggiornati.
- Esportazione Markdown compatibile con Obsidian: una cartella per categoria, intestazione YAML, `[[collegamenti]]`, callout `> [!note]`.
- Docker: immagine Node 22 (amd64 e arm64), volume `/data`, controllo di salute; GitHub Actions per i test. Il workflow che pubblica l'immagine su ghcr.io parte solo a mano e per scelta non si usa: chi ospita la wiki la costruisce dal Dockerfile a ogni aggiornamento del codice (il perché è in cima a `.github/workflows/docker.yml`).

## 21. Note su albero, risorse, immagine della pagina e galleria

- **Albero a sinistra** (come Esplora risorse) in tutti i temi: le categorie sono cartelle che si aprono e si chiudono, sotto ci sono le pagine di ogni tipo, con l'icona scelta o quella del tipo; le pagine senza categoria stanno alla radice. Si apre da sola la cartella della pagina che stai leggendo; le cartelle aperte a mano sono ricordate nel browser. Sta nella barra a sinistra (vedi §22). Mostra solo le pagine che chi guarda può vedere; le cartelle vuote solo al Master; nessun titolo a chi non ha fatto l'accesso se i visitatori sono spenti. Sul telefono sta sopra la pagina, chiuso in un pulsante. Niente linguette: la barra ha solo le pagine. I template restano pagine con la loro cartella, ma la barra non li mostra (`withoutTemplates`; le cartelle che avevano solo template non si vedono): si usano da «Nuova pagina». I tag non hanno una voce nella barra.
- **Ordine dell'albero**: ogni livello è una sola lista, con cartelle, pagine e divisori mischiati. `sort` nullo vuol dire mai spostata: in fondo, cartelle e poi pagine, in ordine alfabetico. Una voce può stare in una pagina (`parent_page_id` su `pages` e `categories`); una pagina annidata conserva in `category_id` la cartella della pagina che la contiene, così elenchi e percorsi non cambiano, mentre una cartella annidata ha `parent_id` nullo. Se la pagina contenitore non si vede (permessi, cestino) le voci risalgono alla loro cartella. Sposta solo il Master (`PATCH /api/tree`, un solo spostamento alla volta, l'ordine si riscrive su tutta la lista, anche sulle pagine che non vedono); stesso spostamento da tastiera con Alt e le frecce. Divisori in `tree_dividers`.
- **Cestino dall'albero**: `DELETE /api/tree`, con gli stessi permessi dell'eliminazione dalla pagina. Le cartelle hanno `deleted_at`: finiscono nel cestino con ciò che contengono e che chi le elimina può eliminare, tutti con la stessa ora, che è ciò che li fa tornare insieme. Le pagine personali altrui restano vive e si vedono alla radice.
- **Risorse**: immagini, audio (MP3, OGG, WAV, FLAC, M4A) e qualsiasi altro file della campagna, nella pagina `/resources` (una galleria divisa per tipo), che si apre dalla voce Risorse in fondo alla barra. Le carica il Master; chi le vede si sceglie come per le mappe (pubblica, giocatori, solo Master). Il tipo si riconosce dai primi byte del file: immagini e audio si aprono nel browser, tutto il resto (PDF compresi) si scarica sempre come allegato, così un file caricato non può eseguire script. I file si consegnano a pezzi (`Range`), che serve per saltare avanti nell'audio e a Safari su iPhone per suonarlo. Al massimo 90 MB (le immagini restano a 25 MB). Cambiando o eliminando una risorsa il suo file sparisce anche dal disco. Entrano nel backup e, se sono immagini, nella galleria; non ancora nel pacchetto mondo. L'elenco mostra anche le immagini della galleria che non sono risorse (`resourceEntries`): si ricavano a ogni lettura, senza righe in `resources`, e la loro scheda è `/resources/<id del file>`: la matita cambia solo `files.name`. Ogni scheda d'immagine, anche di una risorsa caricata, dice dove compare il file (`resourceEntry`).
- **Colonna a lato**: di base non c'è, né in lettura né in modifica. In modifica il «+» la aggiunge; dentro ci sono riquadri di **testo** (titolo e valore, con `[[collegamenti]]` e il Markdown semplice di `fromMarkdown`, più `__sottolineato__`) o **immagine** (titoletto facoltativo sopra, `title`, e didascalia sotto), da riordinare trascinandoli dalla maniglia (eventi del puntatore, così va anche col dito) o con le frecce. Si salvano con la pagina (nei campi, quindi anche nelle versioni); l'immagine si carica subito (`/api/files`) e si può trascinare sul riquadro; «Ritaglia» la ritaglia nel browser (canvas) e carica il ritaglio come file nuovo. La prima immagine è l'immagine della pagina (galleria, anteprima dei collegamenti). Entrano nel pacchetto mondo e nell'esportazione Markdown (le immagini in cima al testo). L'immagine della pagina di prima è diventata il primo riquadro.
- **Copertina e icona** (come in Notion): in cima alla pagina una copertina facoltativa, un'immagine o una tinta unita (sei colori fissi, uguali in tutti i temi); l'icona della pagina sta a sinistra del titolo, senza bordo. In modifica è uguale, e sul lato della copertina tre piccole icone la cambiano, la riposizionano e la tolgono; il pannello di scelta ha tre schede: Galleria (`/api/gallery`, solo le immagini che chi scrive può vedere), Tinta unita, Carica (`/api/files`). Riposizionare è un cursore ARIA: si trascina l'immagine o si usano le frecce, e si salva la posizione verticale (0–100, `object-position`). Si salva nelle colonne `cover_image_id`, `cover_color`, `cover_y` delle pagine, fuori dalle versioni (come l'icona); entra nella galleria, nel pacchetto mondo e nell'esportazione Markdown (in cima al testo).
- **Galleria**: tutte le immagini della campagna (copertine e immagini delle pagine, immagini nel testo, mappe, risorse), le più recenti prima, con il visore a schermo intero (frecce per scorrere, Esc per chiudere). Ognuno vede solo le immagini di pagine, mappe e risorse che può vedere; quelle dentro i segreti solo il Master. Le miniature sono le immagini originali caricate in ritardo: generare miniature più leggere resta un miglioramento futuro.

## 22. Note sui tipi di pagina e sulla barra a sinistra

- **Una sola barra di navigazione**, a sinistra: in alto le icone (Nuova pagina, Nuova cartella e Nuovo divisorio; chiudi e apri tutto), poi l'albero. In fondo alla barra ci sono sempre Risorse, Appuntamenti (se accesi) e il Cestino (questi due per chi ha fatto l'accesso). Le altre sezioni (Pagine, Tag, Galleria, Regole, Calendario, Cartelle) non hanno una voce di menu. «Nuova cartella» crea la cartella direttamente nell'albero, col nome da scrivere (API `POST /api/categories`); «Nuovo divisorio» aggiunge una riga da trascinare. «Nuova pagina» propone prima i tipi (pagina bianca, bacheca, cronologia, template, mappa) e poi le fotocopie dei template. La barra orizzontale sotto l'intestazione non c'è più. Di base la barra sta aperta accanto alla pagina; dal Profilo si può tenere chiusa (si apre col pulsante in alto, come sul telefono). In Amministrazione è chiusa. La freccia in cima la nasconde per quel browser (cookie `cs_tree_hidden`, letto dal server così ricaricando non lampeggia), senza toccare la preferenza del profilo. Nella pagina Profilo la barra parte nascosta a ogni visita e la freccia vale solo per quella visita. Una freccia uguale nasconde la colonna a destra delle pagine in lettura (cookie `cs_side_hidden`, non sopra la mappa né in modifica). Il riquadro centrale occupa lo spazio libero: non tiene più riservato il posto della colonna a destra.
- **Tipo nel database**: colonna `kind` delle pagine (`page`, `template`, `map`, `timeline`, `board`, `hexmap`). La mappa ha la sua riga in `maps` (immagine, scala, mappa che la contiene) legata alla pagina; la cronologia ha il suo modo in `timelines` (`world` o `campaign`); gli eventi stanno nella loro cronologia (`timeline_events.timeline_id`), tranne le voci dei resoconti di sessione, che compaiono in tutte le cronologie della campagna.
- **Chi crea cosa**: le pagine chiunque abbia fatto l'accesso; template, mappe e cronologie il Master. Pagina e template si scambiano con la casella «È un template» (solo il Master); mappe e cronologie restano del loro tipo.
- **Fotocopia**: alla nuova pagina passano blocchi, colonna a lato e icona del template (i segreti solo se chi crea è Master); se il template è di resoconti, anche i dati di sessione con la data di oggi. La pagina ricorda da quale template viene (colonna `template`), solo per informazione.
- **Template dei plugin**: accendendo un plugin i suoi template diventano pagine della cartella Template, una volta sola; restano anche a plugin spento.
- **Aggiornamento di una wiki esistente** (migrazione): ogni mappa diventa una pagina nella cartella Mappe (con lo stesso indirizzo se è libero, e la descrizione come testo); le due cronologie diventano due pagine con i loro eventi; i template del Master e quelli preinstallati diventano pagine della cartella Template. I vecchi indirizzi `/maps/…`, `/timeline/…` e `/templates` portano alle pagine nuove.
- **Pacchetto mondo**: versione 2, le mappe (con pin e livelli), le cronologie del mondo (con gli eventi) e i template sono pagine di `pages.json` con il loro tipo; i pacchetti di versione 1 (`maps.json`, `timeline.json`, `templates.json`) si importano ancora. Il manifest indica la home (`home`, l'indirizzo della pagina, `null` se non è nel pacchetto); manca nei pacchetti della 0.11 e precedenti, che in una campagna nuova ricevono una home vuota. Nell'esportazione Markdown la mappa va in cima alla pagina e gli eventi in fondo, in elenco.

## 23. Decisioni prese

- Il nome **Crooked Shelf** resta anche nell'interfaccia italiana.
- L'accesso dei **visitatori** è **spento** di default; l'Admin può attivarlo.
- I **giocatori possono creare pagine nuove**; modificano le proprie e quelle segnate come "modificabili dai giocatori", anche quando contengono blocchi segreti del Master: il segreto non arriva al giocatore e il server lo rimette al suo posto quando salva (`mergeBlocks`). Fino alla 0.13 le modificava solo il Master, così un giocatore non cancellava per errore un segreto che non vedeva.
- Le preferenze di lettura (tema, dimensione del testo, font, movimento, lingua) sono salvate nel profilo; per chi non ha fatto l'accesso restano nel browser.
- **Home**: l'id sta in `settings.homePage`, quindi è una sola. La sceglie il Master dal modulo di modifica (solo pagine normali, Pubbliche o Giocatori); `setHomePage` la porta alla radice, con le pagine annidate. L'albero la mette comunque in cima e fuori dalle cartelle (`HOME_ROW`), `moveTreeNode` non la sposta e `deletePage` non la elimina. `/wiki/<slug>` della home rimanda a `/`.
- **Profilo** in alto a destra: icona, nome e grado dell'utente; si apre un menu (un `<details>`, che funziona anche senza JavaScript) con Profilo, Amministrazione ed Esci. La pagina `/profile` raccoglie preferenze, icona (una delle icone delle pagine; senza scelta, la sagoma di una persona), nome visualizzato e password; `/preferences` rimanda lì. Dal menu, `/profile` e `/admin` si aprono in sovraimpressione sulla wiki (`PanelDialog`: un `<dialog>` con un iframe delle pagine vere, senza intestazione e barre; per questo `X-Frame-Options` è `SAMEORIGIN`). Nel popup le sezioni di Profilo, Campagna e Amministrazione (`Tabs`) sono una barra a sinistra alta quanto la finestra, invece delle linguette in alto. Gli indirizzi diretti restano pagine normali. Allo stesso modo si aprono i collegamenti tra le pagine (`[[…]]`): dentro il popup si naviga, e un tasto in alto a destra porta sulla schermata principale la pagina aperta in quel momento. Fino a 48rem i popup non si usano (`onPhone`): a tutto schermo non si distinguerebbero da una pagina, ma Indietro non li chiuderebbe.
- **Telefono**: fino a 48rem, e su ogni schermo col dito (`pointer: coarse`), il testo è a 16px: le variabili `--fs-*` cambiano in fondo ad `app.css`, e con esse tutta la scala. I campi che altrove sono piccoli usano `--fs-field`, che lì non scende sotto i 16px (sotto, Safari ingrandisce la pagina al tocco). L'intestazione è una riga ferma in cima, alta `--sticky-top`, con la ricerca dietro la lente; chi è fermo in cima sta sotto di lei. La scheda della pagina è una tabella tra due filetti, come quella di un mostro nel manuale. Gli elenchi sono righe invece di riquadri, Salva segue il pollice mentre si scrive, le immagini stanno a due per riga e le linguette di Amministrazione scorrono su una riga. Queste regole guardano lo spazio della pagina (`@container`), oppure lo schermo (`@media`) quando conta il dispositivo.

## 24. Mappe a esagoni

- **Pagina e dati**: il tipo `hexmap` ha la sua riga in `hex_maps` (orientamento, scala, set di tasselli, segnalino del gruppo, inizio della numerazione), gli esagoni in `hex_cells` e ciò che contengono in `hex_features`. La creano il Master (`canCreateKind`) e, come ogni pagina, la vede chi vede la pagina.
- **Coordinate** (`src/lib/hex.ts`, uguale nel server e nel browser): assiali (q, r), così vicini e distanze sono conti brevi e cambiare orientamento gira la mappa senza romperla. Il numero che si legge («0504») è colonna e riga «offset» (colonne sfalsate con i lati piatti, righe con le punte) contate da `origin_col`/`origin_row`. Finché nessun esagono è scoperto l'inizio è automatico, l'esagono più in alto a sinistra; alla prima scoperta si ferma (`freezeOrigin`), perché i giocatori hanno visto i numeri. Cambiando orientamento o con «Rinumera» si ricalcola. Una mappa arriva fino a 200 esagoni dall'origine in ogni direzione e ha al massimo 5000 esagoni.
- **Cosa sanno i giocatori**: ogni esagono è `hidden`, `glimpsed` o `explored`; ogni elemento è `players` o `master`. Al Master arriva tutto; agli altri (anche il Master nella vista giocatore) solo gli esagoni non nascosti, senza note, e gli elementi per i giocatori negli esagoni esplorati (`visibleCells`, `visibleFeatures`, `visibleParty` in `hexmaps.ts`). Un esagono nascosto non arriva per niente, neanche le sue coordinate: dal browser non si capisce quanto è grande la mappa. La numerazione automatica arriva solo al Master: agli altri quella ferma. Le stesse funzioni servono la pagina, «compare nella mappa» delle pagine collegate (`hexMapsForPage`), l'esportazione in Markdown, il pacchetto mondo e `/mcp`.
- **Modifiche**: dipingere, togliere, scoprire e spostare il gruppo passano da `POST /api/pages/<slug>/hexes` (solo il Master), un'operazione per più esagoni insieme; la mappa le mostra subito e si rimette in pari con la risposta, o ricarica se qualcosa va storto. Elementi e note passano dalle azioni della pagina (`hexFeature`, `deleteHexFeature`, `hexNote`). Un esagono con dentro elementi o il gruppo non si toglie, e neanche l'ultimo.
- **Vista** (`HexMapBoard.svelte`): ogni esagono è un pulsante ritagliato a esagono (`clip-path`) con dentro un piccolo SVG; nell'ordine del Tab ce n'è uno solo e le frecce portano all'esagono più vicino in quella direzione. Col mouse si dipinge trascinando (il lavoro lo fa `pointerdown`, il clic che segue si salta); col dito e da tastiera conta il clic. Quando la mappa cresce la vista si sposta con un esagono di riferimento, così sotto il puntatore resta lo stesso. Sotto c'è la legenda; «Elenco» è la stessa mappa in tabella. Nascosto (tratteggio), intravisto (bordo a puntini) ed elemento segreto (bordo viola tratteggiato) non si distinguono solo dal colore.
- **Set di tasselli** (`src/lib/hexTiles.ts`): per ogni terreno colore, colore del tratto e un motivo a tratto su 24 × 24, ripetuto nell'esagono. Il set incluso è «Tratto»; i plugin ne aggiungono con `hexTilesets` (vedi docs/plugin.md), controllati da `checkTileset`: id, colori `#rrggbb` e tracciati fatti solo di comandi e numeri, niente file SVG. Gli esagoni ricordano l'id del terreno: un terreno che il set non ha prende quello del set incluso, altrimenti grigio, bordo tratteggiato e nome. Un set che non c'è più (plugin spento) lascia la mappa col set incluso e il Master ne è avvisato.
- **Pacchetto mondo**: entrano con «Mappe». Senza segreti, come le vede un giocatore (solo esagoni scoperti, niente note, elementi per i giocatori negli esagoni esplorati); coi segreti, tutto. All'importazione gli elementi portano alle pagine col loro nuovo indirizzo. Nell'esportazione in Markdown gli esagoni sono un elenco in fondo alla pagina, uno per riga.
- **Non ancora**: fiumi e strade tra gli esagoni, aggiornamento in diretta per i giocatori (oggi vedono le scoperte ricaricando la pagina), immagini dei plugin come tasselli e immagini del Master al posto di un terreno.
