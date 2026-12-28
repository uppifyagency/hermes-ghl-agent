# Lo spec dei workflow, senza leggere il codice

Il blocco `workflows` dello spec che legge `node bin/ghl.mjs implement --client <slug>`. Il setup (pipeline,
tag, campi, calendari, form, custom value) sta in `knowledge/spec-setup.md`. Questo
documento lo controlla `tests/spec-workflow.test.mjs`: ogni trigger e passo nominato qui
esiste nel registro (`src/compile/registro.mjs`), e l'esempio compila senza errori.

## Un workflow

`name`, `trigger` (uno solo), `steps` (lista ordinata). Con due o piu' messaggi al
contatto (email, sms, messenger...) lungo uno stesso percorso (i rami sono alternativi e
non si sommano; con un `goto` si contano tutti) serve un passo `goal` in cima alla catena, oppure
`"message_exit": { "mode": "none", "reason": "..." }`: il compilatore non inventa il tag
che interrompe la sequenza.
Ogni workflow esce con **Consenti rientro** e **Consenti piu' opportunita'** accese (`allowMultiple`,
`allowMultipleOpportunity`, `src/ghl/impostazioni-workflow.mjs`): non e' un campo dello spec, e
un contatto con due deal attraversa il workflow due volte. Un passo che non deve ripetersi va
fermato con una condizione nello spec, non spegnendo la spunta.
Due workflow sullo stesso trigger che scrivono al contatto prima della prima attesa fermano `author-check` (`src/compile/eventi-contatto.mjs`); se la fonte li chiede separati, il secondo dichiara `"evento_separato": { "reason": "..." }`.

Con il rientro acceso GHL non ferma un giro fra workflow dopo il primo passaggio. La consegna
fa passare offline un contatto finto in ogni workflow (`src/compile/simulazione-contatto.mjs`:
tag, fase, stato e campi dell'opportunita', assegnatario, `add_to_workflow`) e scrive cio' che
trova nella sezione "Rientri e doppioni". E' solo un avviso: non ferma preflight, scrittura,
ledger o recovery, perche' i workflow restano in draft e chi pubblica legge la consegna. In cima
i giri: "certo" quando ogni condizione sul percorso si valuta sul contatto finto (le attese di
durata nota lo rallentano e non lo fermano), "possibile" quando dipende da qualcosa che la
simulazione non vede: un campo scritto da un passo che non modella (`math_operation`,
`create_update_contact`, `custom_code`, `chatgpt`, un passo con un campo bersaglio), un'attesa
senza durata, la scadenza di un `wait_condition`, una condizione ricontrollata dopo un'attesa,
un `goto` verso un ramo vicino. Poi i messaggi doppi dentro un percorso, poi chi rimanda i
messaggi se l'evento si ripete da fuori, e infine gli avvii che il budget di lavoro ha tagliato.
Non vede: `task`/`task_added`, l'`update_opportunity` che cambia solo il valore, cosa fa il ramo
di arrivo di un `goto` verso un ramo vicino. Lo si prova offline con
`node scripts/simula-contatto.mjs --spec <file>`.

## Un evento, un workflow

Il trigger e' l'evento che la fonte nomina. `appointment` con calendario e stato vale solo se
la fonte nomina un calendario su Acme Agency. Se la fonte dice che la fase si sposta a mano, il
trigger e' `pipeline_stage_entered` su quella fase.

Le comunicazioni che la fonte lega allo stesso evento (conferma, documenti da compilare,
promemoria) stanno in un solo workflow con quel trigger, il principale. Un ciclo di sollecito
che non sta nella sua catena va in un workflow senza trigger proprio, che il principale avvia
con `add_to_workflow`. Un secondo workflow sullo stesso trigger e' ammesso solo se non scrive
al contatto (operazioni interne) o se la fonte chiede workflow separati. Ogni workflow sullo
stesso trigger parte nello stesso istante, quindi cinque workflow sulla stessa fase mandano i
loro messaggi insieme.

## Solleciti di uno stesso evento

Quando un evento chiede piu' documenti al contatto (conferma, privacy, anamnesi) e li
sollecita finche' non sono completati, lo spec ha **un solo workflow sul trigger**. Cinque
workflow sullo stesso trigger mandano sei messaggi nello stesso istante: e' la forma da
evitare.

La forma da usare e' quella che il revisore umano costruisce a mano, ed e' leggibile da chi
modifica il workflow dopo la consegna:

1. Il workflow sull'evento fa un `if_else` sulle checkbox dei documenti, con un ramo per
   combinazione (con due documenti: mancano entrambi, manca il primo, manca il secondo,
   completi).
2. Ogni ramo manda **un** messaggio con la conferma e i soli documenti mancanti.
3. Nello stesso ramo, un `add_to_workflow` per ogni documento mancante avvia il suo
   sollecito.
4. Ogni sollecito e' un workflow con trigger `manual` che comincia con `find_opportunity`
   (il compilatore scrive `"input_trigger_params": false`, quindi l'opportunita' non arriva
   col contatto), poi cicla con `wait_condition` sulla propria checkbox e `goto`.

Spec di riferimento: `specs/test-location.solleciti-evento-C.run-SEC.json`, scritto in draft su
test-location e riletto (3/3 conformi, 20/10/2026). La forma non dipende da come GHL valuta una
checkbox gia' esitata, perche' il sollecito entra solo col documento mancante.

Con due documenti mancanti il contatto riceve due solleciti per giro, uno per documento. Un
giro unico che ricorda insieme i soli documenti mancanti si scrive in un workflow solo, con
`wait_condition` da un minuto usati come controlli e `goto` al `wait` del giro
(`specs/test-location.solleciti-evento-E.run-SEE.json`). Non usarla per i clienti: non e'
provata a runtime (dipende dal `met` su una checkbox gia' esitata) e i controlli annidati
non si leggono quando il cliente modifica il workflow.

Il conteggio "messaggi all'ingresso" somma il workflow sul trigger e i passi degli aiutanti
raggiunti con `add_to_workflow` prima della loro prima attesa. Un aiutante `manual` non e'
un secondo workflow sullo stesso trigger.

## Trigger, per `kind`

| kind | campi |
|---|---|
| `pipeline_stage_entered` | `pipeline`, `stage`; `status` facoltativo: open (default), won, lost, abandoned, any. Tutti e cinque provati con `prova-voce` il 23/09 |
| `tag_added` | `tag` |
| `form_submitted` | `form`, oppure `"anyForm": true` |
| `contact_created`, `payment_received` | nessuno |
| `appointment` | `calendar` (o `"anyCalendar": true`), `status`: new, confirmed, cancelled, showed, noshow, invalid. `enroll` facoltativo, chi entra: `"contact"` (default), `"guests"` (solo ospiti), `"contact_and_guests"`; altri valori sono un errore. `status: "new"` su un calendario a conferma automatica (setup senza `auto_confirm: false`, o `autoConfirm` letto dalla discovery) e' un errore: la prenotazione dal widget nasce `confirmed` |
| `customer_appointment` | `calendar` (o `"anyCalendar": true`). `enroll` e' un errore: per gli ospiti usa `appointment` |
| `mailgun_email_event` | `event`: opened; `"any": true` obbligatorio (su qualunque email) |
| `contact_changed` | `field`: assignedTo, oppure il nome di un campo CHECKBOX del contatto con `option` (l'opzione) ed `event`: `"selected"` (spuntata) o `"deselected"` (tolta). Uno per workflow: se la fonte dice cosa fare quando la casella viene spuntata e quando viene tolta, scrivi due workflow. Per spostare la pratica solo se e' ancora in una fase: `find_opportunity` con `pipeline` e `status: "open"`, e nel ramo `found` un `if_else` con `{ "pipeline": "P", "stage": "F" }`. Altri campi del contatto non hanno una forma catturata |
| `opportunity_changed` | nessuno: il trigger catturato e' ampio e scatta a ogni modifica, anche quelle fatte da altri workflow. Filtra il campo con `if_else` o `wait_condition`, e se il workflow sposta la fase aggiungi, nello stesso ramo di `if_else`, una seconda condizione con la fase di partenza, `{ "pipeline": "P", "stage": "F" }`, cosi' una modifica successiva non lo riporta indietro (non in `wait_condition`: li' la fase non viene letta). Una checkbox non si azzera: `update_opportunity_field` vuole una lista non vuota |
| `invoice` | `status`: paid |
| `reputation_review_received` | `ratingRange`: due interi ordinati fra 1 e 5; filtro `review.rating` con operatore `between`. Forma riletta dalla fonte: `[1, 3]`. |
| `opportunity_created` | `pipeline` |
| `opportunity_status_changed` | `pipeline`, `status`: open, won, lost |
| `opportunity_decay` | `pipeline`, `days` (intero >= 1) |
| `birthday_reminder`, `task_due_date_reminder` | `daysBefore` facoltativo (intero >= 1) |
| `custom_date_reminder` | `field` (campo data del contatto), `daysBefore` facoltativo |
| `task_added`, `customer_reply` | `"any": true` (un filtro piu' stretto non ha forma catturata) |
| `trigger_link` | `linkId` (il link della location; senza filtro non si collega) |
| `scheduler_trigger` | `cron` a cinque campi, minuto singolo: `"0 9 1 * *"` (il primo del mese alle 9). Non iscrive contatti: i passi ammessi sono solo `internal_notification`, `task`, `webhook`, `custom_webhook`, `update_custom_value`, e ogni altro passo e' un errore, rami (`if_else`, multi-path) e attese compresi. Per auguri o messaggi a tutti i contatti in un giorno fisso usa `manual` e una riga nella checklist manuale per lanciarlo dalla smart list quel giorno |
| `inbound_webhook` | nessuno; URL e mappatura si fanno nell'editor (riga in checklist) |
| `manual` | nessuno: niente trigger, riga in checklist |

`appointment_status` e' un errore esplicito: usa `appointment`. Un valore fuori dagli
insiemi sopra ferma la run: e' cio' che e' stato scritto e riletto, non tutto cio' che GHL ha.

## Update opportunita' fuori contesto

Il registro completo e' `knowledge/trigger/contesto-opportunita.md` e la classificazione
usata dal compilatore e' in `src/compile/trigger/contesto-opportunita.mjs`. I trigger di
fase, creazione, modifica, stato e decadimento opportunita' portano gia' l'opportunita'. Gli altri
trigger governati portano il contatto o l'evento, ma non l'opportunita'.

`opportunity_changed` conserva la pratica dell'evento per `update_opportunity` e
`update_opportunity_field`, anche nei rami annidati. Il compilatore non inserisce un
`find latest` che possa selezionare un'altra pratica dello stesso contatto. Lo sostiene
il contratto documentato di [Opportunity Changed](https://help.gohighlevel.com/support/solutions/articles/155000000886-workflow-trigger-opportunity-changed)
insieme alla nuova [Update Opportunity](https://help.gohighlevel.com/support/solutions/articles/155000004753-workflow-action-update-opportunity),
emessa da entrambi gli adapter col tipo API <code>internal_update_opportunity</code>
(non e' un tipo DSL da scrivere nello spec). Il golden con una
nota e i test del compilatore non provano il firing del draft.

Per un `update_opportunity` sotto un trigger senza contesto, il compilatore inserisce
automaticamente un `find_opportunity` con la pipeline dell'update e `status: "open"`:
cerca solo le pratiche aperte del contatto in quella pipeline, nella forma
`__customInputFields__` del find esplicito con stato. Prima del 09/12 usciva `latest` con
la sola pipeline, che prende anche una pratica chiusa piu' recente. Ogni find
inserito scrive in checklist quale pratica sceglie (la piu' recente aperta nella
pipeline: con due pratiche aperte dello stesso contatto puo' non essere quella
dell'evento), oltre alla riga NON VERIFICATO sul filtro di stato. Un update senza
`pipeline` sotto questi trigger e' un errore: nomina `pipeline` e `stage`, o scrivi tu il
find con `pipeline` e `status: "open"` e metti l'update nel ramo `found`. Non scrivere il
find nello spec per il caso con la pipeline. Se il find e' gia' nello spec, l'update nel
ramo `found` non viene duplicato.

Il seguito viene copiato nei due rami: `found` contiene update e seguito, `not_found`
contiene il solo seguito. GHL non richiude i multi-path, percio' questa forma impedisce
che SMS, email, task o altri passi successivi spariscano quando non esiste
l'opportunita'.

Il fallback descritto vale per i trigger legacy classificati senza contesto.
`update_opportunity_field` e l'alias `update_opportunity_custom_field` richiedono invece
contesto gia' presente o un `find_opportunity` esplicito nel ramo `found`; in assenza
producono un errore, senza ignorare l'update. Il find governato seleziona `latest` del
contatto, con pipeline facoltativa: non identifica la pratica esatta dell'evento.
Usarlo esplicitamente significa scegliere quella selezione, non provare l'identita'.

Una precedente `create_opportunity` o `internal_create_opportunity` non concede contesto
all'update e non autorizza un find implicito della pratica appena creata. Il contratto
dell'update indica come selettore il Find o l'opportunita' del trigger. Per aggiornare
esattamente una nuova pratica serve una risoluzione con identita' verificata.

## Passi

Ogni passo ha `type` e `name`. I campi obbligatori di ogni tipo stanno nei `requisiti` della
sua voce: un campo che manca e' un errore bloccante (regola 7), mai un default. Per
vedere un passo compilabile di ogni tipo apri `tests/fixtures/golden-askai/casi/<type>.json`
(`passi`); l'elenco completo, con lo stato di ogni voce, e' in
`knowledge/azioni/parita-askai.md` § Stato per voce.

I nomi si scrivono come nell'inventario e diventano id: pipeline, fase, tag, utente
(`assignTo`, `user`), calendario, form, campo custom, custom value, workflow
(`add_to_workflow`). Un nome che non esiste e' un errore. Una persona che non e' utente
della location va in `setup.user_map`.

Destinatario dinamico e piu' destinatari (23/09/2026), per `internal_notification` e
`task`:
- `"assignTo": "contact_owner"` manda al proprietario del contatto. Il letterale GHL
  cambia per voce: la notifica scrive `userType: "assign"` con
  `assignedOwners: ["contact_owner"]`, il task scrive
  `assignedTo: "contact.assigned_user"`. Catture: `artifacts/test-location/ui/noti-final-*`,
  `noti-owner-opz-*`, `task-save-*`. La forma della notifica app e' dedotta da quella
  email e provata con `prova-voce`, non catturata dall'editor.
- Un array di nomi (`"assignTo": ["Mario Rossi", "Anna Bianchi"]`) vale solo per
  `internal_notification`: tutti gli id finiscono in `selectedUser`. Il task ha un solo
  assegnatario, e un array e' un errore.
- Un nome insieme a `"contact_owner"` nello stesso passo e' un errore: nell'editor sono due
  scelte alternative ("Particular user" o "Assigned owners"), non un elenco.
- `"task_assignee"` non esiste in GHL ed e' un errore di compilazione. L'editor non lo offre
  nemmeno con un trigger dei task: la tendina "Assigned owners" ha solo "Contact owner"
  (prova del 24/09 con `task_due_date_reminder`, `artifacts/test-location/ui/task-owners3-*`).

Attesa fino a una data dell'opportunita' (05/11/2026): `{ "type": "wait", "opportunityDate":
{ "field": "forecast_expected_close_date", "when": "before", "days": 7 }, "ifPassed": "next" }`
aspetta fino a 7 giorni prima della chiusura prevista; `"when": "on"`, senza `days`, fino al
giorno stesso. `days` e' un intero da 1 a 365; `after`, ore e minuti non sono provati. Il solo
campo provato e' la chiusura prevista (`{{opportunity.forecast_expected_close_date}}`): un campo data custom dell'opportunita' e' un
errore, perche' il suo merge tag nella data dinamica non e' provato. Vuole un'opportunita' in
contesto: un trigger che la porta (fase, creazione, stato, modifica, decadimento) o il ramo
`found` di un `find_opportunity`. Nel ramo `not_found`, o con un altro trigger, e' un errore.

Passi che guardano il trigger: `wait` con `appointment` vuole un trigger `appointment` o
`customer_appointment`, `wait` con `overdue` (scadenza di una fattura) vuole `invoice`.
Altrimenti errore: il server salva, e a runtime non aspetta niente. Se il momento
dell'attesa e' gia' passato, `ifPassed` decide: senza, vale `skip` (salta email, SMS e
chiamate fino alla prossima attesa, regola dei revisori del 29/10/2026); `next` e `exit`
solo se la fonte li chiede. Le azioni IVR, i
messenger interattivi e `respond_on_comment` senza il trigger della UI danno un avviso.

Campi custom nei testi (`body`, `subject`, `html`, `title`): si citano per nome con
`[[CAMPO: <nome esatto del campo>]]`, mai con la chiave. Il campo puo' stare in
`inventory.customFields` o in `setup.custom_fields` della stessa run. Il compilatore scrive il
merge tag con il `fieldKey` letto dalla location: `[[CAMPO: Indirizzo di partenza]]` diventa
`{{opportunity.indirizzo_di_partenza}}`. La chiave non si deduce dal nome, perche' GHL toglie
gli accenti senza traslitterare. Un campo creato dal setup della stessa run ha la chiave solo
dopo il POST: in dry-run il riferimento resta com'e' e la preview lo elenca in «Campi risolti
all'apply». In apply il compilatore lo risolve contro l'inventario riletto. Un riferimento
rimasto aperto non arriva mai a un PUT. I cinque UTM standard esistono su contatto e opportunità
con lo stesso nome: citati per nome sono quelli del contatto, per id quelli dell'opportunità. Un nome che non esiste e' un errore, che propone i
nomi vicini.
- I merge tag standard restano scritti come merge tag: `{{contact.first_name}}`,
  `{{contact.phone}}`, `{{contact.email}}`, `{{contact.name}}`, `{{opportunity.monetary_value}}`.
  Il compilatore li confronta con gli standard letti dalla location (`standardFields`). Una
  chiave `contact.` o `opportunity.` che la location non conosce e' un errore.
- `{{contact.x}}` o `{{opportunity.x}}` scritto a mano per un campo custom compila solo negli
  spec storici. Nello spec dell'autore e' un errore, e la correzione e' `[[CAMPO: <nome>]]`.
- `[[DA CONFERMARE: ...]]` resta per i fatti che la fonte non da'. Non serve per un campo
  che esiste o che il setup crea.

Variabili fra passi: `{{custom_code.1.output.x}}`, `{{math_operation.1.result}}`. Il
numero e' lo `stepIndex`: si conta per tipo da 1, nell'ordine del workflow, scendendo nei
rami. Deve indicare un passo che viene prima sullo stesso percorso, o la run si ferma.

## Rami

Nello spec i rami sono sempre `branches`, una lista di `{ ..., "steps": [...] }`. Il passo
che biforca e' l'ultimo della sua catena: i rami non si richiudono, cio' che segue va
dentro un ramo.

- `if_else`: almeno due rami; ognuno ha `name` e `conditions` (in AND) oppure la
  scorciatoia `hasTag` / `notHasTag`. Condizioni: `{ "tag": "x" }`, `{ "notTag": "x" }`,
  `{ "pipeline": "P", "stage": "F" }`, `{ "opportunityStatus": "open", "operator": "!=" }`,
  `{ "lastAppointment": "has_no_value" }`. Per i custom field usa `{ "opportunityField": "...", "operator": "...", "value": "..." }` oppure `contactField` con la stessa forma. L'operatore dipende dal `dataType` del campo nell'inventario:
  a opzioni (SINGLE_OPTIONS, RADIO, CHECKBOX, MULTIPLE_OPTIONS) `"selected"` | `"not_selected"` (sinonimi `"contains"` | `"not_contains"`) con un'opzione esistente;
  testo o numero (TEXT, LARGE_TEXT, NUMERICAL) `"=="` | `"!="` col valore **sempre come stringa**, anche per un numero:
  `{ "opportunityField": "Numero rate", "operator": "==", "value": "3" }` (caso `if_else-campo-numero`);
  qualunque tipo `"has_value"` | `"has_no_value"` senza `value`. `>`, `>=`, `<`, `<=` e `between` su un
  campo custom non sono ammessi finche' nessuno li prova. Il compilatore risolve modello, id e
  opzioni e scrive l'id nudo del campo, come la UI.
  Giorno e ora correnti: `{ "dateTime": "day_week", "operator": "==", "value": "weekend" }`
  (o `"weekday"`) e `{ "dateTime": "time", "operator": "<" | ">=", "value": 9 }`, con l'ora
  intera da 0 a 23. Altri sottotipi, operatori o valori sono un errore finche' non li prova
  nessuno. `"match": "any"` sul ramo mette le sue condizioni in OR (almeno due); senza, o con
  `"all"`, sono in AND. Fuori orario: un ramo `"match": "any"` con weekend, `< 9` e `>= 18`, e
  un ramo "In orario" con weekday, `>= 9` e `< 18` (caso `if_else-data-ora`). `time < 0` e
  `time >= 0` sono un errore (mai vero, sempre vero), come una chiave diversa da `dateTime`,
  `operator` e `value`. Oltre dieci rami il compilatore nega i rami a gruppi di nove per
  costruire la continuazione: un ramo in OR, o con una condizione `dateTime`, deve stare fra gli
  ultimi rami, che non si negano (l'errore dice quanti). La checklist della consegna riporta
  ogni ramo in OR e ogni condizione `dateTime` come NON VERIFICATO: nessuno ha visto scattare
  un segmento OR, ne' provato il fuso orario del confronto. Dentro un ramo di `if_else` non stanno ne'
  `goal` ne' `goto` (il server rifiuta i passi che non sono una linea diritta dentro
  un `router`, "remove Go To and Goal steps"); un `goto` dentro un'uscita di
  multi-path invece si', vedi sotto.
- Multi-path, uscite fisse scelte con `when`: `find_opportunity` e `find_contact`
  (`found`, `not_found`), `wait_condition` (`met`, `timeout`). `workflow_split`: rami
  con `name` e `percent`. `ivr_gather`, `conversation_ai` e i messenger interattivi
  hanno rami propri: forma in `casi/<type>.json`.
- `find_opportunity` prende la piu' recente del contatto, anche chiusa. Con `"pipeline"` e
  `"status": "open"` cerca solo una pratica aperta di quella pipeline: `found` e' "ce n'e'
  una aperta", `not_found` "nessuna aperta". "open" e' l'unico stato provato, e solo insieme
  alla pipeline. Provata e' la forma tenuta dal server; che una chiusa piu' recente non conti
  e' dedotto, l'esecuzione non e' provata.
- `wait_condition` accetta anche `opportunityField` o `contactField`, `operator` e
  `value`, oltre a `timeout` e ai rami `met` e `timeout`. Usa lo stesso vocabolario
  delle condizioni del router e permette un ciclo con `goto` nel ramo di timeout.
- **Ramo vuoto**: un'uscita di multi-path che lo spec non nomina esiste lo stesso sul
  canvas, senza passi. Un ramo nominato puo' terminare senza passi solo dichiarando
  `"allowEmptyExit": true` oppure `"end": true`; senza la marca e' un errore bloccante.
  `steps` assente sul ramo, o di un tipo che non e' una lista, resta un errore. Vale
  anche per `implement`/`plan`/`apply`: il workflow deve avere almeno un passo che fa
  qualcosa, contato anche dentro i rami e dopo i passi tolti da `dropUnresolved`.
- **`goto`** (23/09/2026): `{ "type": "goto", "to": "<name del passo bersaglio>" }`.
  Salta a un passo scritto PRIMA di questo punto nello stesso workflow — mai in
  avanti, mai a un nome che non esiste — e si ferma se non e' l'ultimo della sua
  catena (e' un salto, cio' che segue non verrebbe mai eseguito da li'). Il
  bersaglio si nomina col suo `name`, lo stesso campo che ogni passo gia' porta: non
  serve un `label` a parte. Con piu' passi con lo stesso nome risolve al piu'
  vicino, non al primo del documento. Un `goto` all'indietro (verso un passo che sta
  a monte sullo stesso percorso, formando un ciclo) senza un `wait` da qualche parte
  nel ciclo e' un errore bloccante: senza attesa il ciclo si ripeterebbe senza mai
  fermarsi. Va bene dentro un'uscita di multi-path (`find_opportunity`,
  `find_contact`, `workflow_split`: il caso del documento ERA, "Not Found: crea
  l'opportunita', poi vai al primo passo di invio SMS"); **non** dentro un ramo di
  `if_else` (vedi sopra). Forma catturata dal vivo sull'editor di test-location, non da
  un probe API: `{ "type": "goto", "attributes": { "targetNodeId": "<id>", "type":
  "goto" } }`, senza `next`. Provato due volte (catena semplice, e dentro l'uscita
  "not_found" di un `find_opportunity` verso un passo dell'uscita "found"),
  entrambe scritte e rilette identiche.

## Esempio completo

Nomi della fixture `tests/fixtures/inventory.json`: si copia la forma, non i nomi.

```json
{
  "name": "Preventivo da creare",
  "trigger": { "kind": "pipeline_stage_entered", "pipeline": "Gestione Lead Commerciali", "stage": "Preventivo da creare" },
  "steps": [
    { "type": "wait", "name": "Attendi un giorno", "value": 1, "unit": "days" },
    {
      "type": "find_opportunity",
      "name": "Cerca l'opportunita'",
      "branches": [
        {
          "when": "found",
          "steps": [
            {
              "type": "if_else",
              "name": "Gia' cliente?",
              "branches": [
                {
                  "name": "Cliente",
                  "conditions": [{ "tag": "cliente" }],
                  "steps": [
                    { "type": "task", "name": "Richiama", "title": "Richiama il cliente", "body": "Preventivo pronto", "assignTo": "Piero t", "dueDateMinuti": 1440 }
                  ]
                },
                {
                  "name": "Nuovo",
                  "conditions": [{ "notTag": "cliente" }],
                  "steps": [
                    { "type": "sms", "name": "Avviso", "body": "Ciao {{contact.first_name}}, il preventivo arriva domani." }
                  ]
                }
              ]
            }
          ]
        },
        {
          "when": "not_found",
          "steps": [{ "type": "add_contact_tag", "name": "Senza opportunita'", "tags": ["checkup-interessato"] }]
        }
      ]
    }
  ]
}
```

## Ricette

Una ricetta e' un pezzo di spec gia' pronto per un requisito che torna spesso, fatto solo di
voci che il compilatore scrive. Le ricette sono fra gli esempi del catalogo dell'autore, col
campo `recipe` che dice quando usarle; compilano offline e ognuna e' stata salvata, validata
e riletta su test-location. Si copia la forma e si mettono nomi, testi, tag e tempi della fonte.
Il tag di una ricetta va in `setup.tags`.

| La fonte chiede | Ricetta |
|---|---|
| una risposta automatica a chi scrive fuori orario, senza ripeterla a ogni messaggio (di nuovo solo dopo un messaggio in orario) | `ricetta-fuori-orario` |
| di non aprire una seconda richiesta se il contatto ne ha gia' una in corso | `ricetta-crea-se-non-aperta` |
| che promemoria o solleciti di una pratica si fermino quando e' vinta, persa o spostata | `ricetta-ancora-aperta-dopo-attesa` |
| avvisi a N giorni da una scadenza della pratica, e il giorno stesso | `ricetta-promemoria-data-opportunita` |
| notifica o task al referente del reparto o della pratica, scelto da un campo dell'opportunita' | `ricetta-referente-per-reparto` |
| di avvisare se il contatto non ha prenotato (di nuovo) entro un tempo dal messaggio col link | `ricetta-nuova-prenotazione` |
| lo stesso calendario per pratiche di piu' pipeline o reparti (il reparto lo dice un campo del contatto che il modulo del calendario compila, la domanda va in checklist manuale) | `ricetta-calendario-condiviso` |

- Il compilatore non interrompe un workflow gia' partito. "Fermati appena si chiude" si
  costruisce con un `if_else` su `opportunityStatus` (o `{pipeline, stage}`) dopo ogni `wait`,
  con il passo successivo nel solo ramo aperto. La condizione vuole una pratica in contesto:
  un trigger di opportunita' o il ramo `found` di un `find_opportunity`.
- "Solo se non ce n'e' una aperta" e' `find_opportunity` con `"status": "open"`: senza il
  filtro, una pratica chiusa piu' recente di una aperta fa creare un doppione.
- `lastAppointment` dice se c'e' *mai* stato un appuntamento, non se ne ha prenotato uno
  nuovo: per "se non ha prenotato di nuovo" si usa `ricetta-nuova-prenotazione`.
- I promemoria a data vanno solo sulla chiusura prevista (campo forecast_expected_close_date). Una
  data custom dell'opportunita' e' un errore del compilatore, e anche Ask AI la sceglie solo
  dalla UI: resta nella checklist manuale, non in `askai_reserve`.

Quando un requisito va in workflows, in `askai_reserve` o nella checklist lo dice la regola
della riserva nelle istruzioni dell'autore, la stessa che legge il revisore.

## Riserva Ask AI per capability non governate

Dichiara una lista opzionale `askai_reserve`. Ogni voce rappresenta un workflow separato riferito a una richiesta della fonte: `name`, `source_section`, `reason` e `prompt` sono stringhe obbligatorie. Il prompt descrive in linguaggio umano la singola capability e gli asset reali disponibili. Non contiene fence Markdown; non include un prefisso run nel nome. L'orchestratore applica il prefisso e usa una run riserva separata, per esempio BR per B. Mantieni anche la configurazione e gli eventi mancanti nella checklist umana. Non inventare payload interni o type string.

Una voce crea sempre un workflow nuovo: il prompt di riserva comincia con "Crea un workflow chiamato ...". Una voce che chiede di configurare, modificare o completare un workflow esistente o il principale ("Configurazione draft interna del principale Rogito fissato ...") e' un errore del preflight, perche' Ask AI ne creerebbe un secondo con i messaggi doppi. La modifica va nel workflow governato se il compilatore la scrive, altrimenti nella checklist manuale. Nominare il principale come contesto ("il principale crea gia' il task") e' ammesso.

Il prompt nomina un avvio che la location ha (pipeline e fase, stato, tag), cita solo tag presenti anche in `setup.tags`, usa SMS dove la fonte dice WhatsApp e non chiede passi disabilitati: dettagli e casi in `.claude/skills/agency-ghl-prompts/SKILL.md`, sezione "Come si scrive il prompt di riserva".

Le risorse non collegate su una location nuova sono configurazioni pendenti, non richieste da dare ad Ask AI. La riserva produce prove e candidati per l'apprendista; i suoi workflow non entrano automaticamente nel conteggio verificato della lane deterministica. Un'interruzione con effetto incerto non ripete la scrittura in automatico. `askai-reserve.run-<RUN>.json` registra binding, digest del prompt e stato.

## Nomi e cartelle delle nuove run

`name` contiene il nome della fonte, senza numero di fase e senza prefisso di run.
Il codice calcola il nome CRM prima di compilare riferimenti, riserve e consegna.
I nomi numerati a mano come `01. Nome`, `01.1 Nome` o `!01. Nome` sono errori nei nuovi spec.
I riferimenti `add_to_workflow` e `remove_from_workflow` continuano a usare il nome logico nello spec.
Sono riconosciuti anche il nome CRM finale e l'alias storico `[RUN] Nome` verso un fratello della stessa run.

Per `pipeline_stage_entered`, pipeline e fase provengono dal trigger.
Per un workflow collegato a una fase con un altro trigger, dichiara il collegamento esplicito.
Lo stesso campo è ammesso sulle voci `askai_reserve`.

```json
{
  "name": "Nuovo lead - Form sito",
  "fase": { "pipeline": "Processo Pre-Visita", "stage": "Nuovo lead" },
  "trigger": { "kind": "form_submitted", "form": "Form sito" },
  "steps": [{ "type": "add_notes", "body": "Lead dal sito" }]
}
```

Ogni pipeline riparte da `01`. Il numero è la posizione della fase sul CRM, con le nuove fasi di setup aggiunte in coda.
Una fase vuota conserva la sua posizione. Il principale è un workflow `pipeline_stage_entered` con nome uguale alla fase, oppure il primo nel documento.
Il principale prende `NN. Nome`. I collegati della fase prendono `NN.1 Nome`, `NN.2 Nome`: i workflow che il principale avvia con `add_to_workflow`, le operazioni interne e i workflow con un altro trigger e `fase`.
Un secondo `pipeline_stage_entered` sulla stessa fase, ammesso solo nei casi di "Un evento, un workflow", prende un `NN.x` prima dei collegati.
Ogni gruppo mantiene l'ordine del documento. Una fase con soli collegati parte da `NN.1`.
Se una fase contiene workflow di entrambe le lane, ogni voce del gruppo diversa dal principale deve avere `source_order` numerico e distinto, oppure un `source_section` con `riga N` o `righe N-M` il cui primo numero sia distinto.
Il principale con il nome della fase prende `NN.` per nome e resta fuori dal confronto. Due voci con lo stesso primo numero di riga fermano implement: il preflight dell'autore lo segnala come `layout:`.
`source_order` è la posizione nel documento, non il numero del workflow.
I nomi finali devono essere univoci anche tra pipeline diverse. In caso di omonimia aggiungi al nome logico una distinzione presente nella fonte.

Il prefisso resta davanti, per esempio `[AI1] 01. Nuovo lead`.
I workflow numerati nascono nella cartella con il nome esatto della pipeline.
Quelli senza pipeline o fase mantengono il nome senza numero e nascono in `Altre automazioni`.
Una cartella con nome esatto unico viene riusata. Cartelle omonime ambigue fermano la creazione.

Il manifest congela la tabella `workflowLayout` alla prima run.
Una ri-run riusa nomi e cartelle anche se l'ordine live delle fasi cambia.
Un manifest storico senza tabella conserva i nomi precedenti e non sposta i workflow.
Ricevute applicate senza manifest bloccano l'adozione automatica del nuovo schema.
`compile()` senza layout conserva il formato logico per analisi offline. I percorsi mutanti gli passano sempre il layout del manifest.

La lista interna drena ogni cartella fino alla pagina vuota o a `hasMore: false`. Il solo conteggio non prova la fine, perché GHL può escludere le directory dal totale.
La nuova riserva Ask AI verifica i byte dei prompt e la corrispondenza completa tra nomi e cartelle prima di aprire il browser.
