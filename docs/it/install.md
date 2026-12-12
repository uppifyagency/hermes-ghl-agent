# Installazione

Da una macchina Ubuntu 24.04 vuota a un agente in funzione. English: [docs/install.md](../install.md).

## Requisiti

- Ubuntu 24.04, x86_64 o arm64, con systemd. Altri sistemi: non supportati (i lock del worker
  usano `flock` e `/proc`).
- Un utente non root che può usare `sudo` (pacchetti, `loginctl enable-linger`).
- Accesso di rete a `nodejs.org`, `github.com`, `raw.githubusercontent.com` e ai mirror Ubuntu.
- Git e accesso in lettura a questo repository.

## Installare

```sh
git clone https://github.com/uppifyagency/hermes-ghl-agent.git ~/hermes-ghl-agent
~/hermes-ghl-agent/install/hermes-ghl-agent init
```

Il primo lancio collega `~/.local/bin/hermes-ghl-agent` a quello script: dopo bastano
`hermes-ghl-agent init`, `hermes-ghl-agent doctor` (apri una nuova shell di login una volta se
`~/.local/bin` non era ancora nel `PATH`).

`init` chiede lingua, fuso orario, host di GoHighLevel, email dell'utente di servizio, provider
e modello LLM, da dove arrivano i brief (cartella locale o Google Drive) e dove vanno i messaggi
di revisione e gli avvisi (Slack, webhook o stdout). Poi:

1. Controlla il sistema operativo.
2. Installa i pacchetti di [`install/system-deps.txt`](../../install/system-deps.txt), l'unica
   lista, la stessa che usano il Dockerfile e `doctor`.
3. Installa Node alla versione di `engine/.node-version` (tarball ufficiale, SHA-256
   verificato) in `~/.local/share/hermes-ghl-agent/` ed esegue `npm ci` in `engine/` e `agent/`.
4. Scrive `~/.config/hermes-ghl-agent/config.yaml` (chiavi: `agent/config.example.yaml`),
   `secrets.env` (solo i nomi delle variabili) e `~/.config/ghl-engine/identity.env`, tutti 600.
5. Installa Hermes Agent da upstream al commit fissato in
   [`agent/hermes/UPSTREAM.md`](../../agent/hermes/UPSTREAM.md) (Nous Research, MIT), con
   l'installer di upstream, in `~/.hermes/hermes-agent`.
6. Installa Chromium per il login in GoHighLevel (Playwright, con le librerie di sistema).
7. Genera il profilo Hermes e lo script del tick in `~/.hermes/profiles/ghl/`.
8. Installa e avvia le unità systemd utente `hermes-ghl-gateway.service` e
   `hermes-ghl-tick.timer` (ogni 5 minuti) e attiva il linger.

Ogni passo prima controlla e non cambia nulla se è già fatto: rilancia `init` dopo un pull o
dopo aver modificato la config. `init` non scrive mai un segreto e tiene le credenziali fuori dal repository.

### Senza domande (CI, installazioni da script)

```sh
~/hermes-ghl-agent/install/hermes-ghl-agent init --non-interactive --config answers.yaml
```

`answers.yaml` usa le chiavi di `agent/config.example.yaml`; `service_account.email` è
obbligatoria. I lanci successivi senza `--config` tengono la config installata.

| Opzione | Effetto |
|---|---|
| `--skip-hermes` | non installa Hermes (l'autore dello spec non può girare; `doctor` avvisa) |
| `--skip-browser` | non installa Chromium (`ghl session` non può fare login; `doctor` avvisa) |
| `--no-systemd` | non installa le unità; stampa i comandi da avviare a mano |

Senza un gestore systemd utente (container, WSL senza systemd) `init` se ne accorge e stampa
l'alternativa manuale: `hermes -p ghl gateway run` in tmux o screen, e il tick in `crontab -e`.

## Dopo init (a mano)

1. Metti i valori delle variabili elencate da `init` in `~/.config/hermes-ghl-agent/secrets.env`
   (token del bot Slack, URL del webhook, API key del provider).
2. Senza `author.key_env`: fai il login del provider per il profilo, `hermes -p ghl model`.
3. In GoHighLevel aggiungi l'utente di servizio a ogni location cliente come utente admin.
4. Imposta `GHL_PASSWORD` in `~/.config/ghl-engine/identity.env` ed esegui
   `hermes-ghl-agent login --location-id <id>` con l’ID esatto di 20 caratteri.
   Per il login manuale con schermo grafico lascia vuota la password e anteponi
   `HEADED=1` al comando. La sessione condivisa non autorizza scritture.
5. Autorizza ogni location: `hermes-ghl-agent authorize --slug <slug> --location-id <id>`.
   Legge la location dal vivo, controlla l'utente di servizio e scrive `clients/<slug>.env`.
   Poi ratifica la location a mano in `engine/locations.allow.json`: senza, nulla scrive.
6. Metti una cartella cliente con il suo brief in `inbox/` della coda (o `01-todo/` su Drive).

## Controllo

```sh
hermes-ghl-agent doctor
```

Una riga per controllo: `ok`, `WARN` (resta un passo manuale) o `FAIL` (l'agente non può
girare), con la correzione. Esce 0 se nulla fallisce. Non stampa mai i valori dei segreti.

## Immagine di test

```sh
docker build -t hermes-ghl-agent .
docker run --rm --network none hermes-ghl-agent        # npm test: engine, agent, skills, install
```

`install/tests/docker-ubuntu.sh` esegue `init --non-interactive` in un container
`ubuntu:24.04`, poi `doctor`, il test end-to-end offline e la suite completa a rete staccata.
