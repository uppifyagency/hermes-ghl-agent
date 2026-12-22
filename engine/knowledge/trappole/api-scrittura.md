# Trappole dell'API di scrittura, tutte pagate sul campo

Ognuna risponde `200` o passa la validazione superficiale, e rompe qualcosa in silenzio
piu' a valle. Stava in `AGENTS.md` fino al 12/09/2026: e' materiale di riferimento, si
legge quando serve, non a ogni chiamata al modello.

Il ciclo di salvataggio e la rilettura stanno in `../endpoint/salvataggio.md`; i verdetti
che si sono rivelati falsi in `verdetti-sbagliati.md`.

## Trappole dell'API di scrittura, tutte pagate sul campo

Ognuna risponde `200` o passa la validazione superficiale, e rompe qualcosa in silenzio
piu' a valle:

| Sintomo | Causa reale |
|---|---|
| Workflow creato **senza nome** | Il `POST /workflow/{loc}` ignora `name`. Va impostato con un `PUT` subito dopo. |
| Il nome **spariva** dopo il salvataggio | Il `PUT` e' un *replace*, non una patch: omettere `name` lo cancella. Senza nome `findWorkflow` non trova nulla, l'idempotenza salta e la run seguente duplica tutto. |
| Trigger creato ma **orfano** (lettura vuota) | Il campo che lega il trigger al workflow e' **`workflowId`** camelCase. Con `workflow_id`, che e' come appare in **lettura**, il `POST` risponde `200` e il trigger non scattera' mai. |
| `ASSET_USER_NOT_FOUND` su un utente esistente | `internal-add-opportunity-owner` vuole l'**id** utente. Il workflow catturato dalla UI conteneva il nome, ma era `active: false`: dato mai validato dal server. |
| Un campo dell'opportunita' **torna vuoto** dopo due azioni di fila | Due `internal_update_opportunity` ravvicinate sulla stessa scheda possono annullarsi. Visto il 22/12/2026 su test-location: con tre azioni in fila la campagna c'era e il mezzo, scritto prima, no (2 campi persi su 6 schede). Scrivere tutti i campi in una sola azione: `update_opportunity_field` con `fields: [{field, value}]`. |
| `create_opportunity` rifiutato | Servono anche `opportunity_source` (non `source`), `monetary_value` e `fields: []`. |
| `custom_code` rifiutato | Serve `language`. |
| `add_notes` rifiutato | L'attributo e' `html`, non `body`. |
| `Next is invalid` | L'ultimo step della catena deve **omettere** `next`, non metterlo a `null`. |
| `action has a corrupted type` | Manca `workflowsActionType: 'INTERNAL'` sullo step, **fuori** da `attributes`. Il messaggio si legge come "questo type non esiste" ed e' cosi' che un difetto del nostro payload e' diventato una riga di documentazione. |
| Campi opportunity invisibili | `GET /locations/{id}/customFields` va chiamato con **`?model=all`**: senza, torna solo i campi contact e il setup li ricrea a ogni giro. |
| **Creazione** di un campo `CHECKBOX` / `SINGLE_OPTIONS` rifiutata | Il campo nasce con un array `options` non vuoto. Riguarda solo la creazione (`setup`). |
| `update_contact_field` su `CHECKBOX` / `SINGLE_OPTIONS` rifiutato da `validate-workflows` ("The accepted value shape is decided by type") | Il **valore** nel workflow e' una stringa, una sola opzione, non un array. Prova del 04/10/2026 in `../azioni/confermate.md`. |
| Una riga di `workflow/{loc}/list` che da' 404 su `GET /workflow/{loc}/{id}` | e' una **cartella**: le righe portano `type: "workflow"` o `type: "directory"`. `listWorkflows()` filtra le seconde dal 09/09/2026. |

**Lezione generale:** su questa API una cattura dal vivo non e' una prova. I workflow
generati dall'AI builder contengono dati che il server non ha mai validato.

## Altre trappole gia' pagate

- Le azioni WhatsApp esistono (`whatsapp_v2`, `send_whatsapp_message`, `whatsapp_media`, `send_whatsapp_flow`, ecc.), ma se la location non ha numero/template il compilatore si ferma e apre una domanda. Nessun fallback automatico a `sms` + `email`.
- "Se non risponde entro X" non e' una condizione: e' `wait` X → azione. I tempi del
  documento sono intervalli in sequenza, non giorni assoluti dall'ingresso in fase.
- Un `trigger_link` senza `linkId` scatta su **qualsiasi** link della location.
- Un `POST` trigger **senza risposta** (503, connessione caduta) puo' aver creato il
  trigger o no, e ritentarlo alla cieca rischia un doppione. Il ledger tiene
  `trigger_create: intent`. `resolveUncertainTriggers` (`src/run/workflow-ledger.mjs`) lo
  chiude solo con un unico intent pendente e una rilettura con version e impronta identiche
  all'osservazione prima del `POST`. Altrimenti il workflow resta bloccato. Caso:
  maple-academy AI1, 02/10/2026.
- La cartella del progetto ha uno spazio nel nome: usa `fileURLToPath`, mai
  `new URL().pathname` (da' `%20`), e per il guard main-module usa `isMain()` da
  `src/ghl/client.mjs`, mai `import.meta.url === file://${process.argv[1]}`.

## Limiti reali dell'API, da non riscoprire a meta' lavoro

- **`internal_update_opportunity` via API funziona**, e la riga che diceva il contrario
  e' stata smontata l'08/09: il rifiuto lo causava il nostro payload, non il server
  (`next: null` esplicito, e `workflowsActionType: 'INTERNAL'` mancante). Riverificabile
  con `node bin/ghl.mjs probe-ai --client <slug>`. Vuole gli **id** di pipeline e fase.
  **Anche il motivo di perdita si scrive** (verificato l'08/09, la riga precedente diceva il
  contrario): `POST /opportunities/lost-reason` con `{locationId, name}` risponde 201 e
  restituisce l'`_id`, la GET le elenca, un nome duplicato lo rifiuta il server. Usa **solo**
  l'id che torna dalla creazione: il server accetta qualunque stringa come `lostReasonId` e
  la rilegge intatta, quindi il testo del documento chiuderebbe opportunita' con un motivo
  inesistente senza che nessun livello di prova lo veda.
- **Le azioni WhatsApp esistono**, ma la location deve avere numero/template; se gli asset mancano il compilatore blocca e chiede conferma. Nessun fallback automatico a `sms` + `email`.
- **"Se non risponde entro X" non e' una condizione**: e' `wait` X → azione. I tempi del
  documento sono intervalli in sequenza, non giorni assoluti dall'ingresso in fase.
- **Un workflow mai pubblicato con passi non si cancella da `cleanup`.** In lista `status`
  vale `null` (mai pubblicato) o manca, e senza la prova del creato la regola del draft
  (`REGOLA_DRAFT` in `src/ghl/guard.mjs`) lo ammette solo come guscio vuoto. Il dry-run lo
  esclude dal manifest, lo scrive in `esclusi` con il motivo e cancella gli altri. Chi deve
  toglierlo lo fa dalla UI, o con la run che lo ha creato (`cancellaCreato`). Limite noto
  dal 13/10/2026.
