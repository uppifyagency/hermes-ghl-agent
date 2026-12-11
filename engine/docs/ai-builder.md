# Il Workflow AI Builder di GHL, e come pilotarlo

Dal 14/10/2026 il pannello usa anche `v3/ai/message`. La [mappa del protocollo corrente](../knowledge/askai/protocollo-v3.md) contiene catture, terminali, catalogo e prove di persistenza. Le sezioni sotto descrivono il protocollo storico; `askai-run.mjs` non è ancora migrato. Il vecchio path v3 build-workflow risponde ancora 200, con envelope aggiornato.

Catturato l'08/09/2026 sulla location di test `TESTLOC0000000000001`, intercettando il
traffico vero del bottone **"Build using AI"**. Non e' documentazione ufficiale: e' cio'
che l'app fa, osservato. Ogni riga qui sotto viene da una richiesta reale, non da un nome
indovinato — e' la stessa disciplina di `src/ghl/session.mjs`, che cattura gli header
invece di ricostruirli.

## Perche' ci interessa

⚠ **Aggiornamento 08/09/2026, e ribalta la ragione per cui questo documento esiste.**
La premessa era: "l'API di scrittura rifiuta sempre `internal_update_opportunity`, il
builder invece lo crea, quindi il builder e' il pezzo che completa la pipeline". La
premessa era falsa. Quell'azione l'API la scrive benissimo; il rifiuto lo causava il
nostro payload (`next: null` esplicito, `workflowsActionType: 'INTERNAL'` mancante).
Verificato con `node bin/ghl.mjs probe-ai --client <slug>`, e confermato scrivendo 26 workflow con gli
8 spostamenti di fase riletti dal server.

Quindi **il builder non serve alla consegna**. Resta documentato qui perche' la cattura
e' costata lavoro e perche' il catalogo di 65 azioni e' una fonte utile sui type string
— ma non e' un passo della pipeline, e non va reintrodotto senza una ragione nuova. Il
suo output, fra l'altro, non e' nemmeno risalvabile come sta: le email che genera non
hanno `subject` e il PUT risponde `400 "Subject is required"`.

E il dialogo dichiara «Build workflows **for free** by chatting with AI»: non consuma il
credito `USAGE` della location (che su questa location e' `productEnabled: true`, piano
`USAGE` — verificato su `GET /ai-wrapper/plan/location`).

## Dove sta il bottone

Nella lista automazioni, **dentro un iframe**: `client-app-automation-workflows.leadconnectorhq.com`.
Nel documento principale non esiste — e' il motivo per cui una ricerca dei bottoni nella
pagina torna solo la navigazione, ed e' lo stesso `workflow iframe not found` su cui si
inciampa scrivendo script alla cieca.

```js
const frame = page.frames().find((f) => /client-app-automation-workflows/.test(f.url() || ''));
await frame.getByText('Build using AI').first().click();
await frame.locator('textarea').last().fill(prompt);
await frame.locator('textarea').last().press('Enter');   // il submit e' un'icona senza testo
```

⚠ **La lista puo' non esserci.** L'esperimento GHL `workflows_snapshot_landing_page` (A/B Statsig per
Location ID, gruppo "Test") mette al suo posto "I tuoi flussi di lavoro sono pronti" sulle location nate
da snapshot da meno di 30 giorni e con workflow: brightsmile il 05/12/2026, 7 voci x 3 tentativi finiti in
"iframe automation caricato ma senza box AI". La lane clicca
`#pg-snapshot-landing__btn--view-workflows-card` (chiude la landing solo nel localStorage dell'iframe,
nessuna scrittura su GHL), scrive `landing-snapshot.json` nel tentativo e al giro dopo trova il bottone
AI: `riconosciBoxAi` in `src/askai/lane-ui.mjs`.

## L'endpoint

```
POST https://backend.leadconnectorhq.com/workflow/{locationId}/v3/ai/build-workflow?locationId={locationId}&workflowId={workflowId}
```

```jsonc
{
  "sessionId": "v3-{workflowId}-{locationId}",   // il workflowId dev'essere gia' creato
  "userRequest": "<il prompt, testo in chiaro>",
  "state": {
    "workflow":          { "actions": [], "triggers": [] },
    "availableActions":  [],      // vuoto nella cattura reale
    "availableTriggers": [],      // vuoto nella cattura reale
    "actionConfigs":     { /* 65 azioni: vedi sotto */ }
  }
}
```

Risposta: `200` con uno **stream SSE** (`data: {...}` per riga), eventi
`data-trace-init` e `data-workflow-event` con `type: "workflow:thinking"` e le fasi
(`parsing`, ecc.). Non e' un JSON singolo: va letto come stream.

### La sequenza completa che GHL esegue da se'

Il builder non e' una chiamata sola. Questo e' l'ordine osservato, e va replicato:

```
POST /workflow/{loc}                          crea il workflow VUOTO → ne esce l'id
POST /workflow/{loc}/validate-assets     ×2   body {templates:[],triggers:[],companyId}
POST /workflow/{loc}/v3/ai/build-workflow     la generazione (SSE)
POST /workflow/{loc}/{id}/validate-workflows  → 200 valid:true (workflow ancora vuoto)
POST /workflow/{loc}/trigger                  il trigger, separato
PUT  /workflow/{loc}/{id}/auto-save           body = documento intero, version N
POST /workflow/{loc}/{id}/commit-auto-save    body {userId, workflowId, locationId,
                                                    version: N+1, autoSaveSessionId: uuid}
                                              → {"msg":"Workflow committed successfully"}
POST /workflow/{loc}/{id}/validate-workflows  → 400 "Fields is required" (vedi difetti)
```

Dall'08/09 `saveWorkflow()` esegue anche `commit-auto-save`
(`commitAutoSave()`, alza se rifiutato) e chiama `validate-workflows`
(`validateWorkflow()`, richiede `valid:true` e alza se non superato).

> **`commit-auto-save` e' una scoperta che vale oltre il builder.** Il nostro ciclo
> documentato e' `PUT` + `auto-save`. GHL ne fa un terzo. E' il primo sospetto per i
> salvataggi che passano la rilettura e lasciano il canvas vuoto.

> **`validate-assets` e `validate-workflows` sono endpoint di validazione** che possiamo
> chiamare prima di considerare finita una scrittura, invece di dedurre dal `200`.

## Dove finiscono gli step generati — attenzione, questa e' una trappola

Gli step di un workflow creato dal builder stanno in **`workflowData.templates`**, e il
workflow porta `creationSource: "workflow_ai"`. E' lo stesso posto in cui li scrive
`saveWorkflow()`, e `readBack()` li legge da li': **la pipeline conta giusto**, anche sui
workflow dell'AI.

La trappola e' per chi si scrive un lettore proprio: `getWorkflow()` restituisce il
documento grezzo, e leggerne `steps` o `actions` riporta **0 step** su un workflow che ne
ha 12. E' esattamente quello che ha fatto il probe dell'08/09 prima di guardare le chiavi
del documento, ed e' il genere di ora persa che il divieto sugli script in `/tmp` esiste
per evitare. Usa `readBack()`.

## Cosa fa bene — misurato su un prompt reale da 1202 caratteri

Prompt: `artifacts/test-location/ai-builder/prompt-1.txt` (il primo dei 22 generati dalla skill
`agency-ghl-prompts`). Risultato: workflow `518c4c80-37a9-4bf3-b642-0238326d075f`, draft,
**12 step**.

- **Sequenza esatta** come richiesta: opportunita' → email → sms → wait → email → wait →
  email → wait → email → wait → spostamento fase.
- **`wait` completi e corretti**: `startAfter: {when:"after", type:"days", value:1}`, piu'
  campi che non conoscevamo (`hybridActionType`, `isHybridAction`, `transitions`,
  `timePeriodInputMode`, `unitInputMode`).
- **Pipeline e fase risolte a id veri** in `create_opportunity`
  (`pipeline_id`, `pipeline_stage_id`).
- **Trigger `form_submission`** creato e cablato bene: `workflow_id` corretto e azione
  `add_to_workflow`. Resta `active: false`, coerente col draft.
- **L'ultimo step omette `next`** — la nostra regola, rispettata da sola.
- Testi email e SMS scritti in italiano, con `{{contact.first_name}}` e il custom value
  giusto.
- **`internal_update_opportunity` creato** — che pero' l'API scrive da se': vedi la nota in testa.

## Cosa fa male, e va corretto da un passaggio deterministico

Tre difetti, tutti osservati nello stesso singolo test:

1. **Ignora il nome richiesto.** Chiesto `[AI] 01. Nuovo lead (Gestione Lead Commerciali)`,
   prodotto **`Lead Nurturing Sequence`**. Questo rompe le nostre due difese contro i
   duplicati: l'idempotenza sul nome (`findWorkflow`) e l'attribuzione per run (`[A]`,
   `[AUTO]`). **Il rename via `PUT` subito dopo non e' opzionale.**
2. **`internal_update_opportunity` e' uno stub.** Attributi:
   `{ allowBackward: true, DYNAMIC: "Aggiorna l'opportunità, spostandola nella pipeline
   'Gestione Lead Commerciali' nella fase 'Da chiamare'." }` — **nessun `pipeline_id`,
   nessun `pipeline_stage_id`**. Lo step esiste, il bersaglio e' prosa. Da verificare se
   GHL risolve `DYNAMIC` a runtime o se serve un passaggio in UI; **non assumerlo
   funzionante**.
3. **Allucina i campi.** Chiesto di mappare i 5 campi UTM, ha emesso **5 copie identiche
   di `email: test@example.com`** in `create_update_contact`. Su un contatto vero
   scriverebbe spazzatura. E' il difetto da cui proteggersi per primo: un passaggio che
   scarta i campi non presenti nell'inventario della location.
4. **Non passa il validatore di GHL.** L'ultimo `validate-workflows` della sequenza ha
   risposto **400**: `Action validation failed for create_opportunity: Fields is
   required.` Il builder ha prodotto un `create_opportunity` senza `fields` — la stessa
   trappola che noi conosciamo dai probe (`fields: []` obbligatorio). Quindi il workflow
   e' in draft, ha 12 step, e GHL stesso lo dichiara non valido. La `validate-workflows`
   e' ora chiamata da `saveWorkflow()` e va chiamata anche sui workflow del builder prima
   di considerarli finiti.

## Il catalogo delle azioni: 65 tipi, forma degli attributi inclusa

`state.actionConfigs` e' l'elenco che il client GHL manda al builder. E' la fonte piu'
vicina a un'autorita' che abbiamo sui type string.

**Versionati** — `artifacts/` e' gitignorato, e questo e' dato di riferimento, non
artifact di un cliente:

- `docs/ai-builder/actionConfigs.json` — il catalogo integrale, 65 azioni
- `docs/ai-builder/action-catalog.md` — tabella leggibile
- `docs/ai-builder/state-skeleton.json` — lo `state` pronto da riusare, con `sessionId` e
  `userRequest` come segnaposto

Non versionati, restano per cliente in `artifacts/<slug>/ai-builder/`: la richiesta grezza
(`build-workflow.request.json`), lo stream della generazione (`generazione.json`), gli
screenshot e i log.

**65 azioni in 13 categorie:** communication 14, internal 14, contact 10, marketing 5,
ivr 5, affiliate 4, send_data 3, external_ai_models 2, eliza 2, opportunity 2,
membership 2, appointments 1, payments 1.

### Azioni nel catalogo che il progetto non stava usando

Vale la pena guardarle prima di mettere qualcosa in checklist manuale:

| type | a cosa serve |
|---|---|
| `if_else` | rami condizionali veri (`branches`, `operator`, `if`, `noneBranchName`) |
| `workflow_split` | split con `paths` e `condition` |
| `workflow_goal` | obiettivo del workflow: **l'uscita al cambio fase** che finiva a mano |
| `drip` | invio a scaglioni (`batchSize`, `interval`) |
| `datetime_formatter`, `number_formatter`, `array_functions`, `math_operation` | trasformazioni di campo senza `custom_code` |
| `update_custom_value`, `event_start_date` | valori personalizzati e data evento |
| `review_request` | richiesta recensione nativa |

### Due avvertenze sul catalogo, entrambe importanti

**Il catalogo e' uno scheletro, non uno schema.** `create_opportunity` nel catalogo ha
`attributes: {fields, type}`, ma il workflow generato ne porta `pipeline_id`,
`pipeline_stage_id`, `opportunity_name`, `opportunity_source`, `monetary_value`,
`opportunity_status`. Gli attributi del catalogo sono il punto di partenza dell'editor, non
la lista dei campi validi.

**Il catalogo non e' l'insieme di cio' che l'API accetta.** `internal_update_opportunity`
**non e' nel catalogo** e il builder la emette comunque; `task-notification` e
`internal-add-opportunity-owner` non ci sono con quei nomi, e sono confermate scrivendo 48
workflow veri. Sono due insiemi che si sovrappongono senza coincidere: il catalogo dice
cosa il *builder* conosce, la skill `ghl-implementer` dice cosa l'*API di scrittura*
accetta. Per scrivere via API resta autorevole la skill.

## Come pilotarlo da codice — la ricetta

```
1. POST /workflow/{loc}                       → workflowId
2. sessionId = `v3-${workflowId}-${locationId}`
3. POST /workflow/{loc}/v3/ai/build-workflow?locationId={locationId}&workflowId={workflowId}
   body: {sessionId, userRequest: prompt, state: {…, actionConfigs}}
   leggi lo stream SSE fino alla fine
4. POST /workflow/{loc}/{id}/validate-workflows
5. PUT  /workflow/{loc}/{id}/auto-save        ricorda: version sempre riletta
6. POST /workflow/{loc}/{id}/commit-auto-save
7. PASSAGGIO DETERMINISTICO NOSTRO, non opzionale:
     - PUT del nome corretto (il builder lo ignora)
     - risolvi gli id di internal_update_opportunity dall'inventario
     - scarta i campi che non esistono nella location (gli allucinati)
8. rilettura su workflowData.templates + confronto con lo spec
```

Il `state` con `actionConfigs` si riusa da `docs/ai-builder/state-skeleton.json`: e'
identico a ogni chiamata e non dipende dal prompt — si sostituiscono solo `sessionId` e
`userRequest`.

Lanciato a mano, `node bin/ghl.mjs askai --client <slug>` esce con 3 senza aprire il browser se il manifest
della run non accetta il file dei prompt: `--run` vale `AI1` di default, la stessa lettera
dell'implement del turno, quindi si sceglie un'altra lettera o si archivia la run superata
con `scripts/archivia-run.mjs`.

## Cosa resta aperto, e va verificato prima di usarlo su un cliente vero

- `DYNAMIC` di `internal_update_opportunity`: domanda **decaduta**. Serviva a sapere se
  il builder chiudeva il buco delle won/lost; quel buco non esiste, l'API lo scrive con
  gli id veri. Non vale piu' un test.
- Il builder e' in **BETA** e a chat: su un prompt lungo puo' chiedere chiarimenti invece
  di generare. Serve una gestione dello stream che riconosca "sta chiedendo" da
  "ha finito".
- `actionConfigs` va ricatturato quando GHL cambia il catalogo:
  `node bin/ghl.mjs catalogo-askai --client test-location` (una generazione; dice anche se la
  quota e' finita). Il 23/09 le azioni erano 66, con `ai_agent` in piu': vedi
  `knowledge/azioni/parita-askai.md`.

## Gli script della cattura

Stanno in `scripts/`, si attaccano al Chrome autenticato via CDP (nessun login, nessun
profilo nuovo) e vanno lanciati con l'env del cliente:

```bash
node --env-file=clients/<slug>.env scripts/capture-ai-builder.mjs      # dove sta il bottone
node --env-file=clients/<slug>.env scripts/probe-frames.mjs            # gli iframe
node --env-file=clients/<slug>.env scripts/open-ai-dialog.mjs          # apre e ISPEZIONA, non invia
node --env-file=clients/<slug>.env scripts/capture-action-catalog.mjs  # ricattura il catalogo (SCRIVE)
```

L'ultimo crea un workflow in draft sull'account. `capture-action-catalog.mjs` usa
di proposito un prompt minimo (`[SCARTO] cattura catalogo`) perche' il catalogo sta nella
*richiesta* a prescindere da cosa chiedi: non c'e' motivo di far generare un workflow da 12
step per rileggere un elenco.

## Gli script di cattura lasciano dietro un draft vuoto

`capture-action-catalog.mjs` esce appena ha catturato la richiesta, quindi lo stream SSE
non arriva a termine e resta un workflow vuoto (`creationSource: "builder"`, 0 step, nome
`New Workflow : <timestamp>`). E' innocuo, ma e' spazzatura nell'elenco della location:
cancellalo dopo la cattura.

## Le due strade per creare un workflow, e quando usarle

Non competono: una fa cio' che l'altra non sa fare.

| | API di scrittura (`implement`) | Workflow AI Builder (`docs/ai-builder.md`) |
|---|---|---|
| idempotenza | **si'**, cerca per nome e non duplica | **no**, rigenera diverso ogni volta |
| rispetta il nome che chiedi | si' | **no**, lo riscrive di testa sua |
| `internal_update_opportunity` (spostamento fase, won/lost) | **lo scrive** (id veri, `status` open/won/lost) | lo crea come **stub**: `DYNAMIC` a prosa, senza id |
| campi e id | risolti dal compilatore contro l'inventario | risolti bene per pipeline/fase, **allucinati** altrove |
| testi dei messaggi | quelli dello spec, scritti | inventati |
| passa `validate-workflows` di GHL | si' (riletto e validato) | **no**: `create_opportunity` senza `fields` → 400 |

**Regola pratica:** l'API scrive tutto quello che accetta; il builder serve per i pochi
step che l'API rifiuta. In entrambi i casi il nome, gli id e la pulizia dei campi li
garantisce un passaggio deterministico nostro, mai il modello.

