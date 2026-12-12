# Turno di implementazione Delera

Il job `8cff881a4abb` gira ogni cinque minuti in modalita `--no-agent`.
Lo script `ghl-implementation-tick.sh` avvia il runner deterministico versionato
`scripts/turno-tick.mjs`; non apre una conversazione per controllare una cartella vuota.

Il worker separato prende uno dei due slot ed esegue `node scripts/turno.mjs prepara`:
barriera di selezione, raccolta Drive, intake, identita e membership live, autorizzazione
automatica del draft, onboarding e inventario. Il lock del cliente resta al worker fino alla
fine della run: due clienti diversi lavorano insieme, lo stesso cliente mai.
Barriera viva, due slot occupati o una cartella non pronta terminano senza chiamare il modello.
Il runner alterna intake in 01 e riprese eleggibili in 02. Controlla anche le
consegne pregresse in 03 rimaste senza ricevute. I checkpoint e le prove correnti
decidono la ripresa, non la sola fine del processo.

Il packet contiene la fonte completa, NOTE, inventario, schema ed esempi verificati.
L'autore usa soltanto strumenti file delimitati all'output assegnato, nessun codice,
login, CRM, Drive o Slack. Modello `gpt-6.1-sol`, reasoning `low`, quaranta turni predefiniti (configurabili fra 12 e 40),
budget predefinito 1200 secondi. Non carica manuali o contesto di altri clienti.

Il preflight locale lega fonte, cliente, location e spec. Un revisore separato
confronta fonte e spec, con quattro turni e budget predefinito 720 secondi. Una review malformata,
non legata allo spec o con un problema bloccante non consente apply.
L'autore parte con due tentativi persistiti. Se entrambi salvano checkpoint parziali
legati alla stessa fonte, con crescita verificata di workflow unici, puo continuare
per due tentativi aggiuntivi, massimo quattro totali. Rilegge fonte, catalogo e prove
di accesso, conserva lo storico e non applica mai uno spec ancora parziale. Nessuna
crescita, fonte cambiata o apply gia richiesto fermano la continuazione.
Dopo un timeout del revisore, il tentativo successivo riprende la review dello spec
gia scritto. Il checkpoint lega fonte, NOTE, packet, riferimenti tecnici e spec tramite
hash. Ripete le prove di lettura e il preflight offline. Dati cambiati o review
malformata o bloccante richiedono una nuova scrittura. La ripresa della sola review non concede tentativi extra.
Il contratto breve e la fonte restano nel packet; il catalogo completo e disponibile
per caso con hash e intervalli di lettura. La riserva Ask AI ha una run distinta e
un referto esplicito, senza sostituire le prove della lane deterministica.

La location puo essere appena creata. Mittente, canali e integrazioni ancora da
configurare restano accortezze per la review umana successiva alla consegna draft.
Il flusso dal documento alla consegna non chiede decisioni umane. Un workflow pubblicato,
modificato dopo la nostra scrittura o non creato dalla pipeline resta intatto e va nel referto.
Il compilatore conserva requisiti e segnaposto espliciti. Non inventa asset reali e
non aggira identita, membership o allowlist.

Solo dopo questi controlli il worker esegue `node scripts/turno.mjs implementa --client <slug>`
in foreground: una implementazione in draft, setup e workflow, rilettura, review API
campo per campo, riserva Ask AI per le singole voci e documento di consegna. Nessuna
verifica visuale del canvas. Identita, membership e allowlist continuano
a essere rilette a ogni mutazione; nessuna autorizzazione viene messa in cache.

La ripresa automatica con apply gia richiesto usa `recover` sullo stesso spec.
Il planner rilegge ID, stato draft, versione e impronta prima di riusare le prove.
Seleziona soltanto workflow mancanti o parziali con ownership dimostrata e conserva
gli ID dei nodi gia scritti. Un POST incerto senza ID, un draft estraneo, drift o
pubblicazione restano protetti. Il runner operativo esegue la recovery, mai una
worktree candidata. Nessun `--adopt` o `--publish` automatico.
Una recovery fallita si ritenta da sola per la stessa impronta: 15 minuti, raddoppiati
fino a 6 ore. Un input cambiato (codice, spec, fonte, NOTE, blocco d'accesso) riparte subito.
Dopo 24 ore o 8 tentativi la recovery esce da sola: consegna parziale dei residui se il
piano la consente, altrimenti fuori coda con un Telegram.
`touch artifacts/<slug>/recovery-force` anticipa il tentativo. `node scripts/turno.mjs stato`
mostra stato, ultima fase, tentativi, prossimo tentativo e blocco di ogni cliente.
Ogni operazione correttiva ha due tentativi per workflow, errore, payload risolto
e policy. Report, timestamp e modifiche cosmetiche non azzerano il budget.
Un difetto reale del workflow richiede una correzione dello spec revisionata.
Un difetto della review richiede diagnosi. `wait_external` conserva il blocco,
il responsabile e la condizione di sblocco. I segnali di stato della location
(`activeStatusDetails.isActive === false` o `suspendedInfo.paused === true`) si registrano
in `artifacts/<slug>/recovery-access.json`: i metadata GET schema2/3 riconosciuti sono
advisory, non provano un diniego UI e non escludono Ask AI ne' API. Il formato storico
schema3 conserva `surface: ui` e `state: blocked` per compatibilita', non come prova
di accesso negato. Solo schema1 con fallimento UI osservato limita UI/Ask AI. Le prove restano identiche. Apply e review API autorizzati proseguono; le voci
Ask AI indisponibili restano pendenti nella consegna parziale. Dinieghi API/auth,
identità mancante e record sconosciuti o corrotti continuano a bloccare. Non togliere
il file per aggirare il controllo e non dichiarare ripristinato l'account.
Dopo 72 ore di blocco API il cliente esce dalla coda con un Telegram, senza Slack ai revisori.
I cicli di ID non provano firing o sicurezza del rientro. Non inventare attese
o rimuovere condizioni per far passare un ciclo di esecuzione.
Per promuovere in 03 servono tutte le
prove attuali del manifest, il file Drive riletto e le ricevute del canale e del DM.
La notifica finale passa dal connettore Slack, con checkpoint e riconciliazione dei
messaggi incerti. Destinatario: il tecnico esplicito nel documento o in NOTE,
oppure il consulente strategico se manca il tecnico, con corrispondenza Slack univoca.
Se manca o il DM non e autorizzato, la limitazione compare nella review e nel canale
revisori. Nessun referto Telegram per una consegna normale. Gli errori restano segnalati,
una volta ogni 24 ore per cliente, run, stato e causa.

Verdetti interni: `SILENZIO`, `BLOCCATO`, `GUASTO`, `RIPRESA_RIFIUTATA`, `SCRIVI_SPEC`,
`SPEC_ERRATO`, `AVVIATO`, `RIPRENDI_CONSEGNA`. `RIPRESA_RIFIUTATA` è un rifiuto previsto:
non è un guasto e non manda un Telegram. Li interpreta il runner, non un modello che recita comandi.

Il dettaglio operativo e gli stati di blocco sono in `docs/coda-e2e.md`.

Inserire il cliente in `01-da-implementare` autorizza il lavoro in draft.
Il turno verifica live ID, company, service actor e membership, poi registra il binding
in `locations.allow.json` e crea l’env se manca. Nessuna ratifica manuale per cliente.
Il registro resta il confine riletto dalle mutazioni. Non autorizza pubblicazione, probe
o copia fra location. Mai `--publish` o modifiche automatiche a membership.
La rimozione dell'utente assegnato dopo una settimana resta compito di un operatore.
