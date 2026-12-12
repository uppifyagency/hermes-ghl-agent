# I trigger provati su questa location

**Fonte:** `src/ghl/wf.mjs` (costruttori `T.*`, forma catturata dal traffico della UI) e
`artifacts/test-location/discovery/trigger-samples.json` (gli stessi 7 riletti dal server dopo la scrittura).
**Estratto il:** 2026-09-09.

Fino al 22/09 questi sette erano gli unici trigger che questo progetto aveva scritto e riletto; dal 23/09
se ne aggiungono quattordici, in fondo (§ 8). Dove la loro forma
differisce dal bundle JavaScript del builder o dall'help center, **vince questa pagina**: e' l'unica delle tre
fonti pagata con una scrittura riuscita e una rilettura. Per i costruttori disponibili consulta
[wf.mjs](../../src/ghl/wf.mjs). La presenza di un tipo nel bundle da sola non prova che funzioni.

## Regole che valgono per tutti e sette

**Il campo che lega il trigger al workflow e' `workflowId`, in camelCase.** In lettura lo stesso campo appare
come `workflow_id` snake_case, e mandando quello in scrittura il `POST /workflow/{loc}/trigger` risponde `200`
con un id: il trigger esiste, e' orfano, e non scattera' mai. Il nome in lettura e il nome in scrittura sono
diversi, e nessun livello di validazione lo segnala.

**Un `200` sulla creazione non e' una prova.** L'unica prova e' la rilettura dopo il ciclo completo
`PUT` + `auto-save`, e va contata **per tipo**: `length >= attesi` passa anche con un trigger del tipo
sbagliato al posto del nostro.

**Un `trigger_link` senza `linkId` scatta su qualunque link della location.** Non e' un default innocuo:
e' un workflow che parte per un click su un link che non c'entra niente. Passa sempre il `linkId`.

## Involucro comune

Ogni trigger e' costruito da `trig()` in `src/ghl/wf.mjs` con questa forma, catturata dalla UI:

```json
{
  "status": "draft",
  "schedule_config": {},
  "conditions": [],
  "type": "<type API>",
  "masterType": "highlevel",
  "name": "<nome leggibile>",
  "actions": [{ "type": "add_to_workflow" }],
  "active": true
}
```

`setTriggers()` riempie `actions[0].workflow_id` e aggiunge `workflowId` a livello di root prima del `POST`.
`status: 'draft'` e' deliberato: un trigger attivo su un workflow in draft scriverebbe a contatti reali.

---

## 1. `pipeline_stage_updated` — ingresso in una fase di pipeline

Il trigger portante del documento cliente. Due dettagli controintuitivi, entrambi verificati.

Il type e' **`pipeline_stage_updated`**, non `pipeline_stage_changed`: sia la prima ipotesi di questo progetto
sia i template del repo builder scrivevano il secondo, e l'API lo accetta senza protestare.

I campi `opportunity.pipelineId` e `opportunity.pipelineStageId` portano gli **id** di pipeline e fase.
⚠ Fino al 23/09/2026 qui c'era scritto il contrario (i nomi, copiati da un trigger catturato dalla UI).
Il validatore di GHL, quando riceve i trigger nel corpo (`newTriggers`, come fa la UI), rifiuta i nomi con
`400 Referenced asset(s) missing: Pipeline '<nome>', Pipeline Stage '<nome>'` anche se esistono, e accetta
gli id (`node bin/ghl.mjs probe-validate-trigger --client <slug>`, referto in `artifacts/test-location/probe/validate-trigger.json`).
E' lo stesso 400 che ha respinto 9 workflow Ask AI su 11 di Northwind Realty. Nessuna delle due forme e' stata vista
scattare su un contatto vero.

```json
[
  { "operator": "==", "field": "opportunity.pipelineId",      "value": "<ID pipeline>", "title": "In pipeline", "type": "select", "id": "<uuid>" },
  { "operator": "==", "field": "opportunity.pipelineStageId", "value": "<ID fase>",       "title": "In fase",     "type": "select", "id": "<uuid>" },
  { "operator": "==", "field": "opportunity.status",          "value": "open",            "title": "Status",      "type": "select", "id": "<uuid>" }
]
```

Il campione riletto dal server (`trigger-samples.json`) portava solo `pipelineId` e `status`: la condizione
sulla fase e' opzionale, e senza di essa il trigger copre tutta la pipeline.

## 2. `form_submission` — invio di un modulo

Il type e' **`form_submission`**, non `form_submitted`.

```json
[{ "operator": "==", "field": "form.id", "value": "<id del modulo>", "title": "Form", "type": "select" }]
```

Senza `form.id` le condizioni sono `[]` e il trigger scatta su qualunque modulo della location — il campione
riletto era esattamente cosi'. Il bundle scrive l'operatore come `is`; la cattura reale usa `==`.

## 3. `contact_tag` — tag aggiunto

Un solo type copre aggiunta e rimozione: la direzione la decide il **campo** della condizione, `tagsAdded`
oppure `tagsRemoved`. I nomi `contact_tag_added` e `contact_tag_removed` che girano nell'help center non
esistono lato API.

```json
[{ "operator": "index-of-true", "field": "tagsAdded", "value": "<nome del tag>", "title": "Tag added", "type": "select", "id": "tag-added" }]
```

L'operatore e' `index-of-true`, non `==`. L'`id` e' la stringa fissa `tag-added`, non un uuid.

## 4. `payment_received` — pagamento ricevuto

```json
[]
```

Provato senza condizioni. Il bundle indica come filtri opzionali `payment.calendar.id` oppure
`payment.form.id`, ma non ne da' la forma completa e noi non li abbiamo usati.

## 5. `customer_appointment` — appuntamento prenotato dal cliente

```json
[{ "operator": "is-any-of", "field": "contactMode", "value": ["contact"], "type": "input" }]
```

La condizione e' su `contactMode`, con `value` che e' un **array** e `type: "input"` invece di `"select"`.
Questo trigger **non filtra ne' per calendario ne' per stato appuntamento**: copre la prenotazione e basta.
Per lo stato serve il type `appointment` (§ 8). Dal 23/09 il compilatore scrive `customer_appointment` con
`calendar.id ==` (l'id, non il nome) al posto di `contactMode`, oppure senza condizioni con `"anyCalendar": true`.

## 6. `trigger_link` — click su un trigger link

```json
[{ "operator": "==", "field": "link.id", "value": "<id del trigger link>", "title": "Trigger link", "type": "select" }]
```

Il campo e' `link.id`. Senza di esso le condizioni sono `[]` e **il trigger scatta su qualsiasi trigger link
della location**: vedi la regola in cima.

## 7. `contact_created` — contatto creato

```json
[]
```

Nessuna condizione. Scatta su ogni contatto nuovo della location, quindi e' il piu' facile da cablare per
sbaglio a un workflow che non doveva partire per tutti.

---

## 8. Dal 23/09/2026: i trigger del compilatore provati con `prova-voce`

**Fonte:** le voci di `src/compile/trigger/eventi.mjs` (forme dai golden Ask AI `par-trigger.*` ed
`era-trigger-*`, e dalle catture del PUT /trigger dall'editor), scritte su test-location da
`node bin/ghl.mjs prova-voce --client test-location --caso trigger-<kind>.json`: `validate-workflows` con i
trigger nel corpo `valid: true`, trigger riletto con le stesse condizioni (referti in
`artifacts/test-location/prova-voce/trigger-*.json`, solo sulla VM). Lo spec li nomina come in
`knowledge/spec-workflow.md`. Negli asset vanno gli **id** (calendario, pipeline, campo), mai i nomi.

| type API | kind nello spec | condizioni scritte e rilette |
|---|---|---|
| `appointment` | `appointment` | `calendar.id ==` id; `appointment.status ==` stato; con `enroll` anche `contactMode is-any-of` `["guest"]` (scritto dal compilatore e riletto) o `["contact","guest"]` (solo riletto da Ask AI su AT) (vedi sotto) |
| `customer_appointment` | `customer_appointment` | `calendar.id ==` id, oppure nessuna (`anyCalendar`) |
| `mailgun_email_event` | `mailgun_email_event` | `mailgun.event == opened` |
| `contact_changed` | `contact_changed` | `contact.assignedTo has-changed ""` |
| `invoice` | `invoice` | `invoice.status == paid` |
| `opportunity_created` | `opportunity_created` | `opportunity.pipelineId ==` id |
| `opportunity_status_changed` | `opportunity_status_changed` | `opportunity.status ==` stato; `opportunity.pipelineId ==` id |
| `opportunity_decay` | `opportunity_decay` | `opportunity.pipelineId ==` id; `opportunity.lastActionDate time-diff-now-gte` giorni |
| `birthday_reminder` | `birthday_reminder` | nessuna, oppure `contact.dateOfBirth time-diff-now-lte` giorni (`daysBefore`) |
| `task_due_date_reminder` | `task_due_date_reminder` | nessuna, oppure `task.dueDate time-diff-now-lte` giorni |
| `custom_date_reminder` | `custom_date_reminder` | `contact.customFields custom-field-eq` id del campo; con anticipo anche `customDateField.dateValue time-diff-now-lte` giorni |
| `scheduler_trigger` | `scheduler_trigger` | `scheduler.interval == cron`; `scheduler.cron.expression ==` cron |
| `task_added`, `customer_reply` | stesso nome, con `"any": true` | nessuna |
| `inbound_webhook` | `inbound_webhook` | nessuna; URL e mappatura del payload nell'editor |

L'id delle condizioni "N giorni prima" e' la stringa fissa `before-days-in-number`, quello del campo data
`custom-field`: come `tag-added` al § 3, non un uuid. Nessuno di questi e' stato visto scattare su un
contatto vero: provato vuol dire scritto, validato e riletto.

**Chi entra su `appointment` (`enroll`).** La forma viene dalla rilettura di Ask AI su Antica
Trieste (`tests/fixtures/askai-v3/antica-done-senza-finish-350.json`; «contatto e ospiti» in
`delivery.run-AI1R.md` della stessa run):

```json
{ "operator": "is-any-of", "field": "contactMode", "value": ["guest"], "title": "Who should be enrolled into the workflow?", "type": "input" }
```

`guests` scrive `["guest"]`, `contact_and_guests` scrive `["contact","guest"]` (questa seconda solo
riletta da Ask AI, non ancora scritta dal compilatore su test-location). `contact` (il default
dell'editor, «Contact only») e lo spec senza `enroll` non scrivono la condizione. Il 09/12/2026, su
test-location, `prova-voce --caso trigger-appointment-ospiti` l'ha scritta, validata e riletta; poi l'editor
ha aperto il pannello con «Guests only» selezionato e, salvato da «Save trigger» (`PUT /trigger` +
`auto-save`), il server ha riletto `contactMode` identico, id compreso. Lo stesso salvataggio aggiunge
`appointment.eventType == normal` («Event type: Normal»), che il compilatore non scrive.

**Stato `new` su un calendario a conferma automatica.** Una prenotazione dal widget pubblico su un
calendario con `autoConfirm: true` nasce `confirmed`, nella lista e nella rilettura dell'appuntamento
(`node bin/ghl.mjs probe-calendario --client test-location --prenotazione`, 09/12/2026, referto
`artifacts/test-location/discovery/probe-calendario-prenotazione.json`). Un trigger `appointment` con
`status: "new"` su quel calendario non scatterebbe mai: il compilatore lo ferma.

