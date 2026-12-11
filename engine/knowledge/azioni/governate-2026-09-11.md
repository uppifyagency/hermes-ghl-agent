# Campagna capabilities e primo lotto governato — 11/09/2026

## Scope e metodo

Location di test `test-location`, autorizzata in `locations.allow.json` con
`allowWrite: true`. La campagna ha interrogato il catalogo aggiornato e ha provato tutte le
**371 azioni visibili su 388**; 17 sono marcate nascoste dal catalogo e non sono state
incluse.

Comando:

```bash
node bin/ghl.mjs probe-azioni --client test-location --tutte --tentativi 8
```

Ogni azione è stata provata in un solo workflow usa-e-getta in draft, con:

```text
PUT workflow
→ PUT auto-save
→ POST commit-auto-save
→ GET read-back
→ validate-workflows
```

Nessuna pubblicazione e nessun contatto sono stati coinvolti. Il workflow di prova è stato
cancellato alla fine; `node bin/ghl.mjs audit --client test-location` non mostra alcun `[SCARTO]`.

Prove:

- referto grezzo: `artifacts/test-location/azioni/referto.json`;
- log completo: `artifacts/test-location/probe-azioni-tutte.log`;
- forme aggiornate: `knowledge/azioni/provate-live.json`;
- mappa location: `knowledge/azioni/capacita-location.json`.

## Risultato della campagna

| Esito | Quantità | Significato |
|---|---:|---|
| `piena` | **85** | scritto, commit effettuato, riletto senza differenze, validator `ok` |
| `rifiutata` | **286** | il server ha indicato un requisito, un asset o una forma non soddisfatta |
| totale visibile | **371** | azioni effettivamente provate |

Fra le 286 rifiutate:

- **241** dipendono da asset/integrations assenti sulla location di test;
- **10** da una forma di valore non ancora risolta;
- **9** da un campo obbligatorio non ancora risolto;
- **2** da struttura ad albero;
- **24** hanno causa non classificata dal prober e restano da analizzare.

Per le 85 `piena`:

- ultimo tentativo: `PUT 200` + `auto-save 200` + `commit 200`;
- validator GHL non valido: **0**;
- read-back con differenze: **0**;
- commit falliti: **0**;
- non materializzate: **0**.

Il referto per azione può contenere tentativi precedenti rifiutati: la prova va letta
nell'ultimo elemento di `dettaglio.tentativi`, non nel primo. La campagna precedente aveva
contato come `piena` anche casi con `auto-save 422`; quel verdetto è stato invalidato e non
va più usato.

Questa è una certificazione della forma e della materializzazione del payload. Non prova
ancora l'effetto su un contatto reale: il test resta in draft e non viene pubblicato.

## Primo lotto collegato al compilatore

Sono stati aggiunti quattro adapter deterministici, con requisiti bloccanti e test offline:

1. **`update_contact_field`**
   - spec: `fields: [{field: <nome o id>, value: <valore>}]`;
   - risolve il campo contro l'inventario `customFields` della location;
   - scrive `field`, `title`, `type` e `actionType: update_field_data` nella forma GHL;
   - rifiuta campo o valore mancanti e impedisce di usare campi `opportunity` come contact.

2. **`dnd_contact`**
   - spec: `mode: enable | disable`;
   - collega solo il DND globale, che è la forma provata;
   - `enable_specific` e `disable_specific` restano bloccati finché non viene provato
     l'insieme dei canali specifici.

3. **`contact_engagement_score`**
   - spec: `operator: Add | Subtract`, `points` intero positivo;
   - emette l'involucro `workflowsActionType: INTERNAL` richiesto dal server.

4. **`generate_booking_link`**
   - spec: `calendar: <nome o id>`;
   - risolve il calendario della location;
   - emette `calendars_generate_one_time_booking_link` con `calendarId` e involucro
     `INTERNAL`.

Verifica locale:

```text
npm test → 56/56 passati
```

Il set operativo passa da **16 a 20 adapter/action families governati**. Il conteggio è
del percorso del compilatore, non del catalogo GHL: alias dello spec e strutture come
router/goal vengono trattati separatamente dai type server.

Lista canonica dei 20 adapter/action families:

```text
email · sms · wait · add_contact_tag · remove_contact_tag · add_notes
 task-notification · internal_notification · internal-add-opportunity-owner
 create_opportunity · custom_code · remove_from_workflow
 internal_update_opportunity · assign_user/assign_contact · workflow_goal
 update_contact_field · dnd_contact · contact_engagement_score
 generate_booking_link
```

`if_else`/`router` è un adapter strutturale ad albero già governato, ma non viene contato
come action family aggiuntiva. Per `assign_user/assign_contact`, i due significati
(proprietario opportunità e assegnatario contatto) restano distinti nello spec anche quando
GHL usa type vicini.

## Cosa non viene ancora collegato

- `remove_opportunity`: la forma è materializzata, ma l'azione è distruttiva e può
  rimuovere opportunità reali; serve uno spec esplicito e una prova su dati di test dedicati.
- `update_appointment_status`: la forma minima passa, ma la UI bundle richiede anche
  `category`; va fatta una prova mirata prima del collegamento.
- `find_opportunity` e `workflow_split`: richiedono una struttura di rami e ID coerenti,
  non un semplice step lineare.
- AI actions e Conversation AI: la forma può essere certificata, ma il comportamento
  semantico non è quasi deterministico senza una policy sull'output.
- Azioni con OAuth o asset esterni: restano candidate riattivabili quando il cliente
  collega Notion, Asana, WhatsApp, Stripe, ecc.; il rifiuto attuale non prova che l'azione
  sia impossibile.
- `piena` non significa “pronta per una consegna” finché non esistono adapter, requisiti,
  resolver, test e review semantica dello spec.

## Ordine successivo consigliato

1. prova mirata di `update_appointment_status` con `category` e tutti gli enum;
2. collegamento dell'azione appuntamento se la prova resta conforme;
3. `math_operation` ed `event_start_date`, se la loro forma è sufficientemente chiusa;
4. follower di contatto/opportunità e azioni company, con resolver per gli ID;
5. `find_opportunity` / `workflow_split` dopo una prova visuale dell'albero;
6. integrazioni esterne solo dopo che l'account di test possiede davvero l'asset richiesto.
