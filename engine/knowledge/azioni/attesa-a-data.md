# L'attesa a data specifica

> **Stato al 22/12/2026.** Il problema descritto sotto e' risolto **solo in parte**. Il compilatore
> scrive l'attesa «N giorni prima» o «il giorno stesso» della **chiusura prevista** dell'opportunita'
> (`opportunityDate`, dal 05/11, `src/compile/azioni/tempo.mjs`), e fa partire un workflow N giorni
> prima di un campo data del **contatto** (`custom_date_reminder`). Forme in `../spec-workflow.md`.
> Restano fuori i campi data **personalizzati** dell'opportunita' e l'attesa su un campo del contatto
> (`until`): il compilatore li rifiuta, quindi non producono piu' il segno sbagliato in silenzio.
> Il resto della pagina e' l'analisi di settembre, conservata per la forma e le domande aperte.

> **Livello di fiducia.** La forma qui sotto e' **osservata dal backend dell'AI Builder
> di GHL**, che l'ha generata lui in 5 workflow su 26. Non e' passata dal ciclo che
> secondo CLAUDE.md e' l'unica prova (`PUT` + `auto-save` + rilettura per tipo): e' un
> **candidato credibile, non una prova**. La parte sul compilatore, invece, e' verificata
> leggendo il codice e gli artifact.

## Il problema, in una riga di JSON

Il documento cliente dice "**7 giorni prima** della scadenza della rata". Il piano
compilato che abbiamo scritto sul server dice:

```json
{ "type": "wait", "name": "Attendi fino a 7 giorni prima della scadenza della prima rata (wait su campo opportunita \"Scadenza prima rata\", offset -7 giorni)",
  "attributes": { "type": "time", "startAfter": { "type": "days", "value": 7, "when": "after" } } }
```

`when: "after"`. **Sette giorni dopo l'ingresso nel workflow**, non sette giorni prima
della scadenza. Il nome dello step conserva l'intenzione giusta — e' l'unico posto dove
sopravvive — mentre `attributes` dice il contrario. Lo stesso in
`14-askai-pagamento-acconto-e-saldo`: "60 giorni prima della data di partenza" e'
diventato `{type: "days", value: 60, when: "after"}`.

Fonte: `~/work/ghl-automation/artifacts/test-location/askAi/18-askai-01-in-attesa-gestione-pagamenti/normalized.json`
(`finalSource: "compiled-spec-after-Ask-AI-generation"`) e
`.../14-askai-pagamento-acconto-e-saldo/normalized.json`, sulla VM.

E il `validator` in quegli stessi file dice `{"ok": true, "message": "Validation
successful", "warnings": []}`. **Nessuno dei quattro livelli automatici vede il segno.**
E' la famiglia di difetti della regola 6 di CLAUDE.md — un campo assente non lo guarda
nessuno — con una variante peggiore: qui il campo e' *presente* e *sbagliato*, quindi non
c'e' nemmeno un `undefined` a tradirlo. La rilettura passa, il conteggio per tipo passa, e
la verifica visuale vedrebbe uno step "Wait 7 days" perfettamente disegnato.

⚠ **Va detto per correttezza: la persona che ha scritto lo spec lo sapeva e lo ha
dichiarato.** Non e' un difetto nascosto dalla pipeline:

- il **nome** dello step porta l'intenzione vera — `"Attendi fino a 7 giorni prima della
  scadenza della seconda rata (wait su campo opportunita \"Scadenza seconda rata\",
  offset -7 giorni)"` — quindi sul server c'e' scritto cosa si voleva;
- `open_questions` dello spec dichiara l'approssimazione a parole: *«il documento colloca
  il primo reminder a 7 giorni dalla scadenza [...] In questa spec ogni fase parte
  all'ingresso»*;
- `manual_checklist` avverte che le date delle rate vanno valorizzate a mano, «senza
  quelle date i reminder a -7 giorni non possono» funzionare.

Quindi il rischio vero non e' l'inganno, e' il **trasporto**: la dichiarazione vive nello
spec e nelle domande aperte, e chi apre il canvas del workflow vede solo uno `wait` di 7
giorni con un nome lungo. Se quella riga non arriva in cima al documento di consegna, il
revisore umano non ha modo di sapere che deve sistemarla a mano. E' il caso che motiva la
checklist **tipizzata** (tipo, workflow, cosa manca, dove si sistema) invece di una lista
piatta di venti righe.

## La forma vera, come l'AI Builder l'ha prodotta

`attributes.type` non e' `"time"`: e' **`"specific_date"`**, e i campi temporali
cambiano tutti nome. Istanza piu' ricca (AI-26, `18-askai-01-in-attesa-gestione-pagamenti`,
`$.events[18].data.payload.result.workflow.actions[0]`):

```json
{
  "type": "wait",
  "id": "95bb69de-0aac-4357-b5c6-8c8a47936bbf",
  "name": "Attesa fino a 7 giorni prima della scadenza prima rata",
  "next": "4fa9672b-45bd-4449-96ef-9fb5d303b311",
  "parentKey": null,
  "order": 0,
  "attributes": {
    "type": "specific_date",
    "specificDateInputMode": "standard",
    "specificDate": "Scadenza prima rata",
    "specificTimeHour": 9,
    "specificTimeMinute": 0,
    "specificTimeSecond": 0,
    "specificTimePeriod": "AM",
    "specificDateProceed": "before",
    "specificDateOffsetDays": 7,
    "specificDateOffsetHours": 0,
    "specificDateOffsetMinutes": 0,
    "specificDatePassed": "next",
    "specificDateStep": "",
    "name": "Attesa fino a 7 giorni prima della scadenza prima rata",
    "cat": "action",
    "isHybridAction": true,
    "hybridActionType": "wait",
    "convertToMultipath": false,
    "transitions": []
  }
}
```

Notare: **`startAfter` non c'e'**. Non e' un `startAfter` con `when: "before"` — e' un
insieme di campi completamente diverso. Ecco perche' cercare `when: "before"` non ha
mai prodotto niente.

## Come si esprime uno scostamento negativo

Lo scostamento non ha segno: il segno sta in **`specificDateProceed`**, e la grandezza
in tre campi separati per giorni, ore e minuti.

| Campo | Ruolo |
|---|---|
| `specificDate` | l'ancora: la data da cui si conta |
| `specificDateProceed` | `before` = **prima** dell'ancora, `after` = dopo |
| `specificDateOffsetDays` / `OffsetHours` / `OffsetMinutes` | la distanza, **sempre positiva** |
| `specificTimeHour` / `Minute` / `Second` / `TimePeriod` | l'ora del giorno a cui riprendere |
| `specificDatePassed` | cosa fare se la data e' **gia' passata** quando il contatto arriva allo step |

I due casi del documento cliente:

**«7 giorni prima del campo Scadenza rata»**

```json
{ "specificDate": "Scadenza prima rata", "specificDateProceed": "before",
  "specificDateOffsetDays": 7, "specificDateOffsetHours": 0, "specificDateOffsetMinutes": 0,
  "specificTimeHour": 9, "specificTimeMinute": 0, "specificTimeSecond": 0,
  "specificTimePeriod": "AM", "specificDatePassed": "next",
  "specificDateInputMode": "standard", "specificDateStep": "" }
```

**«60 giorni prima dell'evento»** (AI-26, `14-askai-pagamento-acconto-e-saldo`) —
identico, `specificDateOffsetDays: 60`. In quella cattura **`specificDate` e' la
stringa vuota**: l'AI ha saputo scrivere lo scostamento e non l'ancora.

E il caso positivo, per contrasto (AI-26, wf 19, `actions[3]`, "Attendi fino a scadenza
seconda rata"): stessa forma con `specificDateProceed: "after"`.

## Valori enumerati osservati

| Campo | Valori | Occorrenze | Dove |
|---|---|---|---|
| `attributes.type` | `specific_date` | 5 | AI-26 wf 14, 18, 19, 20, 22 |
| `specificDateProceed` | `before` | 5 | wf 14, 18, 19 (`actions[0]`), 20, 22 |
| `specificDateProceed` | `after` | 1 wf (2 step) | wf 19, `actions[3]` e `actions[6]` |
| `specificDatePassed` | `next` | 5 | tutte le istanze |
| `specificDateInputMode` | `standard` | 5 | tutte + scheletro CFG `wait` |
| `specificTimePeriod` | `AM` | 5 | tutte |
| `specificTimeHour` | `9` | 5 | tutte — l'AI mette sempre le 9 del mattino |
| `specificTimeMinute` / `Second` | `0` | 5 | tutte |
| `specificDateOffsetDays` | `7` (4), `60` (1) | 5 | wf 18/19/20/22; wf 14 |
| `specificDateOffsetHours` / `OffsetMinutes` | `0` | 5 | tutte |
| `specificDateStep` | `""` | 5 | tutte |
| `hybridActionType` | `wait` | 5 | tutte |
| `isHybridAction` | `true` | 5 | tutte |
| `convertToMultipath` | `false` | 5 | tutte |
| `cat` (in attributes) | `action` | 5 | tutte |

### `specificDate`: il campo che l'AI non ha saputo riempire

Cinque istanze, **cinque formati diversi**. E' il dato piu' importante di questa pagina,
in senso negativo.

| Valore osservato | Workflow |
|---|---|
| `""` | 14-askai-pagamento-acconto-e-saldo; 19-…-seconda-rata (`actions[0]`) |
| `"Scadenza prima rata"` — nome umano nudo | 18-askai-01-in-attesa |
| `"Scadenza seconda rata"` — nome umano nudo | 19-…-seconda-rata (`actions[3]`) |
| `"{{Scadenza seconda rata}}"` — merge tag senza namespace | 19-…-seconda-rata (`actions[6]`) |
| `"{{Opportunity.Scadenza terza rata}}"` — merge tag con namespace maiuscolo | 20-…-terza-rata |
| `"opportunity.Scadenza quinta rata"` — path minuscolo senza graffe | 22-…-quinta-rata |

**Quale di questi il server accetti davvero, non lo sappiamo.** Cinque formati
mutuamente incompatibili su cinque tentativi e' la firma di un campo che l'AI builder
sta indovinando, non di un enumerato. Se il formato giusto fosse uno solo, quattro di
questi workflow hanno un'attesa ancorata al nulla — e per la trappola in cima a
CLAUDE.md il server li ha accettati tutti senza protestare.

**Non trovato:** il formato valido di `specificDate`. Nessuno dei sei valori e'
confermato. Non trovato nemmeno se il campo voglia l'**id** del custom field
dell'opportunita' invece del nome — che e' l'ipotesi piu' probabile, per analogia con
`internal-add-opportunity-owner` (vuole l'id, il nome passa e non funziona) e con
`internal_update_opportunity` (vuole gli id di pipeline e fase).

**Non trovato:** `specificDatePassed` oltre `next`. Il nome dice "cosa fare se la data
e' passata" e `next` presumibilmente significa "vai allo step successivo subito"; i
fratelli plausibili (`skip`, `wait`, `specific-step` — quest'ultimo implicato da
`specificDateStep`) **non sono osservati**.

**Non trovato:** `specificTimePeriod` oltre `AM`. `PM` e' ovvio ma non e' osservato, e
non sappiamo se `specificTimeHour` sia su 12 o su 24 ore — con `9` + `AM` i due casi
sono indistinguibili.

## Cosa sa fare il compilatore oggi

`src/ghl/wf.mjs`, `A.wait` (righe ~99-118) — **l'unica forma di attesa che il repo
costruisce**:

```js
wait: ({ value, unit = 'days', name }) => ({
  type: 'wait',
  attributes: {
    type: 'time',
    startAfter: { type: unit, value, when: 'after' },   // 'after' hardcoded
    timePeriodInputMode: 'standard', unitInputMode: 'standard',
    isHybridAction: true, hybridActionType: 'wait',
    convertToMultipath: false, transitions: [],
  },
})
```

`src/compile/compile.mjs`:

- riga 283-284 — `case 'wait': return A.wait({ name: s.name, value: s.value, unit: s.unit || 'days' });`
- riga 180 — `const UNITA_ATTESA = new Set(['minutes', 'hours', 'days']);`
- righe 190-195 — `REQUISITI.wait` chiede `value` numerico positivo e `unit` in
  `UNITA_ATTESA`. Non guarda nient'altro, perche' non c'e' nient'altro da guardare.

Il confronto:

| Cosa serve | Cosa esiste |
|---|---|
| `attributes.type: "specific_date"` | solo `"time"` |
| ancora su un campo data (`specificDate`) | nessun concetto di ancora |
| segno dello scostamento (`specificDateProceed`) | `when` fisso a `'after'` |
| ora del giorno (`specificTime*`) | assente |
| comportamento se la data e' passata (`specificDatePassed`) | assente |
| `overdue` (attesa su appuntamento con via d'uscita) | assente |
| `condition` (attesa finche' una condizione e' vera) | assente |

Non c'e' nessun percorso, nel compilatore, per esprimere «prima di X»: `A.wait` emette
solo `when: "after"`. Un'attesa negativa nel documento cliente **non produce un errore**,
produce il suo opposto — oggi con l'intenzione salvata nel *nome* dello step e
l'approssimazione dichiarata nelle domande aperte dello spec (vedi il riquadro in testa),
ma **senza nessun controllo automatico** che la fermi. Dipende dal fatto che chi scrive lo
spec si accorga di doverlo dichiarare, e la volta che non se ne accorge nessuno dei quattro
livelli protesta: la regola 8 di CLAUDE.md resta pure rispettata, perche' abbiamo davvero
letto uno step `wait` da 7 giorni, ed e' li'.

### La toppa minima, prima di saper scrivere `specific_date`

Far **fermare** il compilatore. `REQUISITI.wait` puo' rifiutare uno spec che chiede
un'attesa relativa a una data (un campo `before`/`anchor`/`when: 'before'` nello spec)
finche' `A.wait` non sa produrla, con il messaggio giusto: *«attesa "prima di X" non
ancora costruibile: `A.wait` emette solo `when: "after"`, quindi il piano direbbe il
contrario del documento»*. E' la stessa forma di gate dei difetti degeneri in
`tests/fixtures/degeneri/`, e vale piu' di un workflow scritto al rovescio. Un caso in
`tests/fixtures/degeneri/` chiude il buco anche contro le regressioni.

## Cosa resta da verificare con un probe vero

In ordine di quanto sbloccano.

1. **Che `attributes.type: "specific_date"` sopravviva al ciclo completo.** Costruire
   lo step con `A.*` e `chain()` — mai a mano, e' la lezione di
   `internal_update_opportunity` — `PUT` + `auto-save`, poi rileggere e confrontare
   campo per campo. Attenzione ai due `400` gia' pagati: `next` **omesso** sull'ultimo
   step, non `null`; e verificare se `specific_date` voglia un
   `workflowsActionType` (le `internal*` lo vogliono; `wait` no, ma questa variante non
   l'abbiamo mai scritta).
2. **Il formato di `specificDate`.** L'esperimento che decide: quattro step identici che
   differiscono solo per quel campo — id del custom field, nome nudo,
   `{{Opportunity.Nome}}`, `opportunity.Nome` — e poi **si guarda quale sopravvive
   diverso dagli altri**. Se il server rilegge tutti e quattro intatti, la risposta non
   viene dall'API: viene dalla UI. Aprire lo step nel canvas e vedere quale dei quattro
   mostra il campo selezionato e quali mostrano il dropdown vuoto. Questa e'
   l'osservazione che conta, e non costa una scrittura in piu'.
3. **`specificDatePassed` e `specificDateStep`.** Provare `next` (osservato) contro i
   candidati, sapendo che il server accetta stringhe inesistenti: serve la rilettura
   **dalla UI**, non dall'API.
4. **`specificTimeHour` su 12 o 24 ore.** Un solo step con `specificTimeHour: 15` e
   `specificTimePeriod: "PM"`: se la UI mostra le 15 il campo e' su 24 ore e
   `TimePeriod` e' decorativo; se mostra le 3 del pomeriggio e' su 12.
5. **`event_start_date`, che potrebbe rendere superfluo tutto il resto.** In
   `docs/ai-builder/actionConfigs.json` esiste un'azione `event_start_date` la cui
   descrizione dice esattamente il nostro problema: *"Use this event to set the Event
   Start Date to a specific day, date, and/or time, which **enables you to use Wait
   events that hold contacts in relation to the day/date/time that you set**"*. Cioe':
   un'azione che imposta l'ancora, e poi un `wait` che ci si riferisce. Se e' cosi', la
   coppia `event_start_date` + `wait` e' probabilmente il meccanismo **sostenuto** di
   GHL per l'attesa relativa a un campo data, e `specificDate` con un nome umano dentro
   e' l'AI che scavalca il meccanismo. Il suo scheletro e' minimale
   (`attributes: {type: "event_start_date"}`, nessun campo), quindi i campi veri li
   sappiamo solo catturando la UI. **Questa e' la prima cosa da guardare**, prima di
   spendere probe su `specificDate`.
6. **`overdue`**, se serve l'attesa "fino alla scadenza dell'appuntamento". Sei valori
   enumerati osservati (vedi `enum-condizioni.md`), ma **a cosa si agganci non e'
   osservato**, e senza quello non e' collegabile.

Il metodo, sotto tutti e sei: su questa API la rilettura via `getWorkflow` distingue
"scritto" da "non scritto", **non** "capito" da "memorizzato come stringa". Per gli
enumerati la fonte piu' economica non e' il tentativo cieco — e' la richiesta che manda
la UI di questa location quando si apre il dropdown. Gli elenchi `nestedDropdownTypes` e
`allowIsOperatorTypes` dentro `actionConfigs.json` dimostrano che quelle liste passano
per la rete: sono catturabili come e' stata catturata la sessione admin.
