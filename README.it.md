<p align="center">
  <img src="assets/hero.svg" alt="Hermes GHL Agent: una riunione dei requisiti diventa un brief, il brief uno spec compilato, lo spec un CRM GoHighLevel scritto in bozza e riletto dal server." width="100%">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>Italiano</b> ·
  <a href="docs/it/README.md">Documentazione</a> ·
  <a href="docs/install.md">Installazione</a> ·
  <a href="site/index.html">Landing page</a>
</p>

# Hermes GHL Agent

Hermes GHL Agent prende la riunione dei requisiti di un cliente, o il suo documento, e ne
configura il CRM GoHighLevel: pipeline, tag, campi custom, calendari, form e workflow.
Scrive tutto in **bozza** (draft). Rilegge ogni oggetto dal server e lo confronta con il
piano, tipo per tipo e campo per campo. Una persona legge il documento di consegna e poi
pubblica. Fra il modello e il CRM c'è un compilatore deterministico: il modello scrive uno
spec, il compilatore rifiuta ogni passo che non sa provare.

Per le agenzie partner di GoHighLevel. Il codice è pubblico e si può leggere. L'uso è riservato ai partner, con un accordo scritto ([LICENSE](LICENSE)).

## Come funziona

<p align="center"><img src="assets/pipeline.svg" alt="Le sette fasi del motore: discover, author, setup, plan, apply con il giro PUT, auto-save, commit e rilettura, review, deliver; poi il controllo post-consegna." width="100%"></p>

1. **Dalla riunione al brief.** La skill [`meeting-to-brief`](skills/meeting-to-brief/SKILL.md)
   trasforma una trascrizione o degli appunti in un brief strategico. Ogni azione porta il
   minuto in cui il cliente l'ha detta (`[@12:40]`). Ogni fatto che la riunione non ha dato
   diventa una domanda in **Da confermare**. Un controllo (`check-brief.mjs`) rifiuta un brief
   con un'azione senza riferimento alla fonte.
2. **Dal brief allo spec.** Un modello scrive lo spec JSON dal brief, con il pacchetto che il
   motore prepara (`ghl author-packet`). `ghl author-check` lo valida offline contro
   l'inventario della location.
3. **Dallo spec al CRM.** Il motore esegue setup, plan, apply, review e deliver
   (`ghl implement`). Apply salva ogni workflow con `PUT` → `auto-save` →
   `commit-auto-save` e poi lo rilegge. Una risposta `200` non è una prova.
4. **Consegna.** Il documento elenca cosa è stato scritto, cosa è stato verificato, cosa
   resta a una persona (la checklist manuale) e cosa la run non ha potuto verificare.
5. **Dopo la consegna.** `ghl controlla-consegna` confronta la ricevuta della consegna con il
   CRM di adesso: workflow modificati o cancellati, campi cambiati, condizioni che non
   tornano più. Legge e basta.

## Cosa lo distingue

Molti repository di automazione per GoHighLevel offrono snapshot e template, o codice che
invia type string indovinate dal browser. Questo compila uno spec, lo controlla e prova il
risultato.

| | |
|---|---|
| **Un compilatore con cancelli** | Ogni fase è un cancello. Se non passa, la catena si ferma e dice cosa fare (`engine/src/run/implement.mjs`). |
| **Campi obbligatori** | Ogni azione e ogni trigger dichiarano il minimo che serve. Un passo senza non compila, e nessun mittente o destinatario viene inventato. |
| **Nessuna type string indovinata** | Il registro conosce 73 tipi di azione e 23 di trigger. Un tipo sconosciuto ferma la compilazione. 72 azioni su 73 e 22 trigger su 23 hanno nostre ricevute di scrittura in `engine/knowledge/` ([build log 01](docs/build-log/01-engine.md)). |
| **Prova per rilettura** | Ogni workflow e ogni trigger vengono riletti dal server e confrontati col piano, campo per campo. |
| **Cancello sulla ri-run** | Una seconda run non riscrive mai un workflow pubblicato, o uno che questa pipeline non ha scritto, senza un flag esplicito di una persona (`decidiRiscrittura` in `engine/src/run/rirun.mjs`). |
| **Allowlist per location** | Nessuna scrittura parte se la location non è ratificata a mano in `locations.allow.json`. |
| **Controllo post-consegna** | Dopo la consegna, un controllo in sola lettura riporta cosa è cambiato nel CRM. |
| **Test offline** | La prima build contava La prima build contava 3.144 test offline: 2.031 del motore, 1.097 dell'agente, 16 di meeting-to-brief ([build log 03](docs/build-log/03-agent.md), [02](docs/build-log/02-meeting-to-brief.md)). |
| **Un agente autonomo** | Un worker su [Hermes Agent](https://github.com/NousResearch/hermes-agent) prende i brief da una coda, esegue il motore e manda il messaggio di revisione. |

## Garanzie di sicurezza

<p align="center"><img src="assets/safety.svg" alt="Otto cancelli in ordine: campi obbligatori, nessuna type string indovinata, spec legato alla location, allowlist, un solo scrittore per cliente, cancello sulla ri-run, solo bozze, prova per rilettura." width="100%"></p>

Ogni garanzia è codice, e ognuna ha un test che fallisce se si rompe. La tabella completa,
con file e test, è in [engine/README.md](engine/README.md#safety-guarantees).

- **Solo bozze.** `--publish` viene rifiutato. Per pubblicare servono `allowWrite` e
  `allowPublish` ratificati da una persona nell'allowlist; il percorso automatico non li
  imposta mai.
- **Allowlist.** Ogni scrittura controlla metodo, URL, location e company. Senza il file di
  allowlist ogni scrittura è bloccata.
- **Spec legato alla location.** Lo spec di un cliente non si applica a un'altra location.
- **Prova per rilettura, per tipo.** Dopo il salvataggio il motore rilegge ogni oggetto e
  lo confronta col piano.
- **Un solo scrittore per cliente.** Apply prende il lock del cliente e si ferma se la
  manutenzione tiene la barriera.
- **Cancello sulla ri-run.** Workflow pubblicati, di altri o ricreati fermano la run.

## Tre modi di usarlo

<p align="center"><img src="assets/architecture.svg" alt="Architettura: Hermes pianifica l'agente; l'agente prende i brief da Drive o da una cartella locale, esegue il motore e avvisa su Slack, webhook o stdout; il motore scrive bozze in GoHighLevel e le rilegge." width="100%"></p>

**1. CLI.** Ogni fase a mano, leggendo ogni artifact.

```sh
ghl discover      --client acme-dental
ghl author-packet --client acme-dental   # una persona o un modello scrive lo spec
ghl author-check  --client acme-dental
ghl implement     --client acme-dental --spec specs/acme-dental.run-A.json           # solo piano
ghl implement     --client acme-dental --spec specs/acme-dental.run-A.json --apply   # bozze + rilettura
```

**2. Libreria Node.** Il compilatore dentro i tuoi strumenti.

```js
import { preflightSpec, compile } from '@hermes-ghl-agent/engine/compile';

const problems = preflightSpec(spec);              // string[], offline
const { plan, errors, manual, unverified } = compile(spec, inventory);
```

**3. Agente autonomo.** Metti un brief in una cartella Google Drive o in `inbox/`. Il worker,
lanciato da Hermes ogni cinque minuti, scrive lo spec, lo fa revisionare, esegue il motore
in bozza, mette il documento di consegna accanto al brief e manda il messaggio di revisione
su Slack, webhook o stdout. Vedi [docs/it/agent.md](docs/it/agent.md).

## Avvio rapido

Su Ubuntu 24.04, con l'utente che farà girare l'agente:

```sh
git clone https://github.com/uppifyagency/hermes-ghl-agent.git ~/hermes-ghl-agent
~/hermes-ghl-agent/install/hermes-ghl-agent init     # lanci successivi: hermes-ghl-agent init
~/.local/bin/hermes-ghl-agent doctor
```

Requisiti, passi manuali dopo `init` e `doctor`: **[docs/it/install.md](docs/it/install.md)**.

## Limiti

Da leggere prima di comprare, installare o promettere qualcosa a un cliente.

- **API interna, non quella pubblica.** Il motore usa l'API interna della web app di
  GoHighLevel con la sessione admin di un utente di servizio (catturata da `ghl session` con
  un login nel browser). Non usa l'API pubblica OAuth. Un cambio nella web app di GoHighLevel
  può rompere una fase finché il motore non viene aggiornato.
- **Scritture solo su Linux.** Il lock del cliente usa `flock(1)` e `/proc`. Su macOS
  girano `plan`, `author-check` e i test offline, non `apply`.
- **Non pubblica mai.** Il risultato sono bozze e un documento. Pubblica una persona.
- **Lane Ask AI non inclusa.** La lane UI di Ask AI è rimasta fuori dal motore. Un piano di
  recovery che sceglie `resume_askai` fallisce con "unknown command"
  ([build log 03](docs/build-log/03-agent.md)).
- **meeting-to-brief non è misurata su riunioni vere.** Le fixture provano formato e
  controllo, non la qualità del brief. Il confronto con i documenti scritti dai consulenti
  per clienti veri non è ancora fatto ([build log 02](docs/build-log/02-meeting-to-brief.md)).
- **Due tipi senza un nostro probe di scrittura.** `workflow_ai_generate_image` e
  `reputation_review_received` si basano su una rilettura Ask AI e sul catalogo del server.
- **WhatsApp si prepara come nodo SMS.** I nodi messaggio di GoHighLevel portano solo testo:
  niente bottoni, niente risposte rapide.
- **Dentro è italiano.** Identificatori, commenti e gran parte di `engine/knowledge/` sono in
  italiano. Help della CLI, errori principali e questa documentazione sono in inglese.
- **Hermes fermo alla v0.23.6.** Le versioni successive, v1.0.0 compresa, non sono ancora
  provate.

## Documentazione

Indice in [docs/it/README.md](docs/it/README.md): [concetti](docs/it/concepts.md),
[agente](docs/it/agent.md), [meeting-to-brief](docs/it/meeting-to-brief.md),
[FAQ](docs/it/faq.md). Il riferimento dello spec è in inglese:
[docs/spec-reference.md](docs/spec-reference.md).

## Licenza

Proprietaria. Titolare del copyright e condizioni in [LICENSE](LICENSE). L'accesso è concesso solo alle agenzie
partner con un accordo scritto separato.

## Riconoscimenti

- [Hermes Agent](https://github.com/NousResearch/hermes-agent) di Nous Research, licenza
  MIT. Installato da upstream a una versione fissata, mai incluso nel repository. Licenza e
  versione in [agent/hermes/UPSTREAM.md](agent/hermes/UPSTREAM.md). Nous Research non
  sostiene questo progetto e non vi è affiliata.
- GoHighLevel e HighLevel sono marchi dei rispettivi titolari. Questo progetto non è
  affiliato né sostenuto da HighLevel.
