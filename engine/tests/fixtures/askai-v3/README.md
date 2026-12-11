# Prove Ask AI v3

Le fixture `inspect`, `simple-empty`, `edit`, `question` , `legacy-build`, `chat`, `point-edit`, `text-question`, `invalid` e `skip-partial` sono catture live del 14/10/2026 su test-location. I loro `source` puntano alla cattura integrale nel worktree. `exchange` conserva richiesta e risposta complete, oscurate senza troncamento. `readback`, quando presente, contiene il documento osservato sul server e lo stato dalla lista.

`simple-empty` ha un candidato completo ma nessun passo persistito. `edit` ha due note persistite e conformi. `question` arriva dopo edit; il server conserva gli stessi due passi. `legacy-build` prova che il vecchio path v3 esiste ancora e genera lo stream aggiornato, ma la chiamata HTTP diretta non applica il risultato alla UI.

`bundle-evidence.json` conserva estratti del JS pubblico con URL, hash SHA-256 e offset in caratteri. I bundle interi restano negli artifact. Non contiene traffico cliente di produzione.

I test nominati "sintetici" e "derivati" costruiscono errori, rifiuti, finalizzazioni parziali e candidate persistiti a partire dalle forme del bundle e dalle catture. Verificano il classificatore. Non dimostrano che il server abbia restituito quei casi.

Per rigenerare l'indice delle prove, usa `node scripts/askai-v3-evidence.mjs --capture <cartella-cattura>`. Le sessioni sono pseudonimizzate, i token e le email sono oscurati. Non aggiungere fixture da una cattura con `complete:false` come se fosse uno stream concluso.

`chat` prova chatOnly true senza modifiche. `point-edit` prova selezione per ID e persistenza della modifica. `text-question` è testo libero senza clarification strutturato. `invalid` è HTTP 400 reale. `skip-partial` conclude con partially_applied e setup_required dopo lo Skip di una card.

`manual-chain`, `manual-wait-first` e `manual-branch-advanced` sono prove live su test-location del 14/10/2026. Conservano la risposta SSE generativa completa e la rilettura server, senza la richiesta/catalogo. `evidence` punta al referto con creazione e cancellazione. Le prime due provano Save Action della nota o wait iniziale su una catena nota/wait/SMS senza trigger. La terza prova una nota iniziale seguita da un if/else con note nei due rami, con Advanced scelto prima della generazione. Non prova rami annidati o il passaggio da Standard ad Advanced dopo il candidato.

Le fixture del dialogo vengono dalle due run del probe `--scenario dialogo` del 19/10/2026 su test-location (stesso workflow), estratte con `node scripts/askai-fixture.mjs`. `question-multi` e' la card con due domande `single_select` e i loro `optionMappings`. `question-multi-answered` e' la risposta della UI a quella card: un solo POST `answer` con entrambe le scelte, che chiude `partially_applied` con requisiti `setup_required`. `truncated-written` e' uno stream completo per il browser ma senza `finish` ne' `[DONE]`, con il server che ha gia' scritto trigger e passi (rilettura versione 3). `inspect-executing` e' l'inspect alla riapertura dello stesso workflow: run `executing` con `runId`. `resume` e' il click su Continue (`mode: resume`), che risponde con una nuova card. `partial-unsupported-only` chiude `partially_applied` con un solo requisito `unsupported`, rilettura versione 4 con un trigger e 8 azioni.

`inspect-card-in-attesa` e' l'inspect live della ripresa DLGL1019B del 19/10/2026: la card di `card-dopo-errore-strumento` e' ancora aperta, ma la risposta porta solo `authoring-control` con `waiting_for_clarification` e il `runId` della card, senza le domande.

Le fixture `antica-*` e `bakery-*` vengono dalle lane di produzione del 28/10/2026 (harbor-bistro AI1R, oak-street-bakery AI-bisR), estratte con `node scripts/askai-fixture.mjs` dalla cattura del tentativo, con la rilettura salvata dalla lane. `antica-facebook-select` (01.2) e `bakery-form-select` (10) hanno un trigger con la pagina o il form non scelti: il candidato scrive `null` o `[]`, il server rilegge `""` e `["select"]`. `antica-wait-loop` (04.2) e `bakery-wait-loop` (15) hanno un wait con `loopIdentified: true` nel candidato, che il server rilegge `false`. `antica-salvato-vuoto` (05.1) ha un candidato di 6 azioni e una rilettura con 0 template.

`antica-done-senza-finish-350` (harbor-bistro AI1R 04.1, 28/10/2026) e' la risposta alla card che chiude con `finalizeWorkflow` v2 e `[DONE]`, senza il frame `finish`; la rilettura e' quella salvata dalla lane (versione 3). `-275` (inspect) e `-361` (acknowledge) sono exchange di controllo della stessa voce, con `[DONE]` e senza finalizzazione.

`antica-anniversario-dialogo` e' il giornale del dialogo di harbor-bistro AI1R 07.4 del 28/10/2026, copiato senza modifiche. Il giro 2 chiude `partially_applied` con due `setup_required` e rilettura conforme (impronta `96859dca`); il giro 3 propone un nome di trigger e un titolo di condizione che il server non applica, quindi e' difforme con la stessa impronta. Il rispondente chiude.
