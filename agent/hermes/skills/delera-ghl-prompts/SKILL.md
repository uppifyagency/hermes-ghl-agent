---
name: delera-ghl-prompts
description: Genera lo spec JSON (setup + workflow) da consegnare a `node bin/ghl.mjs implement --client <slug>`, partendo da un documento strategico Delera, nella forma di `knowledge/spec-setup.md` e `knowledge/spec-workflow.md`. Usa SEMPRE questa skill quando l'utente carica o cita un documento strategico, parla di onboarding di un cliente Delera, di pipeline, automazioni o workflow su GHL o HighLevel, o chiede di trasformare un documento in uno spec o in automazioni per il CRM, anche se non dice esplicitamente skill o spec.
---

# Delera → Spec GHL

Trasforma un documento strategico Delera nello **spec JSON** che `node bin/ghl.mjs implement --client <slug>`
scrive sul CRM: un file solo, con l'inventario di setup (pipeline, campi, calendari, form) e i
workflow gia' completi, passi compresi. Obiettivo: l'operatore lancia `implement` in dry-run,
poi `--apply`, e legge la consegna (`artifacts/<slug>/delivery.run-<RUN>.md`); non incolla piu'
niente a mano in nessun builder.

⚠ **Dal 23/09/2026 questa skill non scrive piu' prompt per il Workflow AI Builder come via
normale.** Quella lane e' stata dismessa: rispondeva `200` a trigger scritti per nome, e
`validate-workflows` li respingeva in lettura, su 9 workflow su 10 nell'ultima prova reale. Il
builder resta una **riserva esplicita**, solo per una voce che il compilatore non sa ancora
fare: vedi in fondo "Quando serve ancora un prompt per Ask AI".

## Fonti: il documento per cosa fare, la location per come si chiama

- **Quali workflow, quanti, con quali passi: solo il documento** (piu' `NOTE.md`, se c'e').
  Handoff, log e artifact di run precedenti non sono una fonte: il 22/09 un handoff di una run
  cancellata ha portato i workflow di ERA da 15 a 18.
- **Come si chiamano pipeline, fasi, calendari, form e persone: la location**, se c'e'
  l'inventario (`artifacts/<slug>/discovery/inventory.json`, scritto da
  `node bin/ghl.mjs discover --client <slug>`). Un oggetto che esiste gia' si scrive col nome
  dell'inventario, alla lettera, suffisso fra parentesi compreso: il documento serve a
  riconoscerlo. Solo cio' che manca prende il nome dal documento e va nel blocco `setup` dello
  spec. Una persona si scrive con nome e cognome come nell'inventario («Lorenza» nel documento,
  «Lorenza Ilari» sulla location).

## Cosa devi produrre

**Un solo file**: `specs/<slug>.run-<RUN>.json` (`RUN` e' `AI1` per il primo giro di un cliente, `AI-bis`, `AI-bis3` e successivi quando
il cliente viene rifatto: usa sempre il codice che ti passa il turno), nella forma che leggono `node bin/ghl.mjs setup --client <slug>` e `node bin/ghl.mjs implement --client <slug>`:

- **`setup`**: pipeline (con le fasi), tag, campi personalizzati, lost reason, calendari, form,
  `user_map`. Forma completa e trappole dei nomi: `knowledge/spec-setup.md`. Serve perche' i
  workflow richiamano questi oggetti per nome, e il compilatore li risolve in id veri solo se
  esistono gia' sulla location o stanno in questo blocco.
- **`workflows`**: un oggetto per workflow, con `trigger` e `steps` GIA' completi: qui non c'e'
  piu' un placeholder da far generare a un builder, il compilatore scrive esattamente quello che
  trova. Forma, i `kind` di trigger ammessi, i tipi di passo, le regole sui rami:
  `knowledge/spec-workflow.md`.
- In testa: `client` (deve combaciare col nome dell'account su GHL o con uno di `specClients` in
  `locations.allow.json`: e' `assertSpecMatchesLocation` a fermare `implement` se sbagli), `run`,
  `source_doc` (il percorso di `client-docs/<slug>/documento-operativo.md`), e, solo quando lo
  spec e' pronto per `--apply`, `source_sha256`: lo `sha256sum` di quel file, alla lettera (nel
  turno lo riporta il `binding` del packet, si copia da li').

⚠ Questo file **non e' una checklist per una persona**: lo esegue
`node bin/ghl.mjs implement --client <slug> --spec specs/<slug>.run-<RUN>.json` (dry-run, poi
`--apply`). Se il documento parla di **appuntamenti, conferme o reminder**, il calendario va in
`setup.calendars`, perche' senza un `wait` legato all'appuntamento non ha a cosa agganciarsi. Se
parla di **moduli o richieste dal sito**, il form va in `setup.forms` coi suoi `fields` (tag
ammessi: `first_name`, `last_name`, `phone`, `email`, `terms_and_conditions`): senza campi il
form nasce vuoto. Cosa l'API crea e cosa no sta in `knowledge/api/mappa-scrittura.md`: prima di
scrivere «da fare a mano» per qualcosa, si guarda li'.

## Com'e' fatto un documento strategico Delera

- Intestazione: cliente, data, account/consulente.
- *Introduzione* e *Materiali per l'account*: contesto, non generano workflow.
- Una o piu' **Pipeline** (es. "Pipeline di Vendita"), ciascuna con *Scopo*, *Referente del
  processo* e *Passaggi chiave* numerati. Ogni fase ha **Azioni** e talvolta **Note tecniche**.
- **Automazioni standalone** dopo le pipeline: *Recensione*, *Recupero Lead*, *Stagionali*, e a
  volte *Upsell*, *Referral*, *Scadenza contratto*.

## Mappatura documento → spec

- Ogni **Pipeline** → `setup.pipelines`, con le fasi = i Passaggi chiave. Se le fasi che
  l'inventario della location ha gia' per quella pipeline non corrispondono a quelle del
  documento, vedi "Quando l'inventario di una pipeline non torna col documento" sotto: non e'
  un'ambiguita' da sciogliere da soli.
- Ogni **fase** → un workflow nel blocco `workflows`, `steps` = le sue Azioni. Il trigger e'
  l'evento che il documento nomina per l'ingresso in QUELLA fase (form compilato, appuntamento
  prenotato, firma ricevuta): `pipeline_stage_entered` su quella pipeline e fase e' solo il
  caso in cui il documento non nomina un evento di ingresso specifico, mai il default
  automatico. Schema per fase in "Come si scrive un workflow" → "Ingresso di fase".
- Ogni **automazione standalone** → un workflow con trigger proprio.
- **Note tecniche** → di solito un passo `update_opportunity`/`update_contact` che valorizza un
  campo, oppure un `if_else`.

## Quando l'inventario di una pipeline non torna col documento

Un oggetto che l'inventario ha gia' si scrive alla lettera (vedi "Fonti" sopra) — ma solo se e'
davvero lo stesso oggetto che il documento descrive. Sull'inventario di Northwind Realty la pipeline
"Agenzie" ha, parola per parola, le stesse fasi di "Acquisizione", mentre il documento ne
descrive altre per "Agenzie": e' un difetto di setup della location, non una scelta che tocca a
te.

- **Non scrivere workflow su fasi che il documento non descrive**, e non inventare un contenuto
  per farle corrispondere alla pipeline sbagliata.
- **`setup` puo' solo aggiungere fasi mancanti**, mai rinominarle o riordinarle: matcha la
  pipeline per nome esatto e aggiunge in coda solo le fasi che non trova (`src/setup/setup.mjs`,
  il blocco che estende una pipeline esistente). Una fase copiata da un'altra pipeline resta li'
  anche dopo `setup --apply`: non c'e' comando che la corregga da solo.
- **Segnala la cosa**, non aggirarla: una riga in `open_questions` (campo dello spec, in testa
  come `client`/`run`: il compilatore lo legge alla lettera in `piano.openQuestions`, e la
  consegna lo stampa sotto "Da confermare col cliente") che dice quale pipeline ha le fasi
  sbagliate, quali fasi il documento si aspetta, e che vanno corrette a mano su GHL prima che i
  workflow di quella pipeline abbiano senso.

## Regole di conversione (sempre valide)

Nascono dal modo reale in cui Delera implementa su GHL: rispettale sempre, anche quando il testo
del documento dice altro.

1. **Canale richiesto da Vlad per Delera.** Per i messaggi WhatsApp predisponi `sms`.
   Aggiungi `email` soltanto se la fonte la richiede. GHL dispone anche di azioni WhatsApp
   native; questa è una scelta della lane, non un limite della piattaforma. Il nodo SMS
   non prova l'instradamento WhatsApp del provider: segnala la configurazione pendente.
   Un pulsante o una quick reply WhatsApp non esiste in GHL: il nodo messaggio ha solo il
   corpo testuale. Va in `manual_checklist` come limite, mai in `askai_reserve` (il preflight
   respinge la voce).
2. **Risposta reale.** Conserva le condizioni di mancata risposta e di uscita. Usa le forme
   governate del registro, goal o controlli prima degli invii; un wait da solo non controlla
   se il contatto ha risposto. Non sostituire la sequenza con task preparatorie.
3. **Tempi ancorati alla fonte.** Scadenze dallo stesso evento richiedono wait differenziali;
   "altri X giorni" richiede un intervallo aggiuntivo. Non imporre una somma universale.
   Se è incerta solo l'ancora iniziale, mantieni in draft la sequenza risolta con ingresso
   manuale esplicito e segnala l'assunzione da ratificare.
4. **Chiusure.** "impostato su lost/won" → `update_opportunity` con lo `status` giusto e, per i
   lost, la lost reason: scrivi il nome esatto (quello del documento, o quello nuovo dichiarato
   in `setup.lost_reasons`). Il compilatore la risolve nell'**id restituito dal server**: non
   scrivere mai un id a mano nello spec, solo il nome umano.
5. **Avanzamenti di fase.** "il referente sposta manualmente" → NON mettere il passo nel
   workflow (e' manuale, resta fuori dallo spec). "spostamento automatico" → un passo
   `update_opportunity` che sposta la fase.
6. **Creazione opportunità.** Usa `internal_create_opportunity` per la nuova Create Opportunity.
   La vecchia `create_opportunity` resta disponibile solo per riprodurre spec storici.
7. **Calendari e reminder.** Riusa il calendario esatto o dichiaralo in `setup.calendars`.
   Usa `appointment` con calendario e stato richiesti e attese relative all'appuntamento.
   Nelle attese non scrivere `ifPassed`: il default e' `skip` (se il momento e' gia' passato
   salta email, SMS e chiamate fino alla prossima attesa). Scrivi `next` o `exit` solo se il
   documento chiede esplicitamente di mandarli comunque o di uscire.
   Una checklist non sostituisce calendario, conferma e reminder implementabili.

Dettagli e casi particolari: `references/regole-e-template.md`.

## Nomi dei workflow

Scrivi i nomi dei workflow senza numeri e senza prefisso run. Il codice calcola numeri e cartelle. Per pipeline_stage_entered usa pipeline e stage del trigger; per ogni collegato con trigger diverso dichiara fase:{pipeline,stage}, anche in askai_reserve. Mantieni l ordine del documento. Se una fase contiene entrambe le lane, usa source_order numerico distinto su tutte le voci del gruppo oppure source_section con riga N o righe N-M leggibile. source_order è la posizione nella fonte, mai il numero finale. I riferimenti fra workflow usano il nome logico dello spec. Non cambiare i nomi delle run già applicate.

I workflow di fase ricevono dal codice NN. o NN.1 secondo la posizione reale della fase.
Le cartelle sono il nome esatto della pipeline oppure Altre automazioni.
Le fasi senza workflow non fanno scalare le successive. Ogni pipeline riparte da 01.
La regola completa è in knowledge/spec-workflow.md, sezione Nomi e cartelle delle nuove run.

## Come si scrive un workflow nello spec

Ogni voce del blocco `workflows` e' un JSON, non piu' un testo da far interpretare a un
builder: la forma esatta e' tutta in `knowledge/spec-workflow.md`. Per ognuno decidi:

- **Trigger**: un `kind` fra quelli della tabella di `knowledge/spec-workflow.md`, coi campi
  esatti (nomi di pipeline/fase/calendario/form come nell'inventario). Mai un trigger scritto
  come evento descritto ("quando arriva la firma"): se il documento non dice il trigger, scegli
  quello di fase e usalo, non lasciare la scelta aperta.
- **Steps**: la lista ordinata dei passi, ognuno con `type`, `name` e i campi che il tipo
  richiede. Per la forma esatta di un tipo apri `tests/fixtures/golden-askai/casi/<type>.json`
  (`steps`/`branches`), o la sua voce in `src/compile/registro.mjs` se il caso non c'e' fra i
  golden: un `type` che non esiste nel registro ferma la run con
  `passo di tipo "..." sconosciuto`, non un default silenzioso.
- **Sequenze**: il compilatore conta OGNI passo che scrive al contatto (`sms`, `email`,
  messenger...) a prescindere dal canale (`contaMessaggi` in `src/compile/compile.mjs`, guidato
  dal flag `messaggioAlContatto` del registro): da due messaggi in su nello stesso workflow
  serve un passo `goal` in cima alla catena, oppure `"message_exit": { "mode": "none", "reason":
  "..." }`. Vale anche per un solo invio su due canali: un augurio con `sms` + `email` sono gia'
  due messaggi. Se non c'e' un evento del contatto che debba interrompere l'invio, usa
  `message_exit`, non `goal`: `"message_exit": { "mode": "none", "reason": "un solo messaggio di
  auguri per canale (SMS ed email), nessuna sequenza da interrompere" }` (cosi' in
  `specs/test-location-parity.run-PE2.json`, workflow "Auguri di compleanno").
- **Rami**: `if_else` (almeno due rami, `conditions` in AND o le scorciatoie `hasTag`/
  `notHasTag`); multi-path a uscite fisse (`find_opportunity`/`find_contact`: `found`/
  `not_found`; `wait_condition`: `met`/`timeout`; `workflow_split`: rami con `name` e
  `percent`). Un'uscita non nominata esiste comunque, vuota, sul canvas; per lasciarla vuota
  **di proposito** scrivi `"steps": []` invece di un passo finto solo per riempirla.
- **`goto`**: `{ "type": "goto", "to": "<name del passo>" }` per tornare a un passo scritto
  PRIMA nello stesso percorso (mai in avanti, mai a un nome che non esiste). Se forma un ciclo
  serve un `wait` da qualche parte nel ciclo, altrimenti e' un errore bloccante. Va bene dentro
  un'uscita di multi-path (es. "Not Found: crea l'opportunita', poi vai al primo SMS di
  conferma"); **non** dentro un ramo di `if_else`, li' il server rifiuta `goto`/`goal`.
- **Ingresso di fase**: il trigger del workflow di una fase segue l'evento che il documento
  nomina per l'ingresso in QUELLA fase, mai un default uguale per tutte. Se il documento dice
  che l'opportunita' "viene creata automaticamente" all'arrivo del lead (form compilato,
  contatto creato), quella prima fase usa il trigger dell'evento (`form_submitted` sul form del
  documento; `contact_created` solo se il documento non nomina un form e c'e' una sola
  pipeline di ingresso, perche' scatta per ogni contatto e con due pipeline creerebbe
  un'opportunita' in entrambe) seguito da un passo `internal_create_opportunity` che la crea nella
  pipeline e fase giuste: non esiste ancora un'opportunita' che possa "entrare" nella fase con
  `pipeline_stage_entered`. Se il documento dice che l'opportunita' avanza quando si prenota un
  appuntamento, il trigger e' `appointment`/`customer_appointment` sul calendario di quella
  fase (schema sotto, "Appuntamenti"). Solo se il documento non nomina nessun evento specifico
  per l'ingresso — un avanzamento manuale seguito da automazioni a tempo, es. "Contratto
  inviato" — il trigger e' `pipeline_stage_entered` sulla fase. Vedi
  `specs/test-location-parity.run-PE2.json`: "01. Nuovo lead (Acquisizione)" usa
  `form_submitted` + la creazione legacy storica; nei nuovi spec usa `internal_create_opportunity`. Le fasi con appuntamento usano `appointment` +
  `find_opportunity`, "04. Contratto inviato (Acquisizione)" (avanzamento manuale) usa
  `pipeline_stage_entered`.
- **Appuntamenti**: dopo un trigger `appointment`/`customer_appointment` metti sempre, subito
  dopo, un `find_opportunity` con due rami (`found`: aggiorna la fase e prosegui; `not_found`:
  crea l'opportunita' e un `goto` verso il primo passo del blocco di conferma), anche se il
  documento non lo dice: il trigger puo' scattare su un contatto senza opportunita'. Il
  compilatore scrive questo cablaggio esattamente come lo dichiari, a differenza del builder,
  che lo linearizzava sbagliando.
- **Stato del trigger `appointment`**: "prenotato"/"confermato" nel documento → `"status":
  "confirmed"`, l'unico valore con una prova reale (una cattura Ask AI dal vivo su ERA, vedi il
  commento sopra `STATI_APPUNTAMENTO` in `src/compile/trigger/eventi.mjs`). Su un calendario a
  conferma automatica (il default del setup) la prenotazione dal widget nasce `confirmed`, e
  `new` e' un errore del compilatore; `new` solo con `"auto_confirm": false` sul calendario, se
  la fonte vuole che la conferma la dia una persona. Gli altri valori dell'enum (`cancelled`,
  `showed`, `noshow`, `invalid`) restano ammessi dal compilatore ma senza una cattura equivalente.
- **Chi entra su un appuntamento**: se la fonte dice che il workflow va agli ospiti
  dell'appuntamento ("Guests only", l'acquirente ospite) o a contatto e ospiti, scrivi
  `"enroll": "guests"` o `"enroll": "contact_and_guests"` sul trigger `appointment`, nello stesso
  workflow principale: non una voce Ask AI ne' un secondo workflow.
- **Sollecito ("resta in fase N giorni senza avanzare")**: un workflow a parte, con trigger
  `pipeline_stage_entered` sulla stessa fase, e questo schema: un passo `wait` di N giorni, poi
  un `if_else` con una sola condizione `{ "pipeline": "...", "stage": "..." }` (la stessa fase,
  senza `operator`: e' un confronto di uguaglianza) nel ramo "e' ancora ferma" con la notifica
  di sollecito, e la stessa condizione con `"operator": "!="` nel ramo "e' avanzata" con
  `"steps": []` (vuoto di proposito: se l'opportunita' e' gia' altrove non c'e' niente da fare).
  Non `wait_condition`: quel tipo aspetta un TAG che qualcuno aggiunge, non una fase, e qui non
  c'e' nessun tag da aggiungere quando l'opportunita' avanza. Schema completo in
  `specs/test-location-parity.run-PE2.json`, workflow "02. 1° colloquio - qualifica, sollecito
  (Acquisizione)". Lo schema vale per un sollecito interno al team. Un sollecito che scrive al
  contatto sta nel workflow principale dell'evento o in un collegato avviato con
  `add_to_workflow` (`knowledge/spec-workflow.md`, "Un evento, un workflow").
- **Destinatario dato per ruolo** ("il commerciale", "il referente") senza un nome nel
  documento: non tradurlo in `contact_owner` ne' in un nome scelto da te. Scrivi la dicitura
  del documento in `assignTo` (es. `"assignTo": "il commerciale"`): il compilatore
  la assegna in via provvisoria all'utente di servizio con la marca `[[DA CONFERMARE]]`,
  e la domanda va in `open_questions`. `contact_owner` solo se il documento dice
  proprietario del contatto, o assegnatario del contatto.
- **Destinatari** (`internal_notification`, `task`): `"assignTo": "contact_owner"` manda al
  proprietario del contatto; un array di nomi (`["Mario Rossi", "Anna Bianchi"]`) vale solo per
  `internal_notification`, mai per `task`. **`"task_assignee"` non esiste**: e' un errore di
  compilazione, non scriverlo mai. Una persona nominata nel documento che non e' ancora utente
  della location va dichiarata in `setup.user_map` (nome del documento → nome esatto
  dell'inventario di un utente reale); se e' davvero nuova e non c'e' modo di risolverla, lascia
  comunque il suo nome nello spec: il compilatore assegna in via provvisoria all'utente di
  servizio e marca il titolo `[[DA CONFERMARE: ...]]`, e una ri-run con `user_map` la sostituisce
  senza bisogno di approvazione.
- **"Notifica all'assegnatario del task"** (il documento non nomina nessuno: l'assegnatario
  cambia da task a task, es. "Notifica task in scadenza" di ERA): non c'e' modo di legare la
  notifica dinamicamente a chi e' assegnato quel task (GHL non lo offre nemmeno con un
  trigger dei task, prova del 24/09), e **non usare `"contact_owner"` come
  sostituto**, e' un'altra persona (il proprietario del contatto, non l'assegnatario del task).
  Scrivi `assignTo` con la dicitura del documento (es. `"assignTo": "assegnatario del task"`),
  non con il nome vero dell'utente di servizio: siccome quella dicitura non corrisponde a
  nessun utente della location, il compilatore stesso (`Resolver.resolveUser` con
  `onUnresolved: "service"`, poi `serviceAssigneeFallback` in `src/compile/compile.mjs`) lo
  assegna in via provvisoria all'utente di servizio della location (l'account di
  `GHL_USER_ID`) e aggiunge da se' la marca `[[DA CONFERMARE: destinatario "..." — provvisorio
  a ...]]` davanti al titolo o all'oggetto (`marcaDestinatario` in `src/compile/comune.mjs`),
  elencandola fra le «Persone che il CRM non conosce» della consegna. Non scrivere tu quella
  marca a mano nello spec: se scrivi direttamente il nome vero dell'utente di servizio (es.
  "Automation Delera"), risolve come una persona normale, senza marca, e sembra una scelta
  confermata invece che provvisoria.
- **Variabili fra passi**: `{{custom_code.1.output.x}}`, `{{math_operation.1.result}}`. Il
  numero e' lo `stepIndex`, contato per tipo dall'inizio del workflow scendendo nei rami, e deve
  indicare un passo che viene prima sullo stesso percorso.

## Fatti vs testi

Sul **copy** (testi di SMS/email) hai mano libera: tono, struttura, lunghezza, call to action.
Sui **fatti** no: prezzi, sconti, tempi, garanzie, l'indirizzo mittente, il ruolo di una persona
sono impegni che il cliente dovra' mantenere. Se il documento non li da', non riempirli: scrivi
`[[DA CONFERMARE: percentuale dello sconto primo ordine]]` dentro il campo di testo (subject o
body) dove andrebbe il dato. Lo spec si scrive comunque: la marca non blocca la run, blocca solo
`--publish` finche' resta.

## Quando serve ancora un prompt per Ask AI (riserva, non la via normale)

Usalo solo se, scrivendo lo spec, trovi un'azione o un trigger che **non e' nel registro del
compilatore**: non c'e' un caso corrispondente in `tests/fixtures/golden-askai/casi/`, non c'e'
una voce in `src/compile/registro.mjs`, ed e' elencata come da collegare in
`knowledge/azioni/da-collegare.md`. Il compilatore lo direbbe comunque, in fase di
`implement`, con `passo di tipo "..." sconosciuto` o `trigger di tipo "..." sconosciuto`: quel
messaggio e' la conferma, non un'impressione.

In quel solo caso, per quella sola voce (mai per l'intero documento): dichiarala nello spec
in `askai_reserve`, con `name`, `source_section`, `reason` e `prompt` (forma in
`knowledge/spec-workflow.md`). Il prompt segue i template di `references/regole-e-template.md`
e gli esempi di `references/esempi.md`. La riserva la esegue `implement --apply` dopo la
review, su una run distinta, solo se la location ha `laneAskAi`; altrimenti resta in
`awaiting-ratification` e la consegna la elenca. Non e' una via per aggirare un dubbio: se non
sei sicuro di come si scrive un passo nello spec, guarda prima `knowledge/spec-workflow.md` e i
golden, non saltare alla riserva.

### Come si scrive il prompt di riserva (19/10/2026)

La lane dialoga con Ask AI: risponde alle sue domande, riprende le generazioni interrotte e
chiude sulla rilettura, con le regole di `src/askai/regole.mjs`. Il dialogo pero' non rimedia
a un prompt che chiede cose che la location non ha. Quindi, in ogni `prompt` di `askai_reserve`:

- nomina un avvio che la location ha davvero: pipeline e fase, stato dell'opportunita', tag.
  Su Accademia (AI1R, voce 01) con l'avvio lasciato non configurato il workflow e' rimasto a
  0 passi; su test-location la stessa voce Cross Sell si e' chiusa solo dopo aver creato la
  pipeline che il trigger filtra.
- ogni tag che il prompt cita va anche in `setup.tags`: un filtro su un tag inesistente resta
  una pendenza. Il tag stesso viene dalla fonte o da un passo dello spec che lo scrive, mai
  dall'inventario da solo (`knowledge/spec-setup.md`, `setup.tags`).
- scrivi SMS dove la fonte dice WhatsApp (regola 1). Non scrivere "WhatsApp tramite SMS": Ask AI
  genera allora un passo WhatsApp e dichiara il mittente mancante. Non chiedere a Ask AI un
  pulsante o una quick reply WhatsApp sul nodo SMS: non esiste, e il preflight respinge la voce.
- ogni voce crea un workflow nuovo. Non chiedere di configurare, modificare o completare un
  workflow esistente o il principale: Ask AI ne crea un secondo, e il preflight respinge la voce.
  La modifica va nel workflow governato, o in `manual_checklist` se il compilatore non la scrive.
- non chiedere passi disabilitati ne' una "modalita' bozza": il draft lo garantisce la pipeline,
  e Ask AI risponde che quell'impostazione non esiste.
- dove manca un dato metti `[[DA CONFERMARE: ...]]` nel testo; non chiedere ad Ask AI di
  dichiarare configurazioni pendenti.
