# Novita' di GoHighLevel, dal 1 settembre al 22 dicembre 2026

Cosa e' cambiato in GHL e cosa tocca la pipeline. Letto il 22/12/2026 dalle fonti ufficiali:

- changelog di prodotto, `https://ideas.gohighlevel.com/changelog`: 375 voci pubblicate dal 01/09, titoli letti tutti, testo letto per quelle che nominano workflow, trigger, API, campi, calendari e dashboard;
- changelog degli sviluppatori, `https://marketplace.gohighlevel.com/docs/Changelog/index.html`, dal 10/09 al 21/12;
- guida alla Workflows API, `https://help.leadconnectorhq.com/support/solutions/articles/155000009503`, e al server MCP, `.../155000009504`, entrambe modificate il 18/12.

**Livello di prova: annunciato.** Qui c'e' quello che GHL dichiara. Di provato da noi ci sono solo
il conteggio del catalogo e la prova della Workflows API (§1), tutti e due su `test-location`. Prima di collegare una voce al compilatore serve il ciclo di `INDEX.md`.

## 1. Esiste una Workflows API pubblica

E' la novita' che pesa di piu': fino a settembre l'API pubblica sapeva solo elencare i workflow, e
`POST /workflows/` rispondeva 404 (nostra prova del 22/09, `api/mappa-scrittura.md`). Gli endpoint
compaiono nel changelog degli sviluppatori il 19/10, l'annuncio e' del 28/10, e dal 18/12 si
accende da soli in Labs.

| Cosa | Richiesta | Scope |
|---|---|---|
| tipi di trigger e azioni, coi campi | `GET /workflows/step-types` | `workflows.readonly` |
| cercare per nome, stato, cartella, data | `POST /workflows/search` | `workflows.readonly` |
| leggere la definizione | `GET /workflows/{id}/definition` | `workflows.readonly` |
| validare senza salvare | `POST /workflows/definition/validate` | `workflows.write` |
| creare, sempre in draft | `POST /workflows/` | `workflows.write` |
| sostituire la definizione | `PUT /workflows/{id}/definition` | `workflows.write` |
| pubblicare o rimettere in draft | `PUT /workflows/{id}/status` | `workflows.publish` |
| cancellare | `DELETE /workflows/{id}` | `workflows.delete` |
| log e statistiche di esecuzione | `GET /workflows/{id}/logs`, `.../logs/aggregate` | `workflows.logs` |

Base `https://services.leadconnectorhq.com`, header `Version: v3`, `locationId` in query, token di
una Private Integration della location o OAuth.

Cosa dichiara la guida, e serve sapere prima di provarla:

- **E' spenta finche' non la si accende**: Settings > Labs > «Workflows API & MCP», per location. Da spenta risponde 403 `WORKFLOW_API_NOT_ENABLED_FOR_LOCATION`. Il cambio impiega fino a 15 minuti.
- **Un type sconosciuto e' un avviso, non un errore**: lo step viene salvato come nota e non fa niente. E' la stessa trappola del `200` che non prova, in un'altra forma: vanno letti anche i `warnings`.
- **Il `PUT` sostituisce tutto**: uno step assente dalla richiesta viene cancellato. Vuole la `version` letta (422 se vecchia) e il workflow in draft (409 se pubblicato).
- **Gli id degli step li assegna il server**: quelli inviati alla creazione vengono sostituiti.
- **Le validazioni vanno a stadi**: se uno fallisce, i successivi non girano. Dopo la correzione si rivalida.
- **Quote** per location: 30 letture e 10 scritture ogni 10 secondi; `validate` conta come scrittura.
- **I log contengono nomi ed email** dei contatti, risalgono a 60 giorni e coprono al massimo 30 giorni per richiesta.
- Cartella in creazione: `folderPath` o `folderName`, con `createFolderIfMissing` se manca.

Il server MCP (`https://services.leadconnectorhq.com/mcp/anthropic/v2`) espone le stesse operazioni
e si accende con lo stesso interruttore. Puo' pubblicare e cancellare, quindi non passa dalle
nostre guardie (`src/ghl/guard.mjs`).

### Provata su `test-location` il 22/12/2026

Un workflow con
trigger `contact_tag`, attesa, If/Else a due rami, SMS ed email, creato in draft, riletto da API
pubblica e canale interno, aggiornato, aperto nell'editor.

- **La forma nativa la costruisce GHL.** Si mandano step e archi; il server scrive i nodi `branch-yes` e `branch-no`, `parent`, `next` e `order`. Il trigger resta `active: false`, lo stato `draft`, la cartella e' quella di `folderPath`.
- **L'editor standard mostra tutto** senza `auto-save`. L'editor avanzato non e' stato guardato.
- **`version`**: una vecchia viene rifiutata con 422, e la risposta porta quella corrente.
- **`validate` blocca** SMS senza testo, attesa senza durata, pipeline inesistente e arco verso uno step che non c'e'.
- ⚠ **`validate` risponde `valid: true`** con un type di trigger o di azione inventato. Il difetto sta solo nei `warnings`: chi usa questa API deve fermarsi li'. Anche un attributo che lo schema non conosce («not persisted») e un tag che non esiste sono avvisi non bloccanti; il tag mancante non ha fermato la creazione.
- **If/Else**: `if: true`, `conditionName` e `operator` sono obbligatori, le condizioni stanno in `branches`. L'arco del ramo «altrimenti» si manda come `no` e torna come `default`.
- **Un id di ramo che non e' un UUID** viene sostituito nel documento interno, con un valore nuovo a ogni `PUT`. Con un UUID non e' stato provato.
- **Permessi**: `validate` e' passata con un token a cui `POST /workflows/` rispondeva 401 `not authorized for this scope`, benche' la guida chieda `workflows.write` per tutte e due. Un `valid: true` non dice che si potra' creare.

**Il core non usa questa API**: `implement` scrive dal canale interno, che e' provato.

## 2. Il catalogo del server e' cresciuto

Riletto da `test-location` il 22/12/2026 con `node bin/ghl.mjs mappa --client test-location` (sola lettura), contro l'11/09:

| | 11/09 | 22/12 |
|---|---|---|
| azioni dichiarate | 388 | **447** (446 type distinti) |
| di cui con definizione del server | 320 | 380 |
| di cui native, forma nel bundle | 68 | 67 |
| azioni che vogliono un account di terzi | 237 | 254 |
| trigger dichiarati | 208 | **269** (266 type distinti) |
| di cui con definizione del server | 158 | 221 |

Compaiono due volte `facebook_conversion_api` fra le azioni, `task_added`,
`task_due_date_reminder` e `user_log_in` fra i trigger.

Nessun type e' stato tolto. Sono entrati 58 type di azione e 59 di trigger:

- **Ticketing**: `ia_ticket_*` (crea, trova, aggiorna, assegna, nota, risposta email) e i trigger `it_ticket_*`.
- **Fedelta' e referral**: `loyalty_*`, `add_to_loyalty_campaign`, `adjust_loyalty_points`.
- **Opportunita' e record collegati**: `associate_records_to_opportunity`, `create_associated_record_of_opportunity`, `update_associated_record_of_opportunity`, e il trigger `relation_created` (Association Created).
- **Field service, eventi, ruoli di accesso**: `field_service_*`, `event_register_*`, `access_role_*`.
- **AI**: `invoke_managed_agents`, `workflow_ai_claude_action`, `workflow_ai_gemini_action`, `workflow_ai_email_parser`, `workflow_ai_generate_video`, `workflow_ai_analyze_video`.
- **App esterne**: Slack, Google Sheets, Google Tasks, YouTube, Pipedrive.
- **Altro**: `whatsapp_typing_indicator`, `cp_user_sign_up`, `leadgen_ecommerce_add_to_cart`, `leadgen_ecommerce_product_viewed`.

Quattro cose da non sbagliare:

- `add_task` adesso **esiste**, ma e' un'altra azione: vuole `workplace`, `list` e `status` delle bacheche ed e' nascosta dietro una chiave Labs (`capacita-location.json` non porta quella chiave: li' sembra usabile). Il task sul contatto resta `task-notification`.
- `send_sms` e' l'SMS dei workflow di aziende e oggetti personalizzati. Per i contatti resta `sms`.
- `facebook_conversion_api` da nativa e' passata a definizione del server (1.2), con `workflowsActionType: INTERNAL`. I campi che il compilatore scrive ci sono ancora tutti; che lo step si salvi ancora com'e' **non e' stato riprovato**.
- I type `lc_dnt_sdet_*` («DNT») sono prove interne di GHL: non si usano.

`router`, `loop` e `workflow_ai_generate_image` continuano a mancare dall'elenco del server pur
essendo nella UI: stanno in `soloBundle`. A/B Test non compare ne' li' ne' nell'elenco.

Nessuna voce nuova e' collegata al compilatore. L'elenco completo coi campi e' in
`azioni/capacita-location.json`.

## 3. Comportamenti cambiati, che contraddicono o completano le nostre schede

| Data | Cosa dichiara GHL | Cosa vuol dire per noi |
|---|---|---|
| 24/11 | Con `custom_date_reminder` su un campo data dell'**opportunita'** il workflow ha gia' l'opportunita': i suoi campi si usano senza `find_opportunity` | Il compilatore accetta per questo trigger solo un campo data del contatto. E' la strada piu' promettente per «N giorni prima» di una data custom dell'opportunita' (`azioni/attesa-a-data.md`) |
| 18/11 | Opportunita' e task entrano nei workflow **anche senza contatto** | Un trigger di opportunita' o task non garantisce piu' un contatto: gli step che lo richiedono non hanno i suoi dati |
| 20/11 | `Internal Notification` funziona senza contatto. Per email e SMS il destinatario «Assigned User» dipende dal contatto: se manca, **lo step viene saltato** e il workflow prosegue | Una notifica interna puo' non partire senza errore |
| 15/12 | Il destinatario di `Internal Notification` puo' essere dinamico: un campo Utente o un valore con un id utente | Alternativa agli id fissi di `setup.user_map` |
| 24/11 | I campi Date-Time del contatto accettano valori dinamici in Update Contact Field e Create Contact | Un'ancora di data si puo' calcolare nel workflow |
| 13/11 | `Split` ha tre modi: casuale, uniforme, pesato. Uniforme e pesato si bloccano dopo i primi ingressi | La nostra forma di `workflow_split` e' anteriore: i modi nuovi sono da catturare |
| 28/10 | Gli stati appuntamento sono personalizzabili, dentro sei gruppi: Pending, Active, Completed, No show, Cancelled, Invalid | Un cliente puo' avere stati che la nostra lista chiusa non conosce |
| 10/11 | Le risposte a bottoni e liste WhatsApp con valori personalizzati seguono il ramo giusto, prima finivano in Timeout | Corretto da GHL |
| 10/11 | I workflow inviano la versione corrente di template e snippet WhatsApp | Cambiare un template cambia i workflow gia' consegnati |
| 11/09 | La pubblicazione si ferma se ci sono errori di configurazione; il salvataggio invece passa anche con errori | Un draft salvato puo' non essere pubblicabile |
| 20/11 | Log di esecuzione e storico ingressi conservati 60 giorni, prima 30, con export CSV | Piu' tempo per diagnosticare dopo la consegna |
| 16/09 e 10/10 | Nuovi tipi di campo: URL, data e ora, solo ora, testo ricco, utente, immagini in radio e checkbox. Da ottobre anche in snapshot e API pubblica | Un inventario puo' restituire tipi che il compilatore non conosce |
| 27/10 | Un form puo' creare un'opportunita' senza contatto | Vale la riga del 18/11 |

## 4. Azioni e strumenti nuovi nel builder

- **Loop** (29/10): ripete un gruppo di azioni per ogni elemento di una lista o per un intervallo di numeri.
- **Router** (29/10): esegue **tutti** i rami che corrispondono, da sinistra a destra; If/Else si ferma al primo. Rami «Custom rules», «Always run», «Fallback».
- **A/B Test** (27/10): da 2 a 10 percorsi, con obiettivo e vincitore. E' distinto da Split.
- **Add Internal Comment** (14/10), **indicatore di scrittura WhatsApp** (10/11), **AI Analyze Video** e **AI Video Generation** (29/10), **AI Analyze Image** (07/09).
- **Association Created** (27/10, Labs): trigger quando due record vengono collegati.
- **Test a eventi** (27/10, Labs): prova un trigger o una sola azione con un evento reale. **Esegue davvero le azioni.**
- **AI Builder** configura gli step con form, pipeline, tag e utenti dell'account (27/10) e propone un test in chat (29/10). Riguarda la lane Ask AI: il test eseguito dalla chat e' reale.

## 5. API pubblica: cambi che possono rompere

| Data | Cosa | La nostra pipeline |
|---|---|---|
| 10/11 | `POST` e `PUT /opportunities/pipelines`: ogni fase vuole `name` e `position` | gia' cosi' in `src/setup/setup.mjs` |
| 10/11 | `contactId` di un'opportunita' puo' essere `null` in lettura; tolto lo stato `all` in scrittura | non presumere un contatto |
| 13/11 | `GET /opportunities/search` deprecato, sostituito da `POST /opportunities/search` | non usato in `src/` |
| 05/11 | `POST /contacts/search`: `pageLimit` massimo 500, `filters` tipizzato | non usato in `src/` |
| 30/11 | Il valore di un campo personalizzato del contatto puo' avere piu' tipi di prima | lettori tolleranti |
| 04/11 | Le rotte wallet sotto `/saas/` sono deprecate; arrivano `/wallet/balance`, `/wallet/transactions`, `/wallet/usage-*` | usiamo un altro canale (`api/wallet-ricarica.md`) |
| 05/11 | `/locations/{id}/permissions` tolto dalla v3, sostituito da `/features` | non usato in `src/` |
| 30/11 | I vecchi link agli allegati delle conversazioni valgono fino a questa data, poi serve un permesso | non usato |

Famiglie nuove: Ticketing (17/12), Events Management (03/12), Countdown Timer (06/10), corsi e
iscrizioni (24/09), azioni sulle campagne email (13/11), Managed Agents (18/11).

## 6. Scadenze WhatsApp

- **01/01/2027**: nuove tariffe Meta solo per India, Indonesia e Colombia. L'Italia non cambia.
- **13/10/2027**: i messaggi marketing non partono piu' dalla Cloud API, serve MM Lite. Servizio e utility restano.
- Dal 10/12 una location puo' collegare piu' account WhatsApp: «il numero WhatsApp» puo' non essere unico.

## Come si aggiorna questa pagina

1. Leggi i due changelog dalla data in cima a questa pagina.
2. Rileggi il catalogo: `node bin/ghl.mjs mappa --client test-location` (sola lettura, qualche minuto).
3. Aggiorna le tabelle, il conteggio in `azioni/capacita.md` e la data nel titolo.
