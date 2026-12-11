# Il compilatore per famiglie: come si aggiunge una voce

Dal 23/09/2026 ogni azione e ogni trigger che lo spec puo' nominare e' una **voce** in un
modulo per famiglia. `src/compile/compile.mjs` non contiene piu' nessun `case`: risolve i
nomi (`Resolver`), controlla la busta dello spec e chiede al registro la voce giusta.

| file | chi lo tocca | cosa contiene |
|---|---|---|
| `src/compile/azioni/opportunita.mjs` | famiglia 1 | `create_opportunity`, `update_opportunity`, `assign_opportunity` (alias `assign_user`), `if_else` |
| `src/compile/azioni/tempo.mjs` | famiglia 2 | `wait` (solo `wait:time`) |
| `src/compile/azioni/comunicazione.mjs` | famiglia 3 | `email`, `sms`, `task` (alias `task-notification`), `internal_notification` (solo canale email) |
| `src/compile/azioni/integrazioni.mjs` | famiglia 3 | vuoto |
| `src/compile/trigger/eventi.mjs` | famiglia 4 | vuoto |
| `src/compile/trigger/base.mjs` | famiglia 4 | i 5 trigger gia' collegati, `appointment_status` (errore), `manual` |
| `src/compile/azioni/base.mjs` | lead | tag, campi, dnd, score, link prenotazione, note, goal, codice, webhook, `assign_contact` |
| `src/compile/registro.mjs`, `comune.mjs`, `forma.mjs`, `casi-voce.mjs`, `compile.mjs` | lead | registro, strumenti comuni, banco |

## Aggiungere una voce, in cinque passi

1. Copia la forma vera dal golden (`tests/fixtures/golden-askai/era-*.json` da ERA,
   `par-*.json` dalla fase 2 su test-location). Mai una forma solo dallo stream SSE.
2. Aggiungi l'oggetto all'array `azioni` (o `trigger`) del **tuo** modulo. Il costruttore
   dello step lo scrivi li', con `passo(type, name, attributes, { interno })` da
   `comune.mjs`; per un trigger `trigger(type, name, conditions)`. Non toccare `wf.mjs`.
3. Scrivi un caso in `tests/fixtures/golden-askai/casi/<voce>.json`, con i `degeneri`.
4. `node --test tests/banco-voci.test.mjs` fino al verde, poi `npm test`.
5. `node bin/ghl.mjs prova-voce --client test-location --voce <voce>` fino a `passata`.

## La voce

```js
{
  spec: 'create_opportunity',        // step.type nello spec (per un trigger: kind)
  alias: [],                         // altri nomi nello spec per la stessa voce
  ghl: ['create_opportunity'],       // tipi GHL prodotti; la variante dopo i due punti (wait:time)
  requisiti: (s) => null | 'errore', // regola 7: un campo che manca e' un errore (obbligatorio per le azioni)
  senzaRequisiti: 'perche\'',        // solo se la voce davvero non ha campi obbligatori
  destinatario: ['assignTo', 'user', 'users'], // se risolve una persona (recipient-resolver)
  messaggioAlContatto: true,         // conta per la regola dell'uscita dai messaggi multipli
  filtro: 'form.id',                 // solo trigger con requisiti: il field della condizione che li soddisfa
  rami: true, biforca: true,         // sotto-catene in s.branches[].steps; deve essere l'ultimo passo
  compila(s, { r, ctx, path, compila }) { ... },  // -> step GHL, null (errore gia' registrato) o STEP_DROPPED
  rilettura(mandato, riletto) { return []; },     // controlli in piu' dopo il salvataggio
}
```

`compila` riceve `r`, il `Resolver`: `r.stage(pipeline, fase)`, `r.tag()`, `r.customField()`,
`r.calendar()`, `r.lostReason()`, `r.userForStep()`. Un asset che il Resolver non conosce
(form, campo data, custom value) si risolve con `risolviPerNome(r, { cosa, elenco, valore })`
da `comune.mjs`, nel tuo modulo. `compila(passo, percorso)` compila un passo annidato
(i rami). Il controllo di rilettura di base (tipo, `workflowsActionType`, nessun attributo
sparito) vale gia' per ogni voce; `rilettura` aggiunge i tuoi.

## Esempio vero: `create_opportunity`

La voce, in `src/compile/azioni/opportunita.mjs`:

```js
  {
    spec: 'create_opportunity',
    ghl: ['create_opportunity'],
    senzaRequisiti: 'pipeline e fase passano da r.stage(): se mancano, "pipeline ... non esiste sulla location" e\' gia\' un errore.',
    compila(s, { r, ctx, path, compila }) {
      const hit = r.stage(s.pipeline, s.stage);
      if (!hit) return null;
      return A.createOpportunity({
        name: s.name,
        pipelineId: hit.pipeline.id,
        stageId: hit.stage.id,
        opportunityName: s.opportunityName || '{{contact.name}}',
      });
    },
  },
```

Il caso, `tests/fixtures/golden-askai/casi/create_opportunity.json` (accorciato):

```json
{
  "voce": "create_opportunity",
  "tipo": "azione",
  "golden": "era-create_opportunity.json",
  "passi": [
    { "type": "create_opportunity", "name": "Prova opportunita", "pipeline": "{{inv.pipeline}}", "stage": "{{inv.fase}}" }
  ],
  "deviazioni": [
    { "differenza": "attributes.pipeline_stage_id:", "motivo": "Ask AI scrive la fase in pipeline_stage_id, noi in stage_id ..." }
  ],
  "degeneri": [
    { "togli": ["stage"], "errore": "non esiste nella pipeline" }
  ]
}
```

`{{inv.pipeline}}`, `{{inv.fase}}`, `{{inv.tag}}`, `{{inv.utente}}`, `{{inv.calendario}}`,
`{{inv.form}}`, `{{inv.campo}}` si riempiono con l'inventario che si ha davanti: il fixture
offline nel banco, quello letto adesso da test-location in `prova-voce`.

## Il banco di prova (offline)

`tests/banco-voci.test.mjs` compila ogni caso e confronta il pezzo della voce col golden
(`src/compile/forma.mjs`): stessa topologia dei rami, stesse chiavi negli `attributes`,
stessi valori dove il golden porta un valore vero, un id dove il golden porta un
segnaposto d'id, e nei trigger un ID (mai un nome) per calendario, form, pipeline e fase.
Ogni differenza va dichiarata in `deviazioni` col motivo; una deviazione che non si
presenta piu' fa fallire il test, e va tolta. Dichiara stringhe precise
(`nodo[0].attributes.sorting:`), non intere famiglie di differenze. `degeneri` toglie campi
al passo della voce e pretende un errore bloccante che contenga `errore`.

## La prova dal vivo

```
node bin/ghl.mjs prova-voce --client test-location --voce <voce>    # i casi di quella voce
node bin/ghl.mjs prova-voce --client test-location --caso <file>
node bin/ghl.mjs prova-voce --client test-location --tutte
node bin/ghl.mjs prova-voce --client test-location --pulisci        # toglie i "[SCARTO] prova-voce" rimasti
```

Per ogni caso: compila contro l'inventario vivo, crea un workflow draft
`[SCARTO] prova-voce ...`, scrive i trigger, salva col ciclo di `saveWorkflow()` (version,
`PUT`, `auto-save`, `commit-auto-save`), chiama `validate-workflows` **con i trigger** e
pretende `valid: true`, rilegge e conta step e trigger per tipo, applica il controllo di
rilettura di ogni voce, confronta cio' che il server ha tenuto col golden, cancella e
verifica che non resti niente. Referto: `artifacts/test-location/prova-voce/<caso>.json`. Gira
solo dove l'allowlist ha `probeAllowed: true`.

## Regole per non pestarsi

1. Si toccano solo il proprio modulo, i propri casi (`casi/<voce>*.json`) e i propri test
   (`tests/<famiglia>-*.test.mjs`). Un modulo nuovo = una riga in `registro.mjs`, niente altro.
2. `compile.mjs`, `registro.mjs`, `comune.mjs`, `forma.mjs`, `casi-voce.mjs` sono del lead.
   Se ti serve un cambiamento li', chiedilo: non farlo nel tuo ramo.
3. `wf.mjs` non si tocca, con un'eccezione: `chain()` per i nodi multi-path
   (`find_opportunity` con i rami `transition`) e' della famiglia 1.
4. Lo stesso nome in due moduli ferma il caricamento del registro con i due file: e' il
   segnale che due famiglie stanno scrivendo la stessa voce.
5. Niente `npm run golden` e niente modifiche a `scripts/parita-askai.mjs`
   (`COMPILATORE`): li aggiorna il lead dopo l'unione.
6. Le prove dal vivo solo su test-location. Se due persone lanciano `prova-voce` insieme (o
   gira la lane askai) la lista workflow si muove: il comando ritenta una volta, poi boccia.

## Due fatti del 23/09/2026 che valgono per ogni famiglia

- **Il validatore vede i trigger solo se glieli mandi.** `validateWorkflow()` ora mette i
  trigger in `newTriggers`, come la UI. Prima un trigger con una pipeline inesistente
  passava. Prova: `node bin/ghl.mjs probe-validate-trigger --client test-location`.
- **Negli asset dei trigger vanno gli id.** Con `newTriggers` i nomi di pipeline e fase
  prendono `400 Referenced asset(s) missing` anche se esistono; gli id passano. Il trigger di
  fase del compilatore porta gli id da quel giorno. Calendario (`appointment`) e form
  (`form_submission`) seguono la stessa regola nei 9 workflow ERA respinti. Su test-location
  oggi non ci sono moduli: il caso `trigger-form_submitted` non si prova dal vivo finche'
  non se ne crea uno.
