# Azioni e trigger confermati scrivendoli davvero

Il sottoinsieme **collegato**: quello che il compilatore sa emettere e che e' stato
scritto, riletto e ritrovato sul server. La mappa completa delle forme dichiarate sta
in `capacita.md`, il referto della campagna in `provate-live.json`, i trigger provati con la
loro forma in `../trigger/confermati.md`.

Stava in `AGENTS.md` fino al 12/09/2026.

## Cosa e' confermato, e i nomi che sembrano giusti e non lo sono

**Azioni confermate scrivendo davvero 48 workflow:** `email`, `sms`, `wait`,
`add_contact_tag`, `remove_contact_tag`, `task-notification`, `internal_notification`,
`internal-add-opportunity-owner`, `add_notes`, `create_opportunity`, `custom_code`,
`remove_from_workflow`, `webhook`, `internal_update_opportunity`.

**Trigger confermati:** `pipeline_stage_updated`, `form_submission`, `contact_tag`,
`contact_created`, `payment_received`, `customer_appointment`, `trigger_link`.

| Non e' | E' |
|---|---|
| `pipeline_stage_changed` | **`pipeline_stage_updated`** |
| `form_submitted` | **`form_submission`** |
| `add_task` | **`task-notification`**, col trattino. Dal 22/12/2026 `add_task` esiste sul server, ma e' l'azione delle bacheche (`workplace`, `list`, `status`), nascosta dietro Labs |
| `add_note` | **`add_notes`**, plurale |
| `update_opportunity`, `find_opportunity` | **`internal_update_opportunity`** — e il `PUT` accetta i primi due e li rilegge intatti |

Le prime due le sbagliavano sia la prima ipotesi di questo progetto sia i template del repo
builder, e l'API accetta senza protestare un type che non esiste.

⚠ Nota che risparmia un'ora: nello **spec** i nomi sono umani e sono un altro vocabolario —
`pipeline_stage_entered` e `update_opportunity` **nello spec sono corretti**, li traduce il
compilatore (`T.pipelineStageEntered` → `pipeline_stage_updated`;
`update_opportunity` → `internal_update_opportunity`). Non "correggerli" nello spec.

**Le azioni opportunita' nella forma che l'editor mostra** (06/10/2026). In
`internal_create_opportunity` e `internal_update_opportunity` fase, stato, lost reason,
nome e valore stanno in `attributes.__customInputFields__`, un elemento per campo
(`filterField`, `value`, `dataType`, `valueFieldType`, `__customInputs__: {}`), piu'
`attributes.type` e `attributes.__customInputs__: {}`. Nel create la pipeline resta
`attributes.pipelineId`; nell'update anche la pipeline e' un elemento di
`__customInputFields__`. Scritti come attributi diretti il server li rilegge identici, ma
il pannello non li mostra e al primo salvataggio da UI li cancella. Prova: passi salvati
dal pannello su test-location, workflow `8ccd90cd-f4ed-4f7b-86c9-8b15e3063641`, riletti con
`node bin/ghl.mjs discover --client test-location`; forma in
`tests/fixtures/golden-ui/opportunita.json`, tabella in `CAMPI_OPPORTUNITA`
(`src/ghl/wf.mjs`).

Nel trigger di fase, `opportunity.pipelineId` e `opportunity.pipelineStageId` portano gli
**id** di pipeline e fase (dal 23/09/2026: prima i nomi). Con i nomi il validatore di GHL,
quando riceve i trigger in `newTriggers`, risponde `400 Referenced asset(s) missing` anche
per una pipeline che esiste; `validateWorkflow()` non glieli mandava, e il difetto non si
vedeva. Prova: `node bin/ghl.mjs probe-validate-trigger --client test-location`.

**Anche il motivo di perdita si scrive** (verificato l'08/09; questa riga diceva il
contrario): `POST /opportunities/lost-reason {locationId, name}` → 201 con `_id`, la GET le
elenca, un nome duplicato lo rifiuta il server con `LOST_REASON_CREATE_DUPLICATE`. Usa
**solo** l'id che torna dalla creazione: il server accetta qualunque stringa come
`lostReasonId` e la rilegge intatta.


## Il valore di `update_contact_field` sui campi a opzioni

`SINGLE_OPTIONS` e `CHECKBOX` vogliono il valore come **stringa**, una sola opzione:
`{"field": "<id>", "value": "Alfa", "type": "SINGLE_OPTIONS"}`. Con l'array (`["Alfa"]`)
il salvataggio va in porto, poi `validate-workflows` risponde `400`:

> Action validation failed for update_contact_field (<id step>): Value: The accepted
> value shape is decided by type: textbox_list takes a string or an object of string
> values; multiselect takes a string or an array of strings/numbers; every other type
> takes a string or a number.

Prova del 04/10/2026 su test-location, con `node bin/ghl.mjs prova-voce --client test-location
--voce update_contact_field --lock` sui casi `update_contact_field-single_options.json` e
`update_contact_field-checkbox.json`. I campi `_probe scelta singola` e `_probe caselle`
li ha creati `setup` da `specs/test-location-opzioni.run-AI13.json`. L'array prende `400` su
entrambi i tipi. La stringa passa: salvataggio, `validate-workflows` "Validation
successful", rilettura identica.

Lo spec puo' scrivere `"X"` o `["X"]`. Il compilatore emette `"X"` e ferma un array con
piu' di un elemento, e un valore che non sta fra le `options` del campo
(`src/compile/azioni/base.mjs`, `unaOpzione`). Non provato: piu' caselle insieme su un
`CHECKBOX`, il valore dei campi `MULTIPLE_OPTIONS` (il `multiselect` del messaggio, per
ipotesi) e l'effetto su un contatto vero, perche' il workflow e' rimasto in draft.
