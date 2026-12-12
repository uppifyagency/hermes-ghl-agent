# Esempi validati in GHL

⚠ Servono solo per la riserva Ask AI descritta in SKILL.md ("Quando serve ancora un prompt per
Ask AI"): per il resto del documento la via e' lo spec JSON di `knowledge/spec-workflow.md`, non
questi prompt. Costruiti da documenti Delera reali e verificati sul Workflow AI Builder. Quando
serve davvero un prompt per quella lane, e un blocco somiglia a uno di questi, parti da qui.

Quello fra `<...>` si sostituisce sempre: i nomi di pipeline, fasi, calendari, form e persone si copiano da `artifacts/<slug>/discovery/inventory.json` (le persone con nome e cognome), o dallo spec di setup per cio' che la location ancora non ha. Ogni prompt chiude con la frase contro le domande: senza, il builder chiede canale o trigger invece di costruire, e da script resta un workflow vuoto.

## Esempio 1: fase pipeline con follow-up a tempo
Dal documento (Anticae Viae, fase "Preventivo Inviato"): solleciti dopo 48h, poi 3, 5, 7 giorni con notifica interna + task; dopo 15 giorni perso "No risposta Preventivo".

```
Crea un workflow chiamato "03. Preventivo Inviato (Acquisizione e Vendita)".

Trigger: Pipeline Stage Changed, pipeline "Acquisizione e Vendita", fase "Preventivo Inviato".

All'avvio: imposta il campo personalizzato "Invio preventivo" con la data odierna.

Sequenza solo a tempo, attese in sequenza (NON usare "Contact Reply"):
1. Attendi 48 ore, poi invia SMS + email di sollecito al lead.
2. Attendi 3 giorni, poi invia SMS + email al lead; Internal Notification via email a <Nome Cognome>; Create Task "Chiama il lead" assegnato a <Nome Cognome>.
3. Attendi 5 giorni, poi invia SMS + email al lead; Internal Notification via email a <Nome Cognome>; Create Task "Chiama il lead" assegnato a <Nome Cognome>.
4. Attendi 7 giorni, poi invia SMS + email al lead; Internal Notification via email a <Nome Cognome>; Create Task "Chiama il lead" assegnato a <Nome Cognome>.
5. Attendi 15 giorni, poi imposta lo stato dell'opportunita' su "Perso" con lost reason "No risposta Preventivo".

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

## Esempio 2: workflow appuntamento (Find Opportunity + Go To)
Dal documento (E-SKILLS, "Appuntamento prenotato"): conferma + reminder al lead e al referente 1 giorno e 1 ora prima.

```
Crea un workflow chiamato "04. Appuntamento prenotato (Corsi a pagamento)".
Non usare azioni "Condition" / "If-Else".

Trigger: Appointment Status = "Confirmed", calendario "<nome calendario>".

LINEA PRINCIPALE (in sequenza):
1. Find Opportunity (cerca l'opportunita' del contatto).
2. Update Opportunity: pipeline "Corsi a pagamento", fase "Appuntamento prenotato".
3. Send SMS + Send Email: conferma al lead (data, ora, dettagli).
4. Wait: fino a 1 giorno prima dell'orario dell'appuntamento.
5. Send SMS + Send Email al lead (promemoria); Internal Notification via email a <Nome Cognome>.
6. Wait: fino a 1 ora prima dell'orario dell'appuntamento.
7. Send SMS + Send Email al lead (promemoria); Internal Notification via email a <Nome Cognome>.

UNICA ECCEZIONE:
Sull'uscita "Not Found" del passo 1, e SOLO li', inserisci in quest'ordine:
  a) Create Opportunity (pipeline "Corsi a pagamento", fase "Appuntamento prenotato");
  b) Go To (obbligatorio) che punta al passo 3 (Send SMS di conferma).
Il passo 2 (Update Opportunity) resta solo sull'uscita "Found".

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
Correzione manuale dopo la generazione (va in checklist, non nel prompt): ramo "Found" solo Update Opportunity; ramo "Not Found" Create Opportunity + Go To al passo 3.

## Esempio 3: recensione con voto
```
Crea un workflow chiamato "Recensione".

Trigger: Contact Tag, tag aggiunto "corso terminato".

Azioni:
1. Attendi 2 giorni, poi invia SMS + email con richiesta di recensione e link al modulo di valutazione.
2. Attendi 7 giorni, poi, se il campo "Valutazione" e' ancora vuoto, invia SMS + email di sollecito.

Quando il contatto compila il form "<nome form>":
- Aggiungi il tag "recensione".
- Se "Valutazione" = 4 o 5, invia SMS + email con il link alla pagina Google per la recensione pubblica.
- Se "Valutazione" = 1, 2 o 3, invia email di ringraziamento (senza link pubblico).

Se a fine flusso "Valutazione" resta vuoto, aggiungi il tag "no recensione".

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

## Esempio 4: Recupero Lead
```
Crea un workflow chiamato "Recupero Lead".

Trigger: Opportunity Status Changed, stato "Perso", pipeline "<nome pipeline>".

Sequenza solo a tempo, attese in sequenza (no Contact Reply):
1. Attendi 3 mesi, poi invia SMS + email con il link al calendario "<nome calendario>" per ricontattare.
2. Attendi 7 giorni, poi invia SMS + email.
3. Attendi 15 giorni, poi invia SMS + email.
4. Attendi 30 giorni, poi invia SMS + email.
5. Attendi 60 giorni, poi invia SMS + email.
6. Attendi 120 giorni, poi aggiungi il tag "perso definitivamente".

Inoltre: se durante il flusso il lead compila il form "<nome form>" o prenota sul calendario "<nome calendario>",
sposta l'opportunita' nella pipeline "Vendita" alla fase "Nuova richiesta" ed esci dal flusso.

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

## Esempio 5: Nuovo Lead (opportunita' + round robin)
```
Crea un workflow chiamato "01. Nuovo lead (Corsi a pagamento)".

Trigger: Form Submitted, form "<nome form>".

Azioni:
1. Crea l'opportunita' collegata al contatto nella pipeline "Corsi a pagamento", fase "<prima fase>" (se non esiste).
2. Assegna il lead in round robin fra <Nome Cognome> e <Nome Cognome>.
3. Invia SMS + email di benvenuto con il link al calendario "<nome calendario>".
4. Attendi 24 ore, poi invia SMS + email di reminder con il link di prenotazione.
5. Attendi 24 ore, poi sposta l'opportunita' alla fase "<fase successiva>".

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

## Esempio 6: stagionali (un prompt per ricorrenza)
```
Crea un workflow chiamato "Compleanno".

Trigger: Birthday Reminder, il giorno del compleanno del contatto (campo "Data di nascita").

Azione:
1. Invia SMS + email di auguri al contatto.

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```

```
Crea un workflow chiamato "Natale".

Trigger: ricorrenza annuale, ogni 25 dicembre alle 09:00.

Azione:
1. Invia email di auguri al contatto.

Non fare domande: se manca un dato usa il default e procedi. Costruisci esattamente i passi elencati.
```
