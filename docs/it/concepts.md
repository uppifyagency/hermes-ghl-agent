# Concetti

[English](../concepts.md) · [Indice](README.md)

Sei idee spiegano come funziona il sistema e perché gli si può affidare il CRM di un cliente.

![Le sette fasi del motore](../../assets/pipeline.svg)

## Brief

Il **brief strategico** è un file Markdown che dice cosa vuole il cliente, con le parole del
cliente. Ha una sezione per pipeline e una per ogni automazione a sé. Ogni pipeline ha le
sue fasi in ordine, e ogni fase le sue azioni.

Ogni azione finisce con il riferimento alla fonte: il minuto della trascrizione (`[@12:40]`)
o la riga di un file di appunti (`[@L3]`). Ogni fatto che serve allo spec e che la riunione
non ha dato (canale, attesa, assegnatario, calendario) diventa una domanda numerata in
**Da confermare**. Un brief con domande aperte è comunque una consegna completa: la lista va
al cliente.

Il brief lo scrive la skill [`meeting-to-brief`](meeting-to-brief.md). Il suo controllo,
`check-brief.mjs`, rifiuta un brief con un'azione senza riferimento, un segnaposto fuori da
Da confermare o un id di domanda che non esiste.

## Spec

Lo **spec** è un file JSON che il motore compila. Nomina un cliente, un'etichetta di run
(`A`, `AI1`...), il documento sorgente e il suo SHA-256, gli oggetti di setup (pipeline, tag,
motivi di perdita, campi custom, calendari, form) e i workflow (un trigger, una lista di
passi, i rami). Il [riferimento dello spec](../spec-reference.md) (EN) documenta ogni campo.

Lo spec può scriverlo un modello, ma non arriva al CRM finché non compila. Il compilatore:

- rifiuta un tipo di passo o di trigger che il suo registro non conosce. I tipi registrati
  hanno ricevute di scrittura in `engine/knowledge/`; niente è indovinato dal browser;
- rifiuta un passo a cui manca un campo obbligatorio per il suo tipo. Nessun mittente,
  destinatario, attesa o canale viene inventato;
- risolve ogni nome (pipeline, fase, tag, utente, calendario, form, campo custom)
  sull'inventario della location. Un nome sconosciuto è un errore che propone i nomi vicini;
- controlla la forma del grafo: rami che non si richiudono, `goto` solo all'indietro e solo
  con un'attesa nel ciclo, due o più messaggi sullo stesso percorso solo con una condizione
  di uscita.

## Solo bozze

Il motore scrive i workflow in **bozza** (draft) e non li pubblica mai. `--publish` viene
rifiutato. Per pubblicare servirebbero `allowWrite` e `allowPublish` ratificati da una
persona nell'allowlist, e il percorso automatico non li imposta mai (`assertPublishAllowed`
in `engine/src/ghl/guard.mjs`).

Una bozza è inerte: non iscrive contatti e non manda messaggi. Una persona legge il documento
di consegna, controlla le bozze nell'editor di GoHighLevel e pubblica.

## Prova per rilettura

Una risposta `200` prova che il server ha accettato la richiesta, non che abbia salvato
quello che intendevi. Per questo il motore salva ogni workflow negli stessi tre passi del
builder di GoHighLevel (`PUT`, poi `auto-save`, poi `commit-auto-save`), rilegge il workflow
e i suoi trigger e li confronta col piano, tipo per tipo e campo per campo
(`engine/src/run/review.mjs`). Conta come verificato solo un oggetto la cui rilettura
coincide.

Il documento di consegna dice quali oggetti sono verificati, quali no e perché. Quello che il
motore non può verificare (per esempio il fuso orario di una condizione di data, o un ramo in
OR che nessuno ha visto scattare) finisce nella checklist come **NON VERIFICATO**.

## Allowlist e lock della run

Nessuna scrittura esce dal motore se la location non è in `locations.allow.json`, ratificata
a mano. Ogni scrittura controlla metodo, URL, location e company. Senza il file, ogni
scrittura è bloccata. Uno spec è legato alla location per cui è stato scritto e non si
applica a un'altra.

Un solo processo scrive su un cliente alla volta: `apply` prende il lock del cliente e si
ferma se la manutenzione tiene la barriera. Il lock usa `flock(1)` e `/proc`, quindi le
scritture girano su Linux.

## Cancello sulla ri-run

Lanciare due volte lo stesso spec non deve distruggere il lavoro di un cliente. Prima di
riscrivere un workflow che esiste già, il motore ne fa una fotografia e decide
(`decidiRiscrittura` in `engine/src/run/rirun.mjs`):

| Il workflow sul server | Cosa succede |
|---|---|
| è **pubblicato** | stop. La pipeline scrive solo bozze. `--skip-drifted` lo lascia com'è. |
| esiste con contenuto, ma **nessuna ricevuta** dice che l'ha scritto questa pipeline | stop. Può essere lavoro fatto a mano. `--adopt` lo prende in carico; `--skip-drifted` lo lascia. |
| ha un **ID diverso** da quello ricordato | stop. Può essere stato cancellato e ricreato. Serve `--adopt`. |
| ha una fotografia incompleta | stop. Nessuna riscrittura senza una rilettura completa. |
| l'ha scritto questa pipeline ed è ancora in bozza | riscrive, poi rilegge. |

## Dopo la consegna

Dopo la consegna, le persone modificano i workflow nell'editor. `ghl controlla-consegna`
confronta la ricevuta di apply con quello che il server ha adesso, solo con richieste GET:
workflow modificati o cancellati, opzioni di un campo cambiate mentre un ramo cerca ancora il
valore vecchio, notifiche ancora assegnate all'utente di servizio. Riporta e non corregge
niente: la correzione è una ri-run o una persona.

## Dove andare dopo

- [Riferimento dello spec](../spec-reference.md) (EN)
- [Agente](agent.md): la stessa catena, eseguita da un worker che legge una coda
- [Installazione](../install.md) (EN)
