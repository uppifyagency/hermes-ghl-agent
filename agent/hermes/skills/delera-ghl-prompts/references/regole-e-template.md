# Regole dettagliate, e i template della riserva Ask AI

## Indice
- Regole di conversione (dettaglio), valide per lo spec
- Template per la riserva Ask AI (A-H), solo per una voce che il compilatore non sa fare
- Note tecniche ricorrenti

## Regole di conversione (dettaglio)

Riepilogo in SKILL.md. Valgono quando scrivi un `workflow` dello spec: dettagli e casi limite:

- **Canali**: nella lane Delera richiesta da Vlad, WhatsApp viene predisposto come passo `sms`.
  Aggiungi `email` soltanto quando il documento la richiede. Il salvataggio del nodo SMS non
  dimostra l'instradamento WhatsApp del provider. Una task non sostituisce un invio richiesto.
- **Recuperi**: implementa ogni sequenza di recupero della fonte con i suoi trigger, tempi,
  messaggi e condizioni. I tempi non sono un template fisso. Mantieni le parti risolte in draft
  se manca soltanto un'ancora iniziale e segnala l'assunzione da confermare.
- **Notifica interna**: "notifica interna al referente" nel documento = `internal_notification`
  via email (salvo che il documento indichi un altro canale) alla persona con nome e cognome:
  quella che il documento nomina, completata con `inventory.json`; se non nomina nessuno, la
  dichiari come utente di servizio o come persona di `setup.user_map`, e lo segnali nella
  consegna. Mai lasciare un `assignTo` vago: lo spec non ha un builder a cui chiedere, la scelta
  la fai tu, con le regole sopra.
- **Task**: "crea un task per il referente" = passo `task` col `title` indicato (es. "Chiama il
  lead"), `assignTo` con la persona con nome e cognome, scelta come sopra. Mai un array: `task`
  vuole un solo destinatario, e `"task_assignee"` non e' un valore valido.
- **Campi**: "compilazione automatica campo X" = `update_opportunity`/`update_contact` che
  valorizza il campo (spesso data odierna o un valore di stato).
- **Tag**: "aggiunta etichetta Y" = `add_contact_tag` con `"tags": ["Y"]`.
- **Avanzamento manuale vs automatico**: se il referente sposta la fase, NON inserire il passo
  (e' manuale, resta fuori dallo spec). Se "spostamento automatico", inserisci
  `update_opportunity` con la fase nuova.
- **Assegnazione**: "assegnazione automatica / round robin" = passo di assegnazione utente fra
  persone nominate con nome e cognome; il round robin vero e proprio in GHL si imposta di solito
  sul calendario (`setup.calendars` con piu' `users`), non nel workflow.
- **Nomi**: pipeline, fasi, calendari, form e persone si scrivono come in `inventory.json`, alla
  lettera. Un oggetto che ancora non esiste prende il nome dal documento e va in `setup`.

## Template per la riserva Ask AI

I template storici sotto sono tracce da adattare alla fonte: i divieti di Contact Reply, le
attese sempre sequenziali e SMS più email per ogni invio non sono regole correnti. Prevalgono
le regole sopra e la skill ghl-implementer. Non copiare quelle assunzioni nei nuovi workflow.

⚠ Da usare **solo** per la voce singola descritta in SKILL.md ("Quando serve ancora un prompt
per Ask AI"): un'azione o un trigger che il compilatore non ha ancora, confermato da
`knowledge/azioni/da-collegare.md` e dall'assenza di un caso in
`tests/fixtures/golden-askai/casi/`. Per tutto il resto del documento la via e' lo spec JSON,
non questi template. Con `find_opportunity` + `goto` ora nel compilatore, il caso piu' comune
che finiva qui (il workflow appuntamento, template D) di solito **non serve piu'**: si scrive
nello spec come "Appuntamenti" in SKILL.md.

### A) Fase pipeline: follow-up a tempo (nessun avanzamento manuale)
```
Crea un workflow chiamato "NN. <Fase> (<Pipeline>)".
Trigger: Pipeline Stage Changed, pipeline "<Pipeline>", fase "<Fase>".
[se indicato] All'avvio: Update Opportunity, compila il campo "<campo>".
Sequenza in attese sequenziali (NON usare Contact Reply):
- Attendi <t1>, poi Send SMS + Email al lead [+ Internal Notification via email a <Nome Cognome> + Create Task "<titolo>" assegnato a <Nome Cognome>, se indicato].
- Attendi <t2>, poi ... (ripeti per ogni tempo della lista, in sequenza)
- Attendi <tFinale>, poi Update Opportunity: status "Perso" + lost reason col nome umano "<testo esatto>".
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
Lost reason: prima del salvataggio verificare che esista; il compilatore la risolve nell'id restituito dal server, non passare mai un id a mano.

### B) Fase pipeline: con avanzamento manuale
```
Crea un workflow chiamato "NN. <Fase> (<Pipeline>)".
Trigger: Pipeline Stage Changed, pipeline "<Pipeline>", fase "<Fase>".
- All'ingresso: Internal Notification via email a <Nome Cognome> + Create Task "<obiettivo>" assegnato a <Nome Cognome>.
- [se indicato] Attendi <t>, poi Internal Notification via email a <Nome Cognome> + Create Task di sollecito assegnato a <Nome Cognome>.
Non inserire l'avanzamento alla fase successiva.
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

### C) Fase di chiusura (Won)
```
Crea un workflow chiamato "NN. <Fase vinta> (<Pipeline>)".
Trigger: Pipeline Stage Changed, pipeline "<Pipeline>", fase "<Fase vinta>".
- Update Opportunity: status "Vinto".
- [se indicato] compila campi (es. corso, data) + Add Tag "<tag>".
- [se indicato] aggiungi il contatto al workflow "<nome workflow post-vendita>" (es. Recensione).
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

### D) Workflow appuntamento (Prenotato / Cancellato / No show), solo se non si scrive nello spec
```
Crea un workflow chiamato "NN. <Fase appuntamento> (<Pipeline>)".
Trigger: Appointment Status = "<stato>", calendario "<Calendario>"
  (Confirmed = prenotato; Cancelled = cancellato; No Show = no show).

Subito dopo il trigger:
- Find Opportunity (cerca l'opportunita' del contatto).
  - Output "Found": Update Opportunity (pipeline "<Pipeline>", fase "<Fase>").
  - Output "Not Found": Create Opportunity (pipeline "<Pipeline>", fase "<Fase>"),
    poi Go To al primo passo del blocco successivo.

Blocco azioni (in sequenza): conferma/reminder oppure sequenza di recupero come da documento,
con ogni notifica interna via email a <Nome Cognome>.
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
Nello spec questo schema si scrive con `find_opportunity` + rami `found`/`not_found` + `goto`,
senza correzioni a mano: vedi "Appuntamenti" in SKILL.md.

### E) Recensione (con voto)
```
Crea un workflow chiamato "Recensione".
Trigger: Contact Tag, tag aggiunto "<servizio concluso>" (o Pipeline Stage Changed sulla fase vinta).
- Attendi <t>, poi Send SMS + Email con richiesta recensione + link al form "<Form valutazione>".
- Attendi <t>, poi (se il campo "Valutazione" e' vuoto) Send SMS + Email di sollecito.
Alla compilazione del form "<Form valutazione>":
- Add Tag "recensione".
- Se Valutazione 4 o 5, Send SMS + Email con link recensione pubblica (Google).
- Se Valutazione 1/2/3, Send Email di ringraziamento (no link pubblico).
- A fine flusso senza recensione, Add Tag "no recensione".
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

### F) Recupero Lead
```
Crea un workflow chiamato "Recupero Lead".
Trigger: Opportunity Status Changed, stato "Perso", pipeline "<Pipeline>".
Sequenza in attese sequenziali (no Contact Reply):
- Attendi <t1>, poi Send SMS + Email + link al calendario "<Calendario>" o al form "<Form>".
- Attendi <t2..tN>, poi Send SMS + Email (ripeti per ogni tempo).
- Attendi <tFinale>, poi Add Tag "perso definitivamente".
Inoltre: se il lead compila il form "<Form>" o prenota sul calendario "<Calendario>", sposta
l'opportunita' nella pipeline "<Pipeline vendita>" alla fase "<Fase iniziale>" ed esci dal flusso.
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

### G) Stagionali (un workflow e un prompt per ricorrenza)
```
Crea un workflow chiamato "Compleanno".
Trigger: Birthday Reminder, campo "Data di nascita" del contatto.
- Send SMS + Email di auguri.
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
"Natale", "Capodanno", "Black Friday", ecc.: stesso schema, trigger sulla data fissa annuale,
Send Email (o SMS + Email se indicato).

### H) Nuovo Lead
```
Crea un workflow chiamato "01. Nuovo lead (<Pipeline>)".
Trigger: Form Submitted, form "<Form>".
- Crea l'opportunita' collegata nella pipeline "<Pipeline>", fase "<Prima fase>" (se non esiste).
- [se indicato] Assegna in round robin fra <Nome Cognome> e <Nome Cognome>.
- Send SMS + Email di benvenuto + link al calendario "<Calendario>".
- Attendi <t>, poi Send SMS + Email reminder.
- [se indicato] Attendi <t>, poi sposta l'opportunita' alla fase "<Fase successiva>".
Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
Un ingresso manuale non e' un trigger: se il documento lo cita, segnalalo, non forzarlo nello
spec.

## Note tecniche ricorrenti
- I tempi "prima dell'appuntamento" nello spec sono un `wait` col campo `appointment` (vedi
  `knowledge/spec-workflow.md`), non una durata fissa dall'ingresso in fase.
- "Calcolo data di nascita da codice fiscale" e' un passo manuale/precondizione, non un
  workflow.
- Form/Referral con campi specifici e Agent AI / Conversation AI: guarda prima se un tipo di
  passo li copre (`ai_agent`, `conversation_ai` nei golden) prima di segnalarli come fuori
  scope.
