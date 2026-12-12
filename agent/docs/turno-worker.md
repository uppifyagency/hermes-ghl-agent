# Tick e worker deterministici

Il cron esegue `node scripts/turno-tick.mjs` ogni cinque minuti. Il tick non chiama un modello. Termina con codice zero se la barriera `.cron.lock` e' viva o se due worker vivi tengono i due slot (`cronOccupato` in `scripts/turno-tick.mjs`). Altrimenti crea un proprietario unico, avvia `scripts/turno-worker.mjs` staccato e ritorna. Il log sta in `artifacts/turni/<owner>.log`.

I lock sono quattro, tutti attraverso `scripts/cron-lock.sh` con un percorso diverso (`src/turno/locks.mjs`). Lo slot (`.locks/slot-1`, `.locks/slot-2`) lo prende il worker per primo e conta solo processi vivi: un PID registrato e morto libera lo slot subito. La barriera `.cron.lock` la prende `prepara` solo per scegliere il cliente e, per una presa da 01, la lascia dopo lo spostamento verificato in 02 e il relativo checkpoint, prima della discovery. Per una recovery la lascia a `RIPRENDI_CONSEGNA`; la rilascia anche quando il turno si blocca. Il lock del cliente (`.locks/clienti/<slug>`) lo prende chi lavora quel cliente, dalla scansione o dall'intake fino al `finally` del worker, e porta `implement.pid`. La scansione rilegge `turno.json` dopo averlo preso e salta un cliente tenuto da un altro turno; un intake su un cliente occupato e' `SILENZIO`. La sessione (`<session>.refresh.lock`) protegge solo il rinnovo e il login. Ordine di presa: slot, barriera, cliente, sessione. Le prese del cron non aspettano mai.

Il worker propaga `GHL_CRON_OWNER`, `HERMES_SESSION_ID` e `GHL_CRON_WORKER_PID`, quindi ogni lock preso dai figli registra il suo PID. Il battito rinnova ogni minuto tutti i lock del proprietario. Nel `finally` il worker rilascia per proprietario tutto quello che tiene, dopo l'ultima scrittura su `turno.json`: un figlio non lascia mai il cliente prima del worker.

Il tick controlla PID e avvio processo quando un lock contiene questa prova. Un worker vivo mantiene i suoi lock anche oltre quattro ore. Un lock del cliente o della barriera senza worker vivo scade dopo quattro ore: un figlio orfano puo' ancora scrivere. Una manutenzione (`control-turno.mjs manutenzione`, `scripts/turno-lock.mjs` per il merge dell'apprendista) prende la barriera con una fase `manutenzione*` e aspetta che nessuno slot e nessun cliente sia al lavoro; scaduta l'attesa lascia la barriera. Un comando manuale con il run lock non parte durante una manutenzione. Il tick non cancella lock e non modifica lo stato cliente. Un lock incompleto resta occupato.

`prepara` legge prima `01-da-implementare`, una volta per giro. Alterna le recovery delle run aperte con gli intake pronti. Se in 01 c'e' una cartella pronta e non gia' segnalata, rinvia la verifica dei clienti terminali in 03 la cui location compare nel nome della cartella o del file. Se quei nomi non portano un location ID valido, rinvia la verifica di tutti i terminali fino alla presa in carico. L'intake verifica fonte e identita prima di decidere se aprire una nuova run. `SILENZIO`, `BLOCCATO` o `RIPRESA_RIFIUTATA` terminano senza chiamate al modello e senza allarme Telegram; il terzo indica che una ripresa esplicita è stata respinta da un cancello previsto. `SCRIVI_SPEC` deve riportare un packet legato al turno salvato, al proprietario, alla fonte e ai percorsi di output attesi.

Ogni lettura della scansione di `prepara` scrive una durata in `artifacts/turni/timings.jsonl`, con `slug: "-"` e l'owner del giro. L'ordine e' `scan:lista:01-da-implementare`, `scan:lista:02-in-corso`, `scan:cartelle:02-in-corso`, `scan:lista:03-fatto`, `scan:cartelle:03-fatto`, `scan:indice` e, quando c'e' un candidato, `scan:fonte-candidato`. La lista 01 gia' letta serve anche alla scelta fra recovery e intake, senza una seconda chiamata Drive.

Il log globale ruota per dimensione. `src/turno/timings.mjs` limita `timings.jsonl` e l'unico archivio `timings.jsonl.1` a 1 MiB ciascuno. Una rotazione sostituisce l'archivio precedente; un vecchio log oltre soglia conserva solo le righe complete piu' recenti che entrano nel limite. I due writer globali condividono un mutex `timings.jsonl.lock`, distinto dai lock dei clienti e di Git. I log `artifacts/<slug>/timings.jsonl` continuano in append.

`control-turno.mjs metriche` legge il file globale corrente, quindi i dati globali riguardano l'ultimo blocco conservato per dimensione. Non aggrega l'archivio `.1`; l'assenza di una misura vecchia puo' dipendere dalla rotazione.

`rclone`, `rcloneTentativi` e `rcloneMs` registrano chiamate, tentativi e durata. `rcloneMs` comprende le attese delle riprove sulla quota, riconoscibili da `rcloneTentativi` maggiore di `rclone`. `scan:cartelle:*` comprende anche le riletture dei clienti e le uscite dalle attese. Quando un'attesa scade, `esciDallAttesa` carica `BLOCCATO.md` e manda il referto Telegram dentro la stessa finestra. `scan:fonte-candidato` ha `code` 1 quando l'originale e' illeggibile. `control-turno.mjs metriche` senza `--client` aggrega queste righe come `phase:scan:*`.

Le misure non cambiano le operazioni. Una riga che non si puo' scrivere si perde con un avviso su stderr, senza cambiare il giro. Vale anche per le righe `commit:*` in `artifacts/<slug>/timings.jsonl`.

`authorAndReview()` gestisce l'autore limitato e la review indipendente. Il worker consente quattro tentativi contati; un avvio fallito per infrastruttura non conta (`docs/author-recovery.md`). Dopo l'approvazione registra la richiesta di implementazione e lancia una volta `node scripts/turno.mjs implementa --client <slug> --foreground`. La fase ha un limite di sessanta minuti (`IMPLEMENTATION_TIMEOUT_MS`), e lo stesso vale per ogni ripresa. `runBounded()` arresta il gruppo di processi alla scadenza. Un timeout non causa una seconda apply automatica.

Il worker conserva l'errore in `turno.json` e riprende automaticamente i clienti eleggibili
in `02-in-corso`, alternandoli agli intake in 01. Un apply iniziato o incerto non viene
rilanciato per intero: la ripresa usa `recover`, che riscrive solo i workflow mancanti o
parziali con ownership provata. Il referto disponibile viene consegnato anche per un
cliente bloccato.
La promozione in 03 richiede manifest valido, file Drive riletto e ricevute del canale
delivery e del destinatario. Il worker rilascia soltanto i propri lock nel `finally`.
Le regole complete sono in `docs/coda-e2e.md`.

## Dal tick all'autorizzazione, in breve

Il cron esegue `scripts/turno-tick.mjs`, che avvia `scripts/turno-worker.mjs`. Il worker
prende uno dei due slot, chiama `scripts/turno.mjs prepara` e poi `implementa --client
<slug>`. Due worker lavorano insieme solo su clienti diversi: ogni cliente ha il suo lock
(`src/turno/locks.mjs`). `prepara` estrae l'ID esatto da cartella, file e documento
(devono concordare), lega lo slug alla location tramite `clients/*.env`, poi
`resolve-client.mjs --authorize-intake` verifica accesso live, identita' e membership,
registra il binding e crea l'env una volta sola.

Dal 22/10 la sola
sospensione UI osservata (schema1) limita UI/Ask AI. I metadata GET location
(schema2/3 riconosciuti) sono solo advisory: non escludono Ask AI ne'
apply/review/consegna API autorizzati. I record restano intatti; le voci UI
indisponibili restano pendenti, senza consegna completa inventata.

## Rifare un cliente consegnato con AI-bis

Una cartella rimessa in `01-da-implementare` per un cliente `completed` o `delivered_partial`, oppure senza checkpoint ma con codici run sul disco, richiede una nuova run, anche con documento identico. Il turno verifica fonte, location e binding del cliente sotto il lock prima di allocare il codice. Accesso, company, actor e membership restano verificati prima delle scritture CRM.

I codici sono `AI1` per la prima run, `AI-bis` per la seconda, poi `AI-bis3`, `AI-bis4` e successivi. Un codice gia' presente negli artifact, negli spec o nella storia viene saltato. La scelta riserva anche il suffisso `R` di Ask AI, per esempio `AI-bisR`, e limita la base a 15 caratteri. Recovery, `recovery-force` e correzione di una run ancora aperta conservano il codice corrente. Un ingresso in 01 non sovrascrive una run aperta in 02.

Prima di aggiornare i file correnti, `src/turno/run-start.mjs` salva la run precedente in `artifacts/<slug>/run-history/<RUN>/root/`. Lo snapshot conserva artifact, checkpoint, documenti e tutti gli spec dello slug, incluse riserva e history della recovery. Non copia env, sessione o allowlist. Il root mantiene i percorsi relativi usati dai manifest, cosi' le prove precedenti restano rileggibili senza riscriverle. Lo snapshot viene pubblicato con rename dopo il controllo degli hash. Un journal sotto `artifacts/turni/` fa riusare lo stesso codice se il processo si interrompe prima del nuovo checkpoint. Un nuovo ingresso senza NOTE non eredita la NOTE della run precedente.

Un cliente e' alla prima run solo se sul disco non c'e' nessun codice run a suo nome. I codici si leggono dai nomi `.run-<codice>.` in `artifacts/<slug>/` e in `specs/`, e dalle cartelle di `run-history/`. L'assenza di `turno.json` non basta: un cliente consegnato prima del turno automatico (per esempio `northwind-realty`, 24/09/2026) ha manifest e spec ma nessun checkpoint. In quel caso lo stato trovato va in `artifacts/<slug>/run-history/tracce-<sha12>/root/`, e il codice nuovo e' il primo libero. `<sha12>` e' l'hash di artifact e spec dello slug, senza `run-history` e senza `intake.json`. Un nuovo tentativo dopo un'interruzione ricalcola lo stesso nome, riusa l'archivio e riceve lo stesso codice. I temporanei di una scrittura interrotta (`.pending`, `.tmp`) non entrano nell'hash. Se un `run-manifest.run-*.json` leggibile dichiara una location e nessuno dichiara quella della cartella, la presa in carico si ferma con `location diversa`.

Un documento locale che nessuna ricevuta attribuisce non blocca la presa in carico. `src/intake/prepare-intake.mjs` lo copia in `client-docs/<slug>/revisioni/senza-ricevuta/<sha12>-<nome>`, rilegge la copia e la confronta byte per byte. Solo dopo sostituisce o toglie l'originale: nella cartella resta solo la fonte nuova. Fa eccezione una `NOTE.md` locale alla prima run: se la cartella Drive non porta una nota, quella locale resta al suo posto, perche' la legge la consegna. Se la copia non coincide, la presa in carico si ferma con `Non sovrascrivo`. `intake.json` elenca le copie in `senzaRicevuta`, e il checkpoint le riporta in `intake.senzaRicevuta` e in `avvisiConversione`.

| stato locale quando la cartella entra in 01 | presa in carico |
|---|---|
| niente (cliente nuovo) | `AI1` |
| `turno.json` con run aperta in 02 | blocco `run aperta in 02-in-corso`: il lavoro in volo non si sovrascrive |
| `turno.json` terminale | nuova run, archivio `run-history/<RUN>/` |
| `turno.json` con `redo` non terminale | stessa run e stesso archivio |
| nessun `turno.json`, ma codici run sul disco | nuova run, archivio `run-history/tracce-<sha12>/` |
| nessun `turno.json`, nessun codice run, documenti locali senza ricevuta | `AI1`, documenti copiati in `revisioni/senza-ricevuta/` |

`turno.json` resta il checkpoint della run corrente. Spec, manifest e consegna usano il nuovo codice; i file canonici `run-AI1` restano intatti. Le cartelle delle run archiviate rimaste in 03 risultano `outside_queue` solo se nome e ID Drive coincidono con il checkpoint archiviato. Senza ID restano bloccate per checkpoint assente.

La nuova cartella passa da 01 a 02 con suffisso del codice, per esempio `Cliente [AI-bis]`, poi arriva in 03 con quel nome. Camilla puo' copiare o spostare la cartella precedente in 01. Una vecchia cartella ancora in 03 resta intatta. Il trasporto verifica documento e ID prima e dopo il move; una destinazione omonima o un ID diverso ferma il passaggio, senza unire cartelle. `scarta` e i blocchi con identita della cartella confermata riportano la cartella al nome richiesto in 01. Se l'ID cambia dopo il move, BLOCCATO.md resta nella destinazione osservata, senza rollback ne' passaggio verificato. Dopo la correzione dell'identita serve una riprova esplicita. Una successiva correzione conserva run, snapshot e suffisso della destinazione.

AI-bis crea workflow nuovi con il suo prefisso e scrive solo draft. I cancelli della ri-run restano attivi e il turno non passa `--adopt`, `--skip-drifted` o `--publish`. La consegna completa o parziale elenca nomi, ID, stato e link dei workflow delle run precedenti letti dalla nuova discovery, compresa Ask AI. La presenza e' osservata prima dell'implementazione e salvata nel checkpoint; un inventario vecchio non vale come prova della nuova run. Se la discovery nuova manca, la consegna dichiara l'elenco non verificato. La persona in review decide quali workflow precedenti cancellare.

## Fonte cambiata su Drive (13/11/2026, D6 annullata)

Il tick confronta l'originale su Drive con la ricevuta della presa in carico in tre punti: prima di
riprendere il candidato, prima di riaprire un cliente fuori coda con un input nuovo, e sugli
handoff. `classificaFonte` (`src/turno/chiusura.mjs`) separa una fonte `diversa` (byte e
markdown diversi) da una `conversione` (stessi byte, markdown diverso: e' cambiato il
convertitore, un avviso per versione del codice e la run continua). Drive o parser che non
rispondono non provano niente: il tick riprova dopo.

Una fonte diversa su una run aperta, in qualunque fase, chiude la run: l'attesa
`source_changed` esce subito con `nuova_presa`, `esciDallAttesa` scrive `t.chiusura` e manda
un Telegram che dice se sul CRM restano draft. La cartella torna in 01 per ID Drive, e
l'intake la riprende come run nuova, con i suoi cancelli: un documento di un altro cliente lo
ferma il location ID. I draft della run chiusa restano intatti e la run nuova li elenca in
consegna. Una cartella nuova in 01 con un documento diverso da quello della run aperta chiude
la run nello stesso modo, e la vecchia resta in 02 come `<nome> [chiusa <run>]`; con lo stesso
documento e' un doppione e resta il blocco "run aperta". Una cartella vista in 03-fatto non si
chiude mai, qualunque stato dica il checkpoint (anche `human_handoff`, `blocked`, o un worker
morto fra lo spostamento in 03 e `fatto drive03`): `fonte_dopo_consegna` avvisa una volta per
versione del documento, e per rifarla una persona rimette la cartella in 01. `chiudiRun` rifiuta
una run osservata in 03. Una fonte cambiata che torna quella presa in carico toglie
`sourceChanged` e la run continua. `riprendi`, `implementa`, `consegna` e
`--review-correction` rifiutano una run chiusa o una fonte cambiata (`assertRunLegata`).

## Ripresa automatica e stato dei clienti (04/10/2026)

Il worker non chiede decisioni e ritenta da solo. `prepara` riprende un cliente quando
`recoveryDue` (`src/turno/lifecycle.mjs:133`) dice che il tentativo e' dovuto. L'inizio del
tentativo lo registra `beginRecovery` (`scripts/turno.mjs:922`), prima del lavoro: l'attesa
parte da li', qualunque sia l'esito. Un cliente chiuso viene ripreso con `finish` solo se la
chiusura non regge piu': la prova del manifest e' rotta, `azioneChiusura` (`src/turno/chiuso.mjs:69`), la cartella non e' in 03, `stage !== '03-fatto'` (`scripts/turno.mjs:832`), oppure review o note su Drive non sono piu' quelli
provati, o l'originale non si legge piu', `verificaChiuso` (`src/turno/chiuso.mjs:22`). Un originale diverso non la riapre: la
consegna resta e avvisa con `fonte_dopo_consegna`. L'attesa la calcola `recoveryRetryAt` (`src/turno/lifecycle.mjs:127`):

| azione di ripresa | prossimo tentativo |
|---|---|
| `author` | 15 minuti, raddoppiati a ogni tentativo fino a 6 ore, senza limite di tentativi: le sessioni del modello le conta il budget dell'autore |
| `recover`, `implement`, `report`, `finish`, `setup_retry` | 15 minuti, raddoppiati a ogni tentativo fino a 6 ore, senza limite di tentativi |

Un preflight di implementazione ripreso dopo la review usa `recovery_retry` dopo il primo tentativo. Alla scadenza il turno consegna in parziale se esiste un piano idoneo, altrimenti registra l'uscita dalla coda.

Un autore che non riparte senza consumare budget (avvio fallito, sessione uccisa, revisore
assente) entra nell'attesa `author_retry` ed esce dalla coda dopo 24 ore o 8 tentativi, con un referto.

`recover` diventa `implement` quando l'implementazione non ha scritto niente sul CRM,
`implementazioneSenzaScritture` (`src/turno/lifecycle.mjs`): nessuna riga dell'audit per la
location dopo `worker.implementationStartedAt` (dall’inizio della run per i vecchi checkpoint con `fasi.spec` senza marcatore), assenza di un ledger di scrittura e nessun apply registrato oppure un apply uscito
con errore senza manifest della run. Senza scritture non c'e' niente da riconciliare, e `recover`
fallirebbe per sempre sul manifest assente. Il tick toglie l'apply fallito e lo conserva in
`applyFallitoHistory`, separata da `implementationRecoveryHistory` che conta il solo `setup_retry`. Un audit illeggibile non prova zero scritture: resta `recover`.

Il backoff non e' piu' l'ultima parola. Ogni stato in cui un cliente aspetta ha una riga in
`ATTESE` (`src/turno/attese.mjs`) con la sua uscita e la sua scadenza, e il tick la applica
(`esciDallAttesa` in `scripts/turno.mjs`). L'orologio parte la prima volta che il tick osserva lo
stato (`t.attesa.dal`): un record scritto prima del deploy comincia a contare dal deploy. Un
accesso API bloccato esce dalla coda dopo 72 ore con un Telegram e nessuno Slack; una recovery che non
chiude in 24 ore o 8 tentativi fatti dentro l'attesa consegna in parziale o esce dalla coda; un
tecnico Slack mai risolto dopo 2 ore lascia valere il solo canale. Un cliente uscito dalla coda ci
rientra quando cambia il suo stato o un suo input, per esempio con `recovery-force`. Un piano di recovery i cui residui hanno tutti
l'uscita `salta_workflow` si consegna in parziale subito (D1), senza approvazione umana.

Il tetto di 6 ore e' `RECOVER_BACKOFF_MAX_MS` (`src/turno/lifecycle.mjs:125`). Dentro
`recover` ogni operazione correttiva resta a due tentativi per workflow:
`row.attempts < 2` (`src/run/recovery.mjs:34`).

Un tentativo e' dovuto subito, fuori dall'attesa, quando cambia uno dei due valori che
`improntaRipresa` (`scripts/turno.mjs:1037`) calcola a ogni tick:

- L'impronta degli input del cliente, `recoveryFingerprint` (`src/turno/lifecycle.mjs:96`).
  Copre lo spec, la data di `recovery-force` (`src/turno/lifecycle.mjs:101`), la presenza
  di un blocco d'accesso registrato, `access-blocked` (`src/turno/lifecycle.mjs:105`), nome,
  ID, dimensione e data di modifica dell'originale e di `NOTE.md` (`src/turno/lifecycle.mjs:106`) nella cartella Drive, e la configurazione Slack. Non copre
  il codice ne' le prove del manifest: cio' che un tentativo riscrive non e' un input nuovo.
  Registrare o togliere un blocco d'accesso invece lo e'.
- La versione del codice, `recoveryCodeVersion` (`src/turno/code-version.mjs:11`): l'hash
  dell'albero committato in HEAD, senza i dati del cliente elencati in `CLIENT_DATA` (`src/turno/code-version.mjs:5`). Un file modificato e non committato non conta. Il turno
  la legge una volta per processo, `turnoCodeVersion` (`src/turno/code-version.mjs:21`).

Un'impronta nuova fa ripartire il conteggio da uno. Codice nuovo concede un tentativo
subito, ma il conteggio continua e con lui l'attesa: `beginRecovery` (`src/turno/lifecycle.mjs:176`). Un record scritto prima che esistesse la versione del
codice la prende come base senza un tentativo in piu': `adoptRecoveryBaseline` (`scripts/turno.mjs:863`).

Per forzare un tentativo subito esegui `touch artifacts/<slug>/recovery-force`. Conta la
data del file, quindi ogni `touch` forza un nuovo tentativo.

Dal 22/10 il file `artifacts/<slug>/recovery-access.json` si legge per superficie.
Schema1 con fallimento UI osservato limita UI/Ask AI, non le API. I metadata
GET location schema2/3 riconosciuti sono advisory: non escludono Ask AI ne' API.
Restano necessari autorizzazione live, binding e stato draft. I record storici restano identici e non
provano ripristino dell'account. Dinieghi API/auth, identità assente e record
sconosciuti o corrotti restano bloccanti; `recovery-force` non li aggira.
Le riserve UI indisponibili restano pendenti nella consegna parziale.

### Ripresa della lane Ask AI fermata dal tempo (28/10/2026)

Una lane Ask AI che si ferma per tempo non chiude il cliente in parziale. La decide una
sola funzione pura, `decidiRipresaAskAi` in `src/run/ripresa-askai.mjs`, dagli esiti della
riserva letti da `leggiRiserva` (stesso binding di spec, cliente, location e run), dallo stop
dell'ultima esecuzione normalizzato da `causaFermo` (`src/run/askai-fermo.mjs`), dalle
generazioni residue della location e dalle riprese gia' registrate in `ripreseTempo` della
ricevuta `askai-reserve.run-<RUN>.json`.

- Scatta solo se l'ultima esecuzione della lane si e' fermata per tempo e la location ha
  `laneAskAi`. Quota giornaliera, rate limit, UI negata ed eccezioni consegnano come prima.
  Una lane finita con voci fallite resta D1.
- Riprende le voci mai tentate e le voci fallite con causa non definitiva: `dialogo-aperto`,
  `salvataggio-ui-*`, `domanda-*`, `risultato-parziale`, `rilettura-difforme` e
  `tempo-esaurito` hanno due riprese per voce, `setup_required` una. Un dialogo aperto
  continua lo stesso workflow dal giornale, mai un secondo workflow con lo stesso nome. Un
  workflow rinominato, spostato o modificato dopo la nostra rilettura resta intatto.
- Prima di ripartire `recover` legge la lista live: una voce il cui nome (anche senza prefisso,
  come i riferimenti fra workflow) e' gia' di un workflow non nostro esce come `protected`. Su
  un cliente riaperto, una voce tentata il cui draft il server dice cancellato l'ha tolta il
  revisore: esce con causa `cancellato-in-review` e non si ricrea.
- Si ferma dopo 4 riprese per run, se l'ultima ripresa non ha tentato nessuna voce o se la
  quota residua non apre una voce. Le voci tentate si misurano dopo la lane, dal campo
  `iniziato` delle righe del referto. Allora la consegna parziale porta le cause vere.

Il flusso usa la recovery. Dopo implement il turno non consegna: segna `esito.ripresaAskAi`.
Al tick dopo `recover` calcola la decisione una volta, la scrive in `plan.ripresaAskAi` del
piano e sceglie `resume_askai` (`ripiego` e' l'azione senza ripresa). Con `--apply` riprende
la lane sulle voci del piano con la scadenza del worker, senza consegna. Il tick successivo
rifa' il piano: altra ripresa, consegna completa o parziale. Ogni giro ha 60 minuti e segue
l'attesa della recovery: se `recovery_retry` scade su un piano `resume_askai`, si consegna il
ripiego parziale con la causa `attesa-recovery-scaduta`.

Gli agganci nel turno stanno in `src/turno/ripresa-askai.mjs`. Un cliente gia'
`delivered_partial` con l'ultima lane fermata dal tempo si riapre una volta sola: solo un
handoff chiuso prima di questa regola, cioe' senza `humanHandoff.ripresaAskAi`, che ogni
consegna parziale nuova scrive. L'handoff accettato passa in `handoffRiaperti` con le prove 03
di allora, e il cliente torna alla recovery. Il cliente riaperto non riscrive ne' ricrea un
compilato (`riaperto_senza_riscrittura`), e si consegna solo con un piano `deliver` o
`deliver_partial`: un piano che aspetta lo lascia alla recovery. Un errore della recovery
prima della nuova consegna lo lascia alla recovery se e' transitorio. Altrimenti, se una
ripresa dopo la riapertura ha gia' tentato voci, consegna il ripiego parziale con la causa
`recovery-fallita`; se no ripristina la consegna parziale di prima. In tutti e due i casi
l'errore arriva su Telegram. Prima di ogni consegna parziale nuova dopo una riapertura o una
ripresa, `deliver-askai` e `deliver` rigenerano la delivery, cosi' la review racconta le voci
riprese. La cartella resta in `03-fatto` e la nuova consegna la riusa, con lo Slack che dice
quale consegna sostituisce. Sui dati del 28/10 solo harbor-cafe risponde a questa condizione.

Per leggere lo stato esegui `node scripts/turno.mjs stato`. La tabella mostra per ogni
cliente stato, ultima fase di lavoro con il suo orario, tentativi, ultimo e prossimo
tentativo e blocco reale (`clientView` in `src/turno/lifecycle.mjs`). Le fasi di referto
(`recovery`, `consegna`, `slack`, `referto`, `commit`) non contano come avanzamento finche'
il cliente non e' chiuso. `artifacts/turni/queue.json` riporta anche il motivo per cui un
cliente aspetta.

Una cartella in `03-fatto` senza checkpoint, ferma da prima del 01/10/2026 17:52 UTC e
senza omonimi fra i checkpoint, e' `outside_queue`: consegna precedente al turno
automatico, niente da riprendere. Ogni altra cartella senza checkpoint resta `blocked`.

Gli avvisi Telegram di un turno interrotto partono una volta ogni 24 ore per chiave:
cliente, run, stato e causa dell'errore, con le cifre normalizzate. Una causa diversa
parte subito. Il registro e' `artifacts/turni/avvisi.json`. Un guasto del codice usa la
chiave comando e causa.

Decisione di Vlad del 29/10/2026. Per `intake_transitorio` (`accesso location non confermato`,
`inventario`, `contratto authoring`, `lettura sorgente temporaneamente indisponibile`) il Telegram resta silenzioso finche `ritentoIntake`
restituisce `riprovaDopo`. `turno.esito.telegram` registra `rimandato al fallimento definitivo`.
Il confine del reader distingue timeout, rete e quota riconosciuti dagli errori del parser.
Il timeout di lettura resta 30 secondi e i limiti byte restano invariati. Un errore di
trasporto non diventa una richiesta di rinominare o ricaricare il documento. Limiti,
accesso negato e guasti sconosciuti restano bloccanti, senza classificazione transitoria
per difetto. `scan:lettura-sorgente` conserva durata, codice, segnale, PID e conteggi byte,
mai contenuto della sorgente o stderr grezzo. Byte parziali di una lettura fallita non
passano al parser. La diagnosi di trasporto non prova la causa interna del rallentamento.
Quando manca il prossimo ritento, parte l'avviso definitivo. La chiave aggiunge
`:definitivo:<primaAt>` per distinguerlo da un avviso precedente alla nuova politica.
Il tick successivo lascia la cartella segnalata e non ripete l'avviso. Restano scritti
`BLOCCATO.md`, la copia su Drive, il registro delle segnalate e il referto locale.
I blocchi `intake_input`, le cartelle omonime e i checkpoint avvisano subito.

### Consegna parziale superata da una consegna completa

Un handoff umano accettato (`delivered_partial`) passa a `completed` da solo quando la
pipeline prova una consegna completa successiva. Il controllo gira in `raccogliRiprese`
a ogni tick e usa `supersedeHumanHandoff` in `src/turno/human-handoff.mjs`. Servono tutte
queste prove sulla stessa run:

- manifest valido con apply, review e delivery `passed` (`verifiedCompletion`);
- `delivery.run-<run>.md` identica all'evidenza del manifest e pulita (`statoPulito`);
- fonte invariata: `sourceSha256` del manifest uguale al binding dell'handoff e
  all'intake, originale su Drive con lo stesso hash;
- location invariata fra manifest, binding, intake e `clients/<slug>.env`;
- nessuna notifica Slack precedente `sending` o `uncertain`.

Se una prova manca, l'handoff resta accettato e `artifacts/turni/queue.json` riporta il
motivo. Se le prove ci sono, `turno.json` conserva l'handoff con `status: superseded` e
`supersededBy` (data, manifest, hash di delivery e apply, location, fonte). Le prove 03
della consegna parziale passano in `supersededBy.previous`. Il cliente prende l'azione
`finish`, mai `recover`: nessuna scrittura CRM. Il percorso normale carica
`delivery.run-<run>.md` nella cartella 03 accanto alla review parziale e la rilegge per
hash. Poi notifica canale e DM con una chiave nuova e la riga «Sostituisce la consegna
parziale». Infine registra la nuova prova 03. Una ripresa dopo un
crash rifà solo le ricevute mancanti.

### Ripresa dopo errore del solo setup

`node scripts/turno.mjs riprendi --client <slug> --retry-setup-failure` è ammesso solo se:

- l'implement precedente è uscito con codice 1;
- il manifest è integro e legato allo stesso client, location e hash dello spec approvato;
- l'identità è provata, setup è fallito esclusivamente su `tag-readback`, e plan/apply sono entrambi `not_run`;
- una discovery live read-only conferma che la lista workflow non è cambiata rispetto all'inventario precedente.

Il retry riusa lo stesso spec/run e rilegge gli asset già creati prima di crearne altri. Non usare questa modalità per un plan/apply iniziato, altri errori di setup o prove mancanti: fermarsi e fare review manuale degli artifact.

Esegui `node --test tests/turno-orchestrator.test.mjs` per verificare lock, packet, zero chiamate modello a Drive vuoto, budget persistito e una sola apply. I test iniettano il runtime del modello. Il controllo live del processo e del cron resta al collaudo Linux del coordinatore.

## Timeout e ripresa dopo la correzione del runner

L'autore ha un budget Hermes di 1200 secondi, il revisore di 720. Il processo esterno
ha 15 secondi aggiuntivi per la chiusura. Con 720 secondi anche per l'autore, dal 03/10
al 07/10 erano scaduti 15 tentativi su 27; i riusciti avevano mediana 553 e massimo 654. `DELERA_AUTHOR_SECONDS` e
`DELERA_REVIEW_SECONDS` consentono valori positivi espliciti. Le fasi deterministiche
conservano i loro limiti separati.

Dopo quattro tentativi contati il cliente esce dalla coda con `author_failed` e
`BLOCCATO.md`. Una nuova o aggiornata `NOTE.md` nella cartella Drive lo riapre al
tick successivo con altri quattro tentativi sulla stessa run; senza input nuovo resta fuori
coda. Lo riaprono anche gli altri input dell'impronta di rientro: spec modificato in `specs/`,
`touch artifacts/<slug>/recovery-force`, blocco d'accesso API registrato o tolto. Un documento originale corretto invece chiude la run: basta caricarlo nella stessa
cartella al posto della vecchia versione, anche con un nome diverso purche' resti l'unico
documento (`fonteSuDrive`, `src/intake/drive-transition.mjs`). Il tick lo legge prima di riaprire
l'autore e prima di mettere il cliente fuori coda, quindi nessuna finestra si consuma, e la
cartella torna in `01-da-implementare`. Senza originale e senza un sostituto unico il tick avvisa
Telegram una volta al giorno (`originale-assente`) invece di aspettare in silenzio. Il location ID
del documento nuovo non autorizza niente: lo verifica l'intake.
L'intake la riprende come run nuova (`AI-bis`) dopo qualche minuto, con quattro tentativi
nuovi. `BLOCCATO.md` dice entrambe le strade. A mano, la stessa finestra nuova si apre con
`node scripts/turno-worker.mjs --owner <owner-unico> --resume-client <slug> --retry-author`,
in un processo dedicato che sopravvive alla sessione SSH. Il comando e' rifiutato se
restano tentativi, o se spec, apply o una richiesta di implementazione sono gia'
registrati. Il budget e le finestre sono in `docs/author-recovery.md`.

Il collaudo del 1 ottobre ha superato 1.022 test Node nella copia Linux isolata prima
della distribuzione della correzione del timeout. La copia è stata rimossa e il lavoro
è ora sul ramo `main` del repository operativo. Il log resta in
`artifacts/timeout-recovery-linux-validation-20261001.log`. La prova live su Oak Street Bakery
è distinta dai test con modello simulato e viene verificata dagli artifact della run.

## Runtime Hermes gestito

L aggiornamento Hermes installato può rilanciare la CLI nel proprio Python gestito.
Il wrapper risolve quel runtime prima di installare la capability e rilancia se stesso,
con tutti i flag dei percorsi e dell audit. Importa poi il bootstrap prima di restringere
i tool. `HERMES_DISABLE_LAZY_INSTALLS=1` impedisce al worker di completare aggiornamenti
Hermes durante la generazione. Il gateway resta indipendente e non viene riavviato.

Da Hermes 0.22.7 ogni chat della CLI, anche `--oneshot` con `--query-file`, gira nel
gateway: il processo che la lancia fa solo da trasporto e la capability non arriva
all agente. Per questo il writer non lancia la CLI. Legge i flag che costruisce
`writerArgs` (`src/turno/runtime.mjs`) e rifiuta ogni altro flag. Poi costruisce l agente
nel proprio processo con `run_agent.AIAgent` di Hermes, come faceva `run_oneshot` prima
che Hermes 0.23 lo togliesse (commit upstream `936f3465f8`). Aggiunge `--max-turns`,
`--run-budget`, `--in` e `--ignore-rules`. Se l agente offre un tool fuori dalla
capability, alla costruzione o in una richiesta al modello, il writer esce con un codice
diverso da 0 e quella richiesta non parte. `--list-tools` costruisce lo stesso agente e
stampa i suoi tool senza chiamare il modello.

Se l agente non arriva a costruirsi (un import di Hermes che manca, credenziali del
provider, un tool in piu' alla costruzione), il writer esce con 3 e nessuna richiesta
parte. Il runtime lo registra come `failureKind: "startup"`, che non consuma il budget
dell autore (`docs/author-recovery.md`).

Lo stato `author.status: writing` prova soltanto la prenotazione del ciclo, non l avvio del processo o la ricezione della
richiesta da parte del provider. Le letture reali risultano dall audit, lo spec dal file,
e l approvazione dalla review. `--list-tools` da solo non prova una chiamata del modello.

Un worker fermato a meta' tentativo non serve una ripresa a mano: con tentativi residui
il tick riprende l'autore dallo spec a frammenti su disco.

## Correzione umana di uno spec respinto o parziale

Una persona può correggere uno spec respinto dalla review semantica oppure completare
un parziale archiviato e legato alla fonte. Il percorso non avvia un nuovo autore e non
consuma né concede tentativi, anche quando il budget è esaurito. Con tentativi residui
una correzione respinta riporta il cliente all autore (`src/turno/lifecycle.mjs`).
Il candidato completo va in `artifacts/<slug>/spec-correction.run-<run>.json`.
`specs/` conserva lo spec precedente fino al superamento del cancello.

`node scripts/turno-worker.mjs --owner <owner-unico> --resume-client <slug> --review-correction --by "<chi>" --reason "<perché, con le righe della fonte>"`

Il cancello richiede `author.status: failed`, oppure una correzione interrotta: un worker
morto a metà lascia la riga `reviewing` e l autore `checking` o `reviewing`. In quel caso
si presenta una correzione nuova, con un contenuto diverso da quello interrotto: `specs/`
deve contenere il candidato interrotto oppure lo spec di prima. Distingue due origini:

- `semantic-rejected`: rifiuto semantico legato al digest dello spec e alla fonte corrente.
- `bound-partial`: `partialCheckpoint` verificato su un archivio integro con
  `authoring_progress.complete:false`. Ricontrolla percorsi e binding del packet,
  digest del catalogo, fonte corrente dell intake, NOTE, riferimenti tecnici, letture
  effettive, hash dello spec e numero di workflow. Uno stato fallito senza queste prove
  non ammette il completamento.

Una correzione precedente respinta o fallita conserva l origine. Per `bound-partial`
il cancello ricontrolla anche il checkpoint e l archivio parziale originali nella history.
Le vecchie correzioni senza `origin` mantengono il percorso semantico.

Per entrambe le origini servono nessuna fase spec o apply né richiesta di implementazione,
`specs/` identico allo spec precedente e archiviato, candidato completo legato a cliente,
run e fonte dell intake. Il contenuto deve essere nuovo. Il confronto usa il JSON con le
chiavi ordinate, tutti gli spec archiviati dell autore e tutte le correzioni registrate.
Il limite resta tre correzioni per la stessa fonte. Un rifiuto del cancello non modifica
lo spec né `turno.json`.

Sotto il lock del cliente il worker installa il candidato, esegue `author-check` e la
stessa review semantica indipendente dell autore, una sola volta per contenuto.
Registra `humanCorrections[]` e `author.humanCorrection` con origine, autore, motivo,
digest prima e dopo, percorsi JSON cambiati ed esito. Il comando non implementa.
Solo con `author.status: approved` il tick successivo sceglie `implement` per quel cliente,
con i normali cancelli CRM. Un candidato completo non prova da solo la copertura della
fonte, che resta compito del controllo offline e della review semantica.
