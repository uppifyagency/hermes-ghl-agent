# Le capacita' della location, mappate l'11/09/2026

> **Catalogo riletto il 22/12/2026: 447 azioni e 269 trigger**, nessun type tolto. Le voci entrate
> dopo l'11/09 stanno in `capacita-location.json` e sono riassunte in `../novita-ghl.md` §2. Verdetti
> e prove di questa pagina sono quelli di settembre: le voci nuove non sono state provate.

Cosa GHL sa fare su una location, con quale forma, e cosa di quella forma e' **provato
scrivendolo**. La mappa e' sull'account di test `test-location`; il referto completo
sta in `provate-live.json` e `governate-2026-09-11.md`.

## Il conto, e perche' non e' 75

| | quante | dove sta |
|---|---|---|
| azioni che il server dichiarava l'11/09 su questa location | **388** | `capacita-location.json` |
| di cui con definizione ufficiale del server (IATF) | 320 | `artifacts/test-location/capacita/actions/<type>.json` |
| di cui native, con forma dal bundle della UI | 68 | `registro-bundle.json`, `attributi-bundle.json` |
| trigger che il server dichiarava l'11/09 | **208** | `capacita-location.json` |
| di cui con definizione ufficiale | 158 | `artifacts/test-location/capacita/triggers/<type>.json` |
| azioni usabili **senza** un account OAuth di terzi | 151 | forme native/internal senza OAuth |
| forme visibili provate nella campagna 11/09 | **371** | `artifacts/test-location/azioni/referto.json` |
| azioni **scritte, salvate e rilette identiche** | **85** | `provate-live.json` |
| adapter/action families collegate al compilatore | **20** | `src/ghl/wf.mjs` + `src/compile/compile.mjs` |

Il "75" che questo progetto ha usato per mesi era il registro della **sidebar** —
quello che si vede aprendo il pannello azioni. Le azioni IATF (marketplace e
integrazioni interne di GHL) non sono in quel registro, e fra loro ci sono proprio le
tre che usiamo di piu': `task-notification`, `internal_update_opportunity`,
`internal-add-opportunity-owner`. Da qui il salto 75 → 388.

La campagna completa dell'11/09 ha provato le **371 forme visibili**: il risultato grezzo
è in `provate-live.json`, mentre il confine fra payload materializzato, adapter governato
e semantica ancora aperta è in `governate-2026-09-11.md`. La tabella storica sotto resta
utile per leggere le forme già mappate; non è l'elenco completo dell'ultima campagna.

Delle 388, **237 chiedono un account di terzi collegato** (Notion, Jira, Klaviyo,
ClickUp, Asana, Monday, Airtable, HubSpot, Calendly, Housecall Pro, Basecamp, Vapi,
Todoist, Linear, Apify, Browse AI, Mistral, OpenRouter, Manus, Fathom, Google
Forms/Slides/Tasks/Contacts, Typeform, Survey Monkey, Jotform, Cal.com). Non sono
"non provate": sono **non disponibili** finche' il cliente non collega l'account, e
si riconoscono da `additionalConfig.appId` nella definizione.

## Le tre fonti, e cosa vale ognuna

**1. Il server, per l'elenco e per le definizioni.** Due endpoint, entrambi
`backend.leadconnectorhq.com`, sessione admin:

```
GET /workflows-marketplace/assets/smartlist/{actions|triggers}?locationId=…
    l'elenco autoritativo per questa location: label UI + valore API (447 / 269 il 22/12/2026).

GET /workflows-marketplace/{actions|triggers}/published/{type}?locationId=…
    la definizione: `inputs` (campo, `fieldType`, `required`, `mappedTo`, `options`),
    `workflowsActionType` — e' il server a dire chi vuole `INTERNAL` sullo step —
    `branchesConfig`, e i due `dataTransformer` (il codice che GHL esegue sugli
    attributi prima di salvarli e dopo averli letti).
    Un'azione NATIVA risponde con il solo `traceId`: la sua forma non sta sul server.

GET /workflows-marketplace/location/{locationId}/assets?workflowTypes=default,contacts
    le stesse definizioni tutte insieme (2,4 MB): 314 azioni e 155 trigger in una
    chiamata. Utile per un archivio, meno per capire chi manca.
```

Comando: `node bin/ghl.mjs mappa --client test-location`.

**2. Il bundle della UI, per le 68 native.** `tools/bundle/estrai-azioni.mjs` estrae il
registro della sidebar (75 voci, 19 categorie) e i **validatori**: per ogni azione la
funzione che la UI chiama prima di salvare, con i campi obbligatori uno per uno.
`tools/bundle/estrai-attributi.mjs` estrae le **classi**: valori di partenza degli
attributi, enum dei campi a scelta, e i campi che `hasErrors` pretende (37 azioni).

Questa fonte ha chiuso la questione `assign_user`: i probe di aprile mandavano
`{ userId: 'probe-value' }` e lo rileggevano intatto, quindi l'azione risultava
"provata". La classe della UI dichiara sei campi, e nessuno si chiama `userId`.

**3. La scrittura vera, per la prova.** `node bin/ghl.mjs probe-azioni --client test-location`
scrive ogni azione su un workflow di scarto in draft, `PUT` → `auto-save` →
`commit-auto-save`, rilegge, confronta campo per campo e chiede il parere di
`validate-workflows`. Quando il server rifiuta, **legge l'errore e riprova**: i
messaggi nominano i campi che mancano ("User List is required.") e persino il tipo
atteso ("Timeout: Expected number, received string"), quindi il prober corregge invece
di sbattere otto volte sullo stesso muro.

## I cinque verdetti, e cosa vuol dire ognuno

| verdetto | quante | vuol dire |
|---|---|---|
| `piena` | 77 | payload con contenuto, salvato, riletto **identico**, `validate` ok |
| `piena-senza-campi` | 6 | l'azione non ha campi (`inputs: []`): `attributes: {}` **e'** la sua forma |
| `accettata-a-vuoto` | 15 | il server ha accettato un payload vuoto. Il type e l'involucro sono confermati, il **contenuto no**: non sono pronte |
| `rifiutata` | 55 | vedi le quattro cause qui sotto |
| — | — | La biforcazione (`router`) e' provata a parte: `node bin/ghl.mjs probe-albero --client <slug>` |

⚠ `accettata-a-vuoto` e' la trappola di sempre girata al contrario. `create_update_contact`
con `fields: []`, `internal_create_opportunity` con `{}`, `find_contact` vuota: 200, zero
differenze, documento materializzato. Contarle fra le pronte vorrebbe dire collegare al
compilatore un'azione di cui non sappiamo niente.

### Le quattro cause dei 55 rifiuti

| causa | quante | e' un buco nostro? |
|---|---|---|
| `asset-della-location-assente` | 34 | **No.** Chiedono un template WhatsApp, un listino Stripe, un gruppo Communities, un'offerta membership, un modulo, un custom value: cose che questa location non ha. Sul cliente giusto passano — e sono righe di `manual_checklist`, non lavoro di compilatore |
| `forma-del-valore` | 10 | Si'. Un enum o una forma annidata che non conosciamo (`review_request` vuole un `Review Type`, `datetime_formatter` un `Action` da un insieme chiuso, `add_to_workflow` vuole `workflow_id` **stringa** dove `remove_from_workflow` vuole una lista) |
| `campo-obbligatorio-ignoto` | 9 | Si'. Il server nomina il campo e non sappiamo il valore: `drip` vuole un `Interval` oggetto, `slack_message` tre oggetti, `voicemail` un `Attachment` oggetto |
| `struttura-ad-albero` | 2 | Risolto altrove: `if_else` (legacy) e `goto` vogliono un nodo di destinazione, cioe' il documento, non lo step. La forma ad albero e' provata — vedi sotto |

## Le forme provate che valgono di piu'

Ognuna e' stata scritta su questo account, riletta identica, e `validate-workflows` ha
detto "successful". Le date sono del 10/09/2026.

### Il task, con l'assegnatario (era il buco piu' costoso)

```jsonc
// step
{ "type": "task-notification", "workflowsActionType": "INTERNAL",
  "attributes": {
    "title": "Richiamare {{contact.name}}",
    "body": "<p>…</p>",
    "assignedTo": "<USER ID>",     // id, non nome: col nome → "Referenced asset(s) missing: User 'Piero t'"
    "dueDate": "1440",             // MINUTI, come STRINGA. 1440 numero → "Due Date is invalid"
    "type": "task_notification"    // con l'underscore, dentro attributes. Lo mette la UI; opzionale
  } }
```

⚠ **Senza `dueDate` il workflow non si pubblica dall'editor.** Il server salva e
`validate-workflows` risponde `valid: true`, ma l'interruttore Publish si ferma con «Workflow can't
be published yet, 1 issue needs to be resolved» e lo stato resta `draft`. Provato su `test-location` il
22/12/2026 con due workflow uguali tranne la scadenza: quello con `dueDate: "1440"` si e'
pubblicato. Non e' provato cosa succede pubblicando in blocco dalla lista o via API.
Se lo spec non da' `dueDateMinuti`, il compilatore mette 1440 e la consegna lo elenca fra gli avvisi.
Vale solo per il compilatore: un task creato da Ask AI puo' restare senza scadenza, e oggi nessuno lo segnala.

`assignedTo` invece il server lo **valida**: un id inventato viene
rifiutato. Quindi un task assegnato male non passa; un task **non assegnato** passa, e
non compare a nessuno — ed e' quello che e' successo a 36 task consegnati (30 Acme Sailing,
6 Bluebird-movers), perche' gli spec portavano `assignTo` e `A.task` buttava il campo.

### `assign_user`: l'assegnatario del contatto, e la rotazione

```jsonc
{ "type": "assign_user",
  "attributes": {
    "type": "assign_user",
    "user_list": ["<USER ID>", "<USER ID>"],
    "only_unassigned_contact": false,
    "traffic_split": "equally",              // oppure "unevenly"; nient'altro
    "traffic_weightage": { "<id>": 1, "<id>": 2 },
    "traffic_index":     [{ "id": "<id>", "indexes": [1] }, { "id": "<id>", "indexes": [2,3] }],
    "total_index": 3
  } }
```

La **rotazione fra commerciali** e' qui dentro, non in `workflow_split`: i pesi si
normalizzano sul minimo e ogni utente prende tanti indici quanto il suo peso. L'ha
scritto `A.assignContact` con la stessa aritmetica della UI (`setTrafficIndex`).

### `workflow_goal`: l'obiettivo di uscita

```jsonc
{ "type": "workflow_goal",
  "attributes": {
    "action": "exit",                        // continue | wait | exit
    "op": "and",                             // ALLA RADICE: senza, "Op is required."
    "segments": [{ "id": "<uuid>", "op": "and",
      "conditions": [{ "id": "<uuid>", "op": "and",
        "goal_condition": "add_contact_tag", // 12 valori, vedi sotto
        "extras": { "tags": ["<tag>"] } }] }] } }
```

I 12 valori di `goal_condition`: `email_event`, `link_click`, `add_contact_tag`,
`remove_contact_tag`, `appointment_status`, `payment_received`, `form_submission`,
`document_status`, `invoice_paid`, `review_request_clicked`, `user_replied`,
`task_status`.

⚠ Non e' la forma dei probe di aprile. Quella usava
`conditionType`/`conditionSubType`/`conditionOperator` — che e' la forma delle
condizioni di **`if_else`**, non del goal — e oggi il server la rifiuta.

### La biforcazione: `router`, non `if_else`

Il pezzo che `da-collegare.md` metteva davanti a tutte le azioni, e che era una
proprieta' del **documento**, non di uno step. Tre nodi per una condizione:

```jsonc
// 1. il nodo condizione
{ "type": "router", "cat": "conditions", "nodeType": "condition-node",
  "attributes": { "version": 1, "conditionName": "…", "operator": "and",
    "noneBranchName": "…",
    "branches": [ { "id": "<idRamo>", "name": "Si", "branchType": "custom", "operator": "and",
      "segments": [{ "id": "<uuid>", "operator": "and", "conditions": [
        { "id": "<uuid>", "operator": "and", "conditionType": "contact_detail",
          "conditionSubType": "tags", "conditionOperator": "index-of-true",
          "conditionValue": ["<tag>"] }] }] } ] },
  "next": ["<idRamoA>", "<idRamoB>"] }                 // next e' un ARRAY

// 2. un nodo ramo per ramo — l'id e' lo stesso della voce in branches
{ "type": "router", "cat": "conditions", "nodeType": "branch-yes",
  "attributes": { "routerBranch": true },
  "parent": "<idCondizione>", "parentKey": "<idCondizione>",
  "sibling": ["<idAltroRamo>"], "next": "<idPrimoPasso>" }

// 3. i passi del ramo: catena normale, parentKey sul nodo ramo
```

Quattro rifiuti, quattro lezioni: senza `nodeType` → *"If/else node is missing
nodeType"*; `nodeType: "branch-no"` → *"Invalid nodeType"* (su `router` anche il ramo
di scarto e' `branch-yes`); `version` diverso da **1** → *"Version has an invalid
value"*; `branchType: "none"` → rifiutato (il ramo altrimenti si scrive come ramo
normale con la condizione rovesciata).

`chain()` in `src/ghl/wf.mjs` lo costruisce da un passo con `rami`, e
`scripts/probe-albero.mjs` lo riscrive e lo ricontrolla a comando.

**Prova visuale fatta, 10/09/2026.** Il canvas disegna il nodo condizione «Ha
risposto?» con i due rami affiancati, ognuno col suo SMS e il suo END, e il pulsante
«Add branch» accanto. Lo stato in alto e' «Saved / Draft». Come si e' aperto l'editor
senza un browser loggato: `docs/autenticazione.md`, sezione sui cookie.

### E la prova visuale ha trovato quello che tre livelli non vedevano

I due rami mostrano sottotitoli diversi:

| ramo | sottotitolo sul canvas | operatore mandato |
|---|---|---|
| Si | `If "Tags" includes "acquisto-non-com…"` | `index-of-true` |
| No | `If "Tags" not-index-of-true "acquisto…"` | `not-index-of-true` |

Il secondo e' la **stringa grezza**: la UI non ha un'etichetta per un operatore che non
esiste, quindi stampa il valore. `not-index-of-true` era il nostro errore (il vero e'
`index-of-false`), ed era passato attraverso 200, zero differenze,
`validate-workflows` "successful" e una rilettura identica.

Riscritto l'albero con `index-of-false`, il canvas mostra **`If "Tags" does not
include "acquisto-…"`** — l'etichetta umana, simmetrica a «includes» dell'altro ramo.
Due screenshot a confronto in `artifacts/<cliente>/screenshots/`:
`albero-operatore-inventato.png` e `albero-operatore-corretto.png`.

Su questa API un operatore inesistente non produce nessun errore (200, zero differenze,
validatore d'accordo). Quel giorno la sola traccia e' stata una frase che sul canvas si
leggeva come codice invece che come inglese. (La UI risponde in `en-US` anche con `locale: it` in localStorage:
l'etichetta da cercare e' quella inglese.)

### Cosa si puo' mettere dentro un ramo, e cosa no

Provato il 10/09/2026, un caso per volta:

| dentro un ramo | esito |
|---|---|
| `wait` | ✓ |
| un altro `router` **annidato** | ✓ (9 step riletti) |
| tre o piu' rami sullo stesso nodo | ✓ |
| `workflow_goal` | ✗ *«Router structure is invalid: Step "g" (workflow_goal) is not allowed inside a Router branch — Router branches must be straight-line (V1)»* |
| `goto` | ✗ stesso messaggio (*«remove Go To and Goal steps»*) |

**Conseguenza strutturale**: `goal` e `router` non convivono in un workflow. Il goal va
in coda (chi raggiunge la condizione salta li' e finisce la sequenza), il router deve
essere l'ultimo passo della sua catena perche' i rami non si richiudono. Se il documento
chiede entrambi — «se non ha risposto sollecitalo, e comunque smetti quando risponde» —
servono due workflow legati da un tag. Il compilatore ferma il caso illegale in
compilazione, nominando il passo dello spec.

### ⚠ Gli operatori delle condizioni: il valore che non esiste e nessuno vede

Il primo albero scritto da questo progetto usava `conditionOperator: 'not-index-of-true'`
per dire «non ha il tag». Quell'operatore **non esiste**: il vero e' `index-of-false`. Il
server ha accettato, ha riletto il valore intatto, `validate-workflows` ha detto valido, e
`probe-albero` e' passato verde — su una condizione che non sarebbe mai scattata, cioe' su
un ramo che manda tutti dall'altra parte in silenzio.

E' la trappola dell'API di scrittura nel posto piu' pericoloso, e l'unico rimedio e'
l'insieme chiuso: `condizioni-bundle.json`, estratto dal codice della UI
(`tools/bundle/estrai-condizioni.mjs`), ha gli operatori ammessi per ognuno dei 21 tipi di
valore e i 143 tipi di condizione con i loro sottotipi. Su `tags` gli operatori sono due:

| tipo di valore | operatori ammessi |
|---|---|
| `tags` | `index-of-true`, `index-of-false` |
| `multiselect` | `index-of-true`, `index-of-false`, `has_value`, `has_no_value` |
| `string` | `==`, `!=`, `contain`, `notContain`, `is-any-of`, `is-none-of`, `has_value`, `has_no_value` |
| `numerical` | `==`, `!=`, `>`, `>=`, `<`, `<=`, `between`, `has_value`, `has_no_value` |
| `date` | `==`, `!=`, `>`, `>=`, `<`, `<=`, `has_value`, `has_no_value` |
| `select` / `radio` | `==`, `!=`, `has_value`, `has_no_value` |
| `yes_no` | `==`, `!=` |

`condizioneTag(tag, { negato: true })` in `wf.mjs` e' il modo di non scriverli a mano.

### Altre forme confermate, in breve

| azione | la cosa che non si indovinava |
|---|---|
| `update_appointment_status` | vuole **`category`** oltre a `status_type`. Enum completo: `new`, `confirmed`, `cancelled`, `showed`, `noshow`, `invalid` (e per `rental_booking`: `unconfirmed`, `booked`, `active`, `completed`, `cancelled`). Ad aprile solo `showed` era confermato |
| `dnd_contact` | `dnd_contact: "enable"`; con `enable_specific`/`disable_specific` serve `specific_channels` non vuoto |
| `edit_conversation` | `read` e `archive` sono **booleani**, non le stringhe `"true"`/`"false"` dell'enum della definizione |
| `contact_engagement_score` | `operator` e' `Add`/`Subtract` con la maiuscola |
| `find_opportunity` | `sorting`: `latest` \| `earliest`, e ha `branchesConfig`: ramifica su trovato/non trovato |
| `update_custom_value` | vuole l'**id** del custom value; su questa location non ce n'e' nessuno, quindi non e' provabile qui |
| `add_to_workflow` | `workflow_id` **stringa**; `remove_from_workflow` invece vuole una **lista** |

## Cosa collegare, e in che ordine

L'ordine di `da-collegare.md` era giusto nel merito e sbagliato nel costo: quattro delle
nove voci sono ora forme provate, e la struttura ad albero — che era il muro davanti a
tutto — e' scritta.

1. **Fatto il 10/09/2026**: `A.task` con `assignedTo`; `A.assignContact` con la
   rotazione; `chain()` ad albero; `condizioneTag()`; `case 'goal'` e `case 'if_else'`
   nel compilatore con i loro `REQUISITI` e tre fixture degeneri;
   `controllaCatena()` che verifica un **grafo** invece di una lista (e che ha trovato
   due difetti nostri: il `parentKey` del nodo condizione in mezzo a una sequenza, e
   gli id dei segmenti generati due volte); `run.mjs` che conta gli step **scritti**
   invece dei passi dello spec. Provato per intero: `plan` → `apply` → `review`,
   2/2 workflow conformi, di cui uno con la biforcazione a 7 step.
2. `update_contact_field`, `update_appointment_status` (con `category`),
   `remove_opportunity`, `find_opportunity`, `dnd_contact`: forme provate, costo basso.
3. `review_request` e le altre 9 della causa `forma-del-valore`: serve una cattura
   dalla UI o un giro di prove sull'insieme chiuso dei loro enum.
4. I trigger: 269 dichiarati, 21 provati al 22/12/2026 (`../trigger/confermati.md`). E' la meta'
   del problema meno coperta — un'azione senza il suo trigger serve a meta'.

## La tabella completa

La tabella seguente conserva la vista curata delle **153 forme della campagna precedente**.
Per la campagna completa dell'11/09 — 371 forme visibili — usare il referto
`provate-live.json` e la sintesi `governate-2026-09-11.md`; non sommare questa tabella ai
nuovi conteggi.

| type | nome UI | sezione | involucro | prova | causa del rifiuto | collegata |
|---|---|---|---|---|---|---|
| `add_associated_records_to_workflow` | Add associated records to workflow | Associations | INTERNAL | piena |  |  |
| `add_contact_tag` | Add Contact Tag | contact | — | piena |  | si |
| `add_contact_tag_tool` | Add Contact Tag | contact | INTERNAL | piena |  |  |
| `add_notes` | Add to Notes | contact | — | piena |  | si |
| `am-add-lead` | Add Leads under an Affiliate | affiliate | INTERNAL | piena |  |  |
| `assign_to_user_tool` | Assign To User | contact | INTERNAL | piena |  |  |
| `assign_user` | Assign to User | contact | — | piena |  | si |
| `bulk_email_verification` | Public Bulk Email Verification | Email ISV Public Edge | INTERNAL | piena |  |  |
| `calendars_create_appointment_note` | Create Appointment Note | appointments | INTERNAL | piena |  |  |
| `calendars_generate_one_time_booking_link` | Generate One Time Booking Link | appointments | INTERNAL | piena |  | si |
| `chatgpt` | GPT powered by OpenAI | external_ai_models | — | piena |  |  |
| `clear_fields_of_company_or_associated_contact` | Clear Fields of Company or Associated Contact | Company | INTERNAL | piena |  |  |
| `co_find_company_record` | Find Company | Company | INTERNAL | piena |  |  |
| `contact_engagement_score` | Modify Contact Engagement Score | contact | INTERNAL | piena |  | si |
| `conversationai_ai_message` | AI Message | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_ai_splitter` | AI Splitter | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_book_appointment` | Book Appointment | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_continue` | Continue Conversation | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_custom_message` | Custom Message | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_end` | End Conversation | Conversation AI | INTERNAL | piena |  |  |
| `conversationai_objective` | AI Capture Information | Conversation AI | INTERNAL | piena |  |  |
| `create_company_or_associated_contact` | Create Company Or Associated Contact | Company | INTERNAL | piena |  |  |
| `create_opportunity` | Create Update Opportunity | opportunity | — | piena |  | si |
| `custom_code` | Custom Code | internal | — | piena |  | si |
| `custom-push-notification` | Smart Push Notification | Communities | INTERNAL | piena |  |  |
| `dnd_contact` | Set Contact DND | contact | — | piena |  | si |
| `edit_conversation` | Edit Conversation | contact | INTERNAL | piena |  |  |
| `email` | Send Email | communication | — | piena |  | si |
| `event_start_date` | Set Event Start Date | internal | — | piena |  |  |
| `facebook_conversion_api` | Facebook Conversion API | marketing | — | piena |  |  |
| `find_object_record` | Find Object Record | customObjects | INTERNAL | piena |  |  |
| `find_opportunity` | Find Opportunity | opportunity | INTERNAL | piena |  |  |
| `gmb` | GMB Messaging | communication | — | piena |  |  |
| `google_adword` | Add to Google Adwords | marketing | — | piena |  |  |
| `ig_interactive_messenger` | Instagram Interactive Messenger | communication | — | piena |  |  |
| `instagram-dm` | Instagram DM | communication | — | piena |  |  |
| `internal_comment_action` | Add Internal Comments | communication | INTERNAL | piena |  |  |
| `internal_notification` | Send Internal Notification | communication | — | piena |  | si |
| `internal_update_opportunity` | Update opportunity | opportunity | INTERNAL | piena |  | si |
| `internal-add-contact-followers` | Add Contact Followers | contact | INTERNAL | piena |  |  |
| `internal-add-opportunities-followers` | Add Follower(s) to Opportunity | opportunity | INTERNAL | piena |  |  |
| `internal-add-opportunity-owner` | Add Owner to Opportunity | opportunity | INTERNAL | piena |  | si |
| `internal-remove-contact-followers` | Remove Contact Followers | contact | INTERNAL | piena |  |  |
| `internal-remove-opportunities-followers` | Remove Follower(s) from Opportunity | opportunity | INTERNAL | piena |  |  |
| `ivr_connect_call` | Connect to call | ivr | — | piena |  |  |
| `ivr_gather` | Gather Input on Call | ivr | — | piena |  |  |
| `ivr_hangup` | End Call | ivr | — | piena |  |  |
| `kb_search` | Knowledge Base Search | internal | INTERNAL | piena |  |  |
| `lc_merge_contact` | Merge Contact | contact | INTERNAL | piena |  |  |
| `live_chat_response` | Send Live Chat Message | communication | INTERNAL | piena |  |  |
| `log-external-call` | Log External Call | communication | INTERNAL | piena |  |  |
| `math_operation` | Math Operation | internal | — | piena |  |  |
| `membership_course_grant_access` | Grant course access | membership | INTERNAL | piena |  |  |
| `membership_default_course_revoke` | Revoke course access | membership | INTERNAL | piena |  |  |
| `remove_associated_records_from_workflow` | Remove Associated Records From Workflow | Associations | INTERNAL | piena |  |  |
| `remove_contact_tag` | Remove Contact Tag | contact | — | piena |  | si |
| `remove_contact_tag_tool` | Remove Contact Tags | contact | INTERNAL | piena |  |  |
| `remove_opportunity` | Remove Opportunity | opportunity | — | piena |  |  |
| `respond_on_comment` | Reply In Comments | communication | — | piena |  |  |
| `send_messenger_optin` | Send opt-in Message | communication | INTERNAL | piena |  |  |
| `sms` | Send SMS | communication | — | piena |  | si |
| `task-notification` | Add Task | contact | INTERNAL | piena |  | si |
| `tiktok-dm` | TikTok Interactive Messenger | communication | INTERNAL | piena |  |  |
| `update_appointment_status` | Update Appointment Status | appointments | — | piena |  |  |
| `update_company_or_associated_contact` | Update Company Or Associated Contact | Company | INTERNAL | piena |  |  |
| `update_contact_field` | Update Contact Field | contact | — | piena |  | si |
| `update_inventory` | Update Inventory | payment | INTERNAL | piena |  |  |
| `wait` | Wait | internal | — | piena |  | si |
| `webhook` | Webhook | send_data | — | piena |  | si |
| `workflow_ai_analyze_image` | AI Analyze Image | AI Actions | INTERNAL | piena |  |  |
| `workflow_ai_decision_maker` | AI Decision Maker | AI Actions | INTERNAL | piena |  |  |
| `workflow_ai_extract_data` | AI Extract Data | AI Actions | INTERNAL | piena |  |  |
| `workflow_ai_intent_detection` | AI Intent Detection | AI Actions | INTERNAL | piena |  |  |
| `workflow_ai_summarize_text` | AI Summarize | AI Actions | INTERNAL | piena |  |  |
| `workflow_ai_translate_content` | AI Translate | AI Actions | INTERNAL | piena |  |  |
| `workflow_goal` | Goal Event | internal | — | piena |  | si |
| `workflow_split` | Split | internal | — | piena |  |  |
| `clear_associated_company_fields` | Clear Associated Company Fields | Company | INTERNAL | piena (senza campi) |  |  |
| `contact_email_verification` | Email Verification | contact | INTERNAL | piena (senza campi) |  |  |
| `create_and_associate_company` | Create And Associate Company | Company | INTERNAL | piena (senza campi) |  |  |
| `internal-delete-contact` | Delete Contact | contact | INTERNAL | piena (senza campi) |  |  |
| `internal-remove-opportunity-owner` | Remove Owner from Opportunity | opportunity | INTERNAL | piena (senza campi) |  |  |
| `update_associated_company` | Update Company | Company | INTERNAL | piena (senza campi) |  |  |
| `add_to_affiliate_manager` | Add to Affiliate Manager | affiliate | — | a vuoto |  |  |
| `associate_records` | Associate Records | Associations | INTERNAL | a vuoto |  |  |
| `call` | Call | communication | — | a vuoto |  |  |
| `create_update_contact` | Create Contact | contact | — | a vuoto |  |  |
| `find_contact` | Find Contact | contact | — | a vuoto |  |  |
| `generate_marketing_audit_report` | Generate Marketing Audit Report | marketing | INTERNAL | a vuoto |  |  |
| `internal_create_opportunity` | Create Opportunity | opportunity | INTERNAL | a vuoto |  |  |
| `ivr_collect_voicemail` | Record Voicemail | ivr | — | a vuoto |  |  |
| `manual-call` | Manual Call | communication | — | a vuoto |  |  |
| `manual-sms` | Manual SMS | communication | — | a vuoto |  |  |
| `rcs_interactive_message` | RCS Interactive Message | communication | INTERNAL | a vuoto |  |  |
| `remove_assigned_user` | Remove Assigned User | contact | — | a vuoto |  |  |
| `send_to_eliza` | Send to Eliza Agent Platform | eliza | — | a vuoto |  |  |
| `voice_ai_outbound_call` | Voice AI Outbound Call | Voice AI | INTERNAL | a vuoto |  |  |
| `whatsapp_interactive_messages` | WhatsApp Interactive Message | communication | INTERNAL | a vuoto |  |  |
| `add_appointment_booking_ai_bot` | AI Appointment Booking Bot | eliza | — | rifiutata | campo-obbligatorio-ignoto |  |
| `add_to_affiliate_campaign` | Add to Affiliate Campaign | affiliate | — | rifiutata | campo-obbligatorio-ignoto |  |
| `add_to_workflow` | Add to Workflow | internal | — | rifiutata | forma-del-valore |  |
| `agent_studio_execution` | Invoke Agent in Agent Studio | Agent Studio | INTERNAL | rifiutata | asset-della-location-assente |  |
| `am-add-manual-commission` | Add manual sales for an Affiliate | affiliate | INTERNAL | rifiutata | asset-della-location-assente |  |
| `appointment_booking` | Book Appointment | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `appointment_booking_conversation_ai` | Appointment Booking Conversation AI Bot | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `array_functions` | Array Functions | internal | — | rifiutata | forma-del-valore |  |
| `conversation_ai` | Conversation AI | communication | — | rifiutata | campo-obbligatorio-ignoto |  |
| `conversationai_services_booking` | Services Booking | Conversation AI | INTERNAL | rifiutata | asset-della-location-assente |  |
| `conversationai_transfer_bot` | Transfer Bot | Conversation AI | INTERNAL | rifiutata | asset-della-location-assente |  |
| `copy_contact_to_subaccount` | Copy Contact | contact | — | rifiutata | asset-della-location-assente |  |
| `create_recurring_invoice` | Send Recurring Invoice | payment | INTERNAL | rifiutata | asset-della-location-assente |  |
| `custom_webhook` | Custom Webhook | send_data | — | rifiutata | forma-del-valore |  |
| `datetime_formatter` | Date/Time Formatter | internal | — | rifiutata | forma-del-valore |  |
| `drip` | Drip | internal | — | rifiutata | campo-obbligatorio-ignoto |  |
| `facebook_add_to_custom_audience` | Facebook Add to Custom Audience | marketing | — | rifiutata | asset-della-location-assente |  |
| `facebook_remove_from_custom_audience` | Facebook Remove from Custom Audience | marketing | — | rifiutata | asset-della-location-assente |  |
| `fb_interactive_messenger` | Facebook Interactive Messenger | communication | — | rifiutata | asset-della-location-assente |  |
| `google_analytics` | Add to Google Analytics | marketing | — | rifiutata | forma-del-valore |  |
| `google_sheets` | Google Sheets | send_data | — | rifiutata | forma-del-valore |  |
| `goto` | Go To | internal | — | rifiutata | struttura-ad-albero |  |
| `grant_user_group_gamification_points` | Grant Community Group Leaderboard Points | Communities | INTERNAL | rifiutata | asset-della-location-assente |  |
| `grant-group-access` | Grant Group Access | Communities | INTERNAL | rifiutata | asset-della-location-assente |  |
| `grant-private-channel-access` | Grant Private Channel Access | Communities | INTERNAL | rifiutata | asset-della-location-assente |  |
| `if_else` | If Else | internal | — | rifiutata | struttura-ad-albero |  |
| `issue_badge_workflow` | Issue badge | certificates | INTERNAL | rifiutata | asset-della-location-assente |  |
| `issue_certificates_workflow` | Issue certificate | certificates | INTERNAL | rifiutata | asset-della-location-assente |  |
| `ivr_say` | Say/Play Message | ivr | — | rifiutata | forma-del-valore |  |
| `membership_grant_offer` | Course Grant Offer | membership | — | rifiutata | asset-della-location-assente |  |
| `membership_revoke_offer` | Course Revoke Offer | membership | — | rifiutata | asset-della-location-assente |  |
| `messenger` | Messenger | communication | — | rifiutata | asset-della-location-assente |  |
| `number_formatter` | Number Formatter | internal | — | rifiutata | forma-del-valore |  |
| `payments_create_estimate` | Send Estimate | payment | INTERNAL | rifiutata | asset-della-location-assente |  |
| `payments_create_invoice` | Send Invoice | payment | INTERNAL | rifiutata | asset-della-location-assente |  |
| `proposals_estimates_send_document` | Send Documents & Contracts | payment | INTERNAL | rifiutata | asset-della-location-assente |  |
| `remove_from_affiliate_campaign` | Remove from Affiliate Campaign | affiliate | — | rifiutata | campo-obbligatorio-ignoto |  |
| `remove_from_workflow` | Remove from Workflow | internal | — | rifiutata | asset-della-location-assente | si |
| `review_request` | Send Review Request | communication | — | rifiutata | forma-del-valore |  |
| `revoke-group-access` | Revoke Group Access | Communities | INTERNAL | rifiutata | asset-della-location-assente |  |
| `revoke-private-channel-access` | Revoke Private Channel Access | Communities | INTERNAL | rifiutata | asset-della-location-assente |  |
| `send_rcs` | Send RCS | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `send_whatsapp_flow` | WhatsApp: Send Flows | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `send_whatsapp_message` | WhatsApp | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `slack_message` | Slack | communication | — | rifiutata | campo-obbligatorio-ignoto |  |
| `stripe_one_time_charge` | Stripe One Time Charge | payment | — | rifiutata | campo-obbligatorio-ignoto |  |
| `test_compilation` | test compilation | Staging Test | INTERNAL | rifiutata | asset-della-location-assente |  |
| `text_formatter` | Text Formatter | internal | — | rifiutata | forma-del-valore |  |
| `update_affiliate` | Update Affiliate | affiliate | — | rifiutata | campo-obbligatorio-ignoto |  |
| `update_conversation_ai_status` | Update Conversation AI Bot and Status | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `update_custom_value` | Update Custom Value | internal | — | rifiutata | asset-della-location-assente |  |
| `voicemail` | Voicemail | communication | — | rifiutata | campo-obbligatorio-ignoto |  |
| `whatsapp_24h_window` | WhatsApp: Customer Service Window Check | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `whatsapp_media` | WhatsApp Media | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
| `whatsapp_v2` | WhatsApp V2 | communication | INTERNAL | rifiutata | asset-della-location-assente |  |
