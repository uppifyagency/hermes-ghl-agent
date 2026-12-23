# Agente

[English](../agent.md) · [Indice](README.md)

L'agente (`agent/`) esegue il motore senza una persona alla tastiera. Prende un brief da una
coda, fa scrivere lo spec a un modello, lo fa rivedere da un secondo modello, esegue il motore
in bozza, mette il documento di consegna accanto al brief e manda il messaggio di revisione.
Il documento lo legge comunque una persona, che poi pubblica.

![Architettura](../../assets/architecture.svg)

## Un turno

Hermes esegue il job `ghl-agent-tick` ogni cinque minuti in modalità `--no-agent`: uno script
avvia `agent/scripts/turno-tick.mjs`, e nessun modello viene chiamato per guardare una coda
vuota. Quando c'è uno slot libero, il worker:

1. **Prepara.** Legge la sorgente, esegue l'intake (conversione del documento, identità),
   controlla dal vivo identità e appartenenza dell'utente di servizio alla location, controlla
   l'allowlist, aggiorna l'inventario. Due clienti possono lavorare insieme; lo stesso cliente
   mai.
2. **Scrive lo spec.** Prepara il pacchetto (`ghl author-packet`) e fa scrivere lo spec al
   modello. L'autore può scrivere solo il suo file di uscita: niente codice, login, CRM, Drive
   o Slack. `ghl author-check` lo valida offline.
3. **Revisiona.** Un modello separato confronta brief e spec. Una revisione malformata, non
   legata allo spec corrente o con un problema bloccante impedisce l'apply. Uno spec parziale
   non si applica mai.
4. **Implementa.** `ghl implement --apply`: setup, workflow in bozza, rilettura, review,
   documento di consegna. Identità, appartenenza e allowlist si rileggono prima di ogni
   scrittura.
5. **Consegna.** Copia il documento di consegna accanto al brief, sposta la cartella nella
   fase "fatto" e manda il messaggio di revisione al revisore tecnico nominato nel brief (o al
   consulente strategico).

Anche quando il brief tace sul tracciamento, `implement --apply` prepara i campi
UTM Source, Medium, Campaign, Term e Content sul contatto e sull'opportunità. Crea anche la
[dashboard Vendite e acquisizione](../../engine/knowledge/api/dashboard.md) per
gli amministratori della location. La dashboard usa la prima attribuzione di HighLevel.
Verifica che i moduli e le integrazioni popolino i campi. La consegna segnala le
fasi mancanti e i permessi inattesi. I conteggi per fase mostrano la posizione
attuale delle opportunità create nel periodo selezionato.

La stessa esecuzione crea i KPI di vendita: conversione, tasso di mancata risposta, lead
senza UTM e risultati per fonte e campagna. Li riempiono quattro o cinque workflow `[KPI]`,
scritti in bozza: i grafici restano vuoti finché una persona non li pubblica e contano solo
i lead arrivati dopo. Cinque minuti dopo la nascita dell'opportunità gli UTM si leggono una
volta sola: dall'opportunità se ne ha almeno uno, altrimenti dal contatto. Con più pipeline di vendita possibili il motore non crea i KPI e la
consegna lo segnala. I dettagli stanno in
[dashboard.md](../../engine/knowledge/api/dashboard.md).

Se una run si ferma dopo l'inizio di apply, il turno successivo la riprende con
`ghl recover` sullo stesso spec. La recovery rilegge ID, stato di bozza, versione e impronta,
e riscrive solo i workflow mancanti o parziali che questa pipeline possiede in modo provato.
Non adotta e non pubblica mai. Riprova dopo 15 minuti, raddoppiando fino a 6 ore, e si arrende
dopo 24 ore o 8 tentativi con un solo avviso. Il turno completo è in
[agent/docs/cron-prompt.md](../../agent/docs/cron-prompt.md) (EN).

## Adapter

**Sorgente** (`source.kind`): dove arrivano le cartelle dei clienti. Ogni cartella passa per
tre fasi: da fare, in corso, fatto.

| Tipo | Fasi (nomi di default) | Serve |
|---|---|---|
| `local` | `inbox/`, `in-progress/`, `done/` sotto `source.local.path` | niente |
| `drive` | `01-todo`, `02-in-progress`, `03-done` sotto `source.drive.root` | `rclone` con un remote chiamato `source.drive.remote` |

**Notifiche**: chi legge il risultato.

| Canale | Tipi | Corpo |
|---|---|---|
| `notify.review`: la consegna, per i revisori | `slack`, `webhook`, `stdout` | JSON del webhook `{"kind": "review", "text": "..."}` |
| `notify.alerts`: l'operatore (run bloccata, tick fallito, login scaduto) | `slack`, `webhook`, `stdout`, `hermes` | JSON del webhook `{"kind": "alert", "text": "..."}` |

Slack usa la Web API con un token bot (scope `chat:write`, `users:read`, `im:write`,
`channels:history`). `hermes` esegue `hermes send --to <target>`, quindi gli avvisi arrivano
su qualunque piattaforma collegata al gateway Hermes. Un avviso parte una volta ogni 24 ore
per cliente, run, stato e causa.

## Configurazione

Copia [`agent/config.example.yaml`](../../agent/config.example.yaml) in `agent/config.yaml`
(ignorato da git), oppure punta `AGENT_CONFIG` alla tua copia. Ogni chiave è facoltativa. I
segreti non vanno mai nel file: una chiave che finisce in `_env` nomina la variabile
d'ambiente che li contiene. `agent/tests/config.test.mjs` fallisce se una chiave esiste nel
codice e non nell'esempio, o viceversa.

| Chiave | Default | Significato |
|---|---|---|
| `workspace` | la cartella del motore | radice dei dati condivisa col motore: `clients/`, `specs/`, `artifacts/`, `client-docs/`, `locations.allow.json` |
| `language` | `en` | lingua dei messaggi per le persone: `en` o `it`. I documenti per il CRM restano nella lingua del brief |
| `timezone` | `UTC` | fuso IANA per le date nei messaggi e per il cron |
| `app_origin` | `app.gohighlevel.com` | host dell'app GoHighLevel. Le agenzie white-label mettono il loro dominio |
| `service_account.email` | nessuno, obbligatorio per l'intake | l'utente GoHighLevel con cui entra l'agente. L'intake rifiuta una location dove non è admin |
| `queue.started_at` | vuoto | data-ora ISO. Le cartelle "fatto" più vecchie e senza checkpoint contano come consegnate a mano |
| `host.display` | vuoto | display X per un login con browser visibile su una VM, per esempio `:99` |
| `source.kind` | `local` | `local` o `drive` |
| `source.stages.todo` / `.doing` / `.done` | vedi Adapter | nomi delle cartelle di fase |
| `source.drive.remote` / `.root` | `gdrive` / `""` | remote rclone e cartella base |
| `source.local.path` | `queue` | cartella delle tre fasi, relativa al workspace |
| `notify.review.kind` | `stdout` | `slack`, `webhook` o `stdout` |
| `notify.review.slack.channel` | vuoto | ID del canale dei revisori (`C…`, `G…`, `D…`) |
| `notify.review.slack.token_env` | `SLACK_BOT_TOKEN` | variabile con il token del bot |
| `notify.review.slack.api_base` | `https://slack.com/api` | URL base della API Slack |
| `notify.review.slack.dm` | `true` | manda anche un messaggio diretto al revisore nominato nel brief |
| `notify.review.webhook.url_env` | `AGENT_REVIEW_WEBHOOK_URL` | variabile con l'URL del webhook |
| `notify.alerts.kind` | `stdout` | `slack`, `webhook`, `stdout` o `hermes` |
| `notify.alerts.slack.*` | come per review | canale, variabile del token, URL base |
| `notify.alerts.webhook.url_env` | `AGENT_ALERT_WEBHOOK_URL` | variabile con l'URL del webhook |
| `notify.alerts.hermes.bin` / `.profile` / `.target` | vuoto / `default` / obbligatorio | `hermes -p <profile> send --to <target>` |
| `author.provider` / `.model` / `.reasoning` | `openai-codex` / `gpt-6.3-astra` / `medium` | il modello che scrive e rivede lo spec, tramite Hermes. Le credenziali restano in Hermes |
| `author.hermes_profile` / `.hermes_home` | `ghl` / `~/.hermes/profiles/ghl` | profilo Hermes e sua cartella |
| `author.python` | `/usr/bin/python3` | il Python che esegue `agent/scripts/hermes-file-writer.py` |
| `author.author_seconds` / `.review_seconds` | `1200` / `720` | budget di tempo. `ENGINE_AUTHOR_SECONDS` e `ENGINE_REVIEW_SECONDS` li sostituiscono |

I default del modello autore sono quelli dell'installazione da cui l'agente è stato estratto.
Va bene qualunque provider supportato da Hermes; misura costo e qualità sui tuoi brief prima
di cambiarlo.

## Hermes

L'agente gira su [Hermes Agent](https://github.com/NousResearch/hermes-agent) di Nous
Research (MIT), installato da upstream a una versione fissata (`v0.23.6`) e mai incluso nel
repository. `node agent/scripts/hermes-render.mjs` genera dalla tua configurazione il profilo
Hermes (sette toolset, nessun server MCP, le skill di `agent/hermes/skills/`), `SOUL.md`, il
job cron e lo script del tick. Passi: [agent/docs/hermes.md](../../agent/docs/hermes.md) (EN).
Versione e licenza: [agent/hermes/UPSTREAM.md](../../agent/hermes/UPSTREAM.md).

## Cosa l'agente non fa mai

Non pubblica, non adotta, non scrive fuori dalla location in allowlist, non indovina type
string. Questi controlli stanno nel motore e girano a ogni scrittura: l'agente non può
aggirarli. L'agente aggiunge i suoi: un comando di implementazione solo in bozza, l'autore
chiuso in un file di uscita, una revisione prima di apply, un avviso per causa ogni 24 ore.

## Test

```sh
cd agent && npm ci && npm test
```

1.097 test offline: fixture, shim nel PATH e server finti locali sostituiscono GoHighLevel,
Drive, Slack e il modello. I lock del worker vogliono Linux, quindi la suite completa gira in
Docker (`node:26-bookworm` con `pandoc`, `poppler-utils`, `catdoc`, utente non root,
`--network none`). `agent/tests/e2e-offline.test.mjs` porta un brief fittizio da una inbox
locale fino al documento di consegna e al messaggio di revisione su stdout.

## Recupero di una riserva Ask AI incompleta

Questa distribuzione prepara i prompt ma non include la scrittura tramite UI Ask AI.
Anche con `laneAskAi: true`, il worker conserva i draft e le ricevute della riserva.
Non riapre una consegna accettata per ritentare la UI.

Per una riserva incompleta, cerca `RECOVERY_LIMIT askai-ui-unavailable` e
`ripresaAskAi.riprendi: false` nell’output della recovery. Verifica ogni voce
rimasta aperta sul draft e sulle prove registrate prima di completarla a mano.
Un draft assente non dimostra che la voce sia chiusa. Il worker può consegnare
un referto parziale se almeno un workflow compilato corrisponde alla scrittura
registrata, tutti i blocchi residui sono superabili saltando le singole voci e la
ricevuta di apply è legata al piano corrente. Un piano `wait` non autorizza la
consegna. Il solo codice di uscita zero non prova il completamento.
