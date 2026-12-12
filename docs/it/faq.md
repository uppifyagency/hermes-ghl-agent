# FAQ

[English](../faq.md) · [Indice](README.md)

### Pubblica i workflow?

No. Scrive solo bozze, e `--publish` viene rifiutato. Per pubblicare servirebbero
`allowWrite` e `allowPublish` ratificati da una persona nell'allowlist; il percorso
automatico non li imposta mai. Una persona legge il documento di consegna e pubblica in
GoHighLevel.

### Può rompere le automazioni attive di un cliente?

Il motore scrive solo sulle location ratificate in `locations.allow.json`. Prima di
riscrivere un workflow esistente, il cancello sulla ri-run si ferma su un workflow
pubblicato, su uno che questa pipeline non ha scritto e su uno con un ID cambiato. Vedi
[Concetti: cancello sulla ri-run](concepts.md#cancello-sulla-ri-run).

### Usa l'API ufficiale di GoHighLevel?

No. Usa l'API interna della web app di GoHighLevel con la sessione admin di un utente di
servizio: le stesse richieste che manda il builder di GoHighLevel. Il prezzo: un cambio nella
web app può rompere una fase finché il motore non viene aggiornato. È la prova per rilettura
a dirti quando succede.

### Quali oggetti di GoHighLevel configura?

Pipeline e fasi, tag, motivi di perdita, campi custom (contatto e opportunità), calendari,
form, e workflow con trigger, passi e rami. Vedi il
[riferimento dello spec](../spec-reference.md) (EN).

### Come si sa che un workflow è stato salvato bene?

Dopo il salvataggio il motore rilegge dal server ogni workflow con i suoi trigger e li
confronta col piano campo per campo. Il documento di consegna dice cosa è verificato e cosa
no.

### Quali tipi di azione e di trigger supporta?

Il registro del compilatore ha 73 tipi di azione e 23 di trigger. Un tipo sconosciuto ferma
la compilazione. 72 azioni e 22 trigger hanno nostre ricevute di scrittura; gli altri due si
basano su una rilettura dal server ([build log 01](../build-log/01-engine.md), EN).

### Quale modello scrive lo spec?

Qualunque modello supportato da Hermes, scelto in `author.provider` e `author.model`. Un
secondo modello rivede lo spec prima di apply. Il modello non scrive mai nel CRM: lo fa il
compilatore, che rifiuta quello che non sa provare.

### Mi serve l'agente?

No. I livelli sono tre: la CLI `ghl` a mano, il motore come libreria Node, o l'agente
autonomo su Hermes. Ognuno si appoggia al precedente. Vedi
[README: tre modi di usarlo](../../README.it.md#tre-modi-di-usarlo).

### Gira su macOS o Windows?

Le scritture vogliono Linux: il lock del cliente usa `flock(1)` e `/proc`. Su macOS girano
`plan`, `author-check` e i test offline. Windows non è provato.

### Funziona con un dominio white-label?

Sì. Imposta il tuo dominio in `app_origin` nella configurazione dell'agente, o in
`GHL_APP_ORIGIN` per il motore. I link ai workflow nella consegna lo usano.

### I dati dei clienti finiscono nel repository?

No. `clients/`, `artifacts/`, `tmp/` e il file di sessione sono ignorati da git. Le fixture
dei test usano clienti fittizi.

### Quanti test ci sono, e chiamano GoHighLevel?

La prima build contava 3.144 test offline: 2.031 del motore, 1.097 dell'agente, 16 di meeting-to-brief. Nessuno
chiama GoHighLevel, Drive, Slack o un modello; al loro posto ci sono mock e fixture. Numeri
dal [build log 03](../build-log/03-agent.md) e [02](../build-log/02-meeting-to-brief.md).

### Cos'è Hermes? È un prodotto di Nous Research?

[Hermes Agent](https://github.com/NousResearch/hermes-agent) è un runtime per agenti open
source di Nous Research, licenza MIT. Questo progetto lo installa da upstream a una versione
fissata e lo usa per pianificare il worker ed eseguire il modello autore. Nous Research non
sostiene questo progetto e non vi è affiliata.

### Come si ottiene l'accesso?

Il repository è privato, per le agenzie partner di GoHighLevel con un accordo scritto. Scrivi
all'indirizzo sulla [landing page](../../site/index.html).
