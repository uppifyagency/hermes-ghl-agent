# Protocollo Ask AI v3 del 14 ottobre 2026

La UI corrente usa `POST /workflow/{locationId}/v3/ai/message`. Il corpo e lo stream sono diversi dal protocollo letto dalla lane `askai-run.mjs`. La lane usa ora questo protocollo, con cattura completa e confronto del candidato con la rilettura server. Gli stream storici restano leggibili.

Le prove riproducibili stanno in `tests/fixtures/askai-v3/`. Le catture complete della sessione stanno in `artifacts/test-location/askai-v3/`. Ogni exchange contiene richiesta, risposta, status, header di protocollo, timestamp e flag `complete`. I bundle pubblici sono conservati accanto al traffico. `bundle-evidence.json` conserva URL, SHA-256, offset in caratteri ed estratti dei bundle, anche quando il deploy successivo cambia i nomi dei chunk.

Livelli di prova usati qui:

- **Live** indica una richiesta e una risposta catturate, con rilettura del workflow quando pertinente.
- **Bundle** indica un comportamento del client letto nel JavaScript, senza prova del relativo comportamento server.
- **Non provato** indica un caso che le prove non coprono. Le fixture sintetiche verificano il classificatore, non GHL.

## Endpoint e autenticazione

Il `baseURL` del client è `https://backend.leadconnectorhq.com/workflow`. La UI v3 usa `Authorization: Bearer`, `channel: APP` e `x-workflow-id`. Questa autenticazione UI è distinta dal client interno del repo, che usa `token-id`. Le credenziali non sono conservate nelle fixture.

| Metodo e path relativo a `/workflow/{locationId}` | Corpo o query | Risposta e prova |
|---|---|---|
| `POST /v3/ai/message` | `{id,messages,trigger,messageId?,sessionId,state}`. Messaggi `{id,role,parts}`; parti testuali `{type:"text",text}` | SSE AI SDK UI message, header `x-vercel-ai-ui-message-stream: v1`. Live, `edit.json` e `question.json` |
| `POST /v3/ai/message`, controllo | `{sessionId,messages:[{id:"authoring-control-...",role:"user",parts:[{type:"text",text:"Continue workflow authoring"}]}],state}` | Inspect restituisce `data-workflow-event` con `workflow:authoring-control`, `status:"none"`, poi `[DONE]`. Acknowledge può restituire solo `[DONE]`. Live, `inspect.json` e cattura `suite-1791998584420`, exchange 483 e 524 |
| `POST /v3/ai/build-workflow` | `{userRequest,state,sessionId}` e query `locationId,workflowId`, header `x-workflow-id` | Esiste ancora. Live `legacy-1791998938367`, exchange 510, HTTP 200 e SSE completo. Usa ora envelope `data-workflow-event`; `workflow:complete` e `[DONE]`, senza frame SDK `finish` |
| `POST /v3/ai/learn-ai` | Query `locationId,workflowId`; `{node_name,type,messages:[{role,content}],sessionId,state:{userContext}}` | Delta di testo, trace, errore. Bundle `TestWorkflowExitButton-bm_m0YBs.js`, offset 101849 |
| `POST /v3/ai/error-help` | Query `locationId`; `{sessionId,errorDetails,stepConfig,state:{userContext}}` | Eventi `error-help:delta`, `error-help:trace`, `error-help:error`. Bundle, offset 103886 |
| `POST /v3/ai/wait` | Query `locationId,workflowId`; `{sessionId,prompt,history,mode,existingWaitAttributes?,activeActionTypes,workflowSteps}` | JSON `status:"proceed"`, `waitAttributes`, `mode`; rifiuti `reason:"exit"` o `"invalid_input"`; gestione HTTP 429. Bundle `WorkflowNew-BV5mtohY.js`, offset 221205 |
| `GET /v3/ai/reports/{workflowId}/{reportId}` | ID validati, filename PDF | PDF; autenticazione fetch. Bundle `TestWorkflowExitButton-bm_m0YBs.js`, offset 75735 |
| `POST /v2/ai/build-workflow` | Prompt, catalogo, sessione, eventuale clarification | JSON `awaiting_clarification`, `docId`, error o risultato. Bundle, offset 4673 |
| `POST /v2/ai/assistant` | Messaggi, workflow, customValues, actionConfigs, sessionId, chatOnly, selezione e chiarimenti | Intent build con `docId`, error o risposta. Bundle `state-CfLqtvEe.js`, servizio legacy |
| `POST /v2/ai/transcribe` | Multipart `file=recording.webm`, `sessionId`; query location/workflow | Trascrizione. Bundle `state-CfLqtvEe.js` |

I tool `author-workflow`, `searchStepCatalog`, `getStepDefinitions`, `planRequirements`, `resolveAssets`, `prepareStepConfiguration`, `applyOperations`, `validateWorkflow`, `requestClarification` e `finalizeWorkflow` sono nomi nel protocollo. Non sono prove di ulteriori route HTTP pubbliche.

Il pannello legge anche workflow, trigger, settings AI, feature flag, asset e impostazioni di autosave. Usa `validate-assets`, `validate-workflows`, `auto-save` e `commit-auto-save`. L'indice esaustivo delle chiamate realmente catturate, comprese quelle non AI, viene generato con:

```bash
node scripts/askai-v3-evidence.mjs --capture artifacts/test-location/askai-v3/suite-1791998584420
```

`evidence.json` elenca ciascun metodo e URL con gli exchange che ne contengono corpo completo e risposta. Questa prova contiene 49 coppie metodo/URL. Le query delle prime catture erano interamente oscurate; la versione finale conserva i parametri non segreti. Non chiamare “provate” le route viste solo nel bundle.

## Sessione, state e ciclo di generazione

La sessione è deterministica, `v3-${workflowId}-${locationId}`. Il client ne tiene al massimo due in cache. L'eviction interrompe lo stream e lo scope Vue. Prova bundle `use-ai-session-B0J_XCHw.js`, offset 2450 e 3020. Nelle catture gli ID di sessione diventano pseudonimi deterministici, quindi si può confrontare la continuità senza conservarli in chiaro.

`state` contiene il workflow corrente con `actions` e `triggers`, nome, settings, tipo, custom object, data di creazione, stato draft, creationSource, enablement AI, catalogo `actionConfigs`, todo list e contesto utente. Contiene inoltre `editorType:"standard"|"advanced"`, `saveMode:"autosave"|"manual"`, `chatOnly`, eventuali `pointAndEdit`, `requestedIntent`, `messageSource`, `assistantSurface` e controllo authoring. Prove `edit.json` e bundle `use-ai-session`, funzione `syncTransportState`.

Il ciclo osservato e il suo proprietario sono:

1. Un workflow esiste prima della richiesta generativa. La UI ha un percorso di creazione del guscio; nel probe il guscio viene creato dagli helper del repo e nominato subito `[SCARTO] askai-v3 ...`. Le catture storiche NFB mostrano la creazione UI via `POST /workflow/{locationId}`. Non attribuire quella creazione al modello.
2. All'apertura della sessione la UI invia `authoringControl:{mode:"inspect"}`.
3. Un invio normale usa `trigger:"submit-message"`, storia `messages[].parts` e stato corrente.
4. Lo stream invia progressi, tool, testo e dati. In queste generazioni nuove **non arriva `workflow:complete`**. Arriva un output `finalizeWorkflow` con `contractVersion:"workflow-authoring-result-v2"`, `candidate`, `target`, `outcome`, `totals` e `requirements`. Il wrapper `author-workflow` fornisce `data.status`, `runId`, counts e presentation.
5. Il client aspetta che la chat sia `ready` o `error`, estrae il candidato nell'`onFinish` SDK e controlla target location/workflow. La funzione `Fa()` sta in `TestWorkflowExitButton`, offset 83938; `Va()` e l'applicazione differita stanno agli offset 87589 e 92800.
6. `generation-listener-Bqpiduti.js`, funzione `j()`, applica azioni e trigger al canvas e **programma** il salvataggio ordinario. Non aspetta che quel salvataggio abbia persistito il workflow.
7. La UI valida, salva e committa attraverso gli endpoint ordinari. Il commit porta `{userId,workflowId,locationId,version,autoSaveSessionId}`. Può inviare `authoringControl:{mode:"acknowledge",runId,traceContext}` dopo applicazione al canvas. L'acknowledge non certifica la persistenza.
8. La prova finale è la rilettura del documento, dei trigger e dello stato nella lista. Il probe confronta azioni, catena, attributi, trigger, schedule, nome e settings con il candidato.

Le generazioni complete `message` osservate chiudono con `finish` e `[DONE]` su una risposta completa. La continuazione Skip di `skip-partial.json` ha invece `[DONE]` senza `finish`; il suo risultato esplicito partially_applied resta parziale e il classificatore conserva quel motivo. I controlli possono non avere `finish`. Il vecchio endpoint build ha `workflow:complete` e `[DONE]`. Nessuna di queste combinazioni, da sola, prova il salvataggio.

### La discordanza canvas/server è provata

`simple-empty.json` contiene una generazione nuova conclusa con candidato di una nota, `finishReason:"stop"` e `[DONE]`. La rilettura resta a zero passi e zero trigger. La UI invia `validate-workflows` con la nota ma non una scrittura successiva che la persista. La prima cattura storica NFB aveva già la stessa discordanza.

`edit.json` usa invece un workflow con una nota di baseline già salvata dal repo. La UI aggiunge la seconda nota; il server restituisce entrambe e il confronto completo passa. Questa differenza è osservata. La migrazione della lane ha isolato la causa nel bundle `generation-listener-Bqpiduti.js`. Per una costruzione nuova, il client programma il salvataggio solo quando sono presenti sia azioni sia trigger, oppure solo trigger su una baseline vuota. Il percorso edit ammette anche sole azioni. Questa condizione precede la scelta standard/advanced. Il bundle catturato nella nuova prova ha lo stesso SHA-256 del bundle della mappa, `32708059773f6a87a9735f71486db4193ce90f54ef6846571fcdd436be5e4c8c`.

Tre generazioni dedicate su test-location hanno confermato il caso vuoto, il controllo nota più Contact Created e il recupero UI della sola nota. Riaprire la nota generata e premere **Save Action**, senza modificare i campi, ha persistito il candidato conforme. La lane usa questa via soltanto per il caso provato di una singola `add_notes` senza trigger, oppure il pulsante Save ordinario quando disponibile. Un risultato ancora vuoto o difforme non diventa ok. Il canvas advanced è stato letto nel bundle, senza nuova prova live della lane advanced.

## Casi e classificazione

| Caso | Evidenza necessaria | Prova disponibile |
|---|---|---|
| `finito` | Terminale positivo, outcome completo, target esatto, draft e rilettura conforme | Live `edit.json` |
| `domanda` | `workflow:clarification`, con oggetto clarification | Live `question.json`, una domanda sul testo della nota |
| `vuoto` | Risultato generato ma zero azioni e trigger persistiti | Live `simple-empty.json` |
| `parziale` | Outcome non completo, `finishReason:"length"`, mancanza del terminale dopo risultato, oppure rilettura difforme | Live `skip-partial.json`, outcome `partially_applied`, setupRequired 1; casi derivati per length e drift |
| `errore` | HTTP non 2xx, frame `error`, `tool-output-error` o `workflow:error` | Live `invalid.json`, HTTP 400 `Invalid request`, details con `Expected array, received string` su messages; schema del bundle per errori stream |
| `rifiuto` | `finishReason:"content-filter"`, `tool-output-denied` o errore esplicitamente di rifiuto | Schema del bundle e test sintetici. Nessun rifiuto live nuovo provocato |
| `rate-limit` | HTTP 429 su AI o messaggio di errore `Rate limit reached` | Vecchia prova storica; test sintetici nuovi. Non è stata esaurita apposta la quota |
| `risposta` | `finish` e `[DONE]`, senza risultato workflow né chiarimento | Risposta informativa catturata nella prova legacy/Chat; non chiamarla generazione completata |
| `incerto` | Cattura incompleta o malformata, senza errore esplicito | Catture incomplete iniziali, senza retry automatico |

Il testo storico esatto era `Rate limit reached for build-workflow (50/day). Resets in 24 hours.`. **Su `message` il limite è provato il 27/10/2026** (`node bin/ghl.mjs prova-quota-askai --client test-location`, fixture `tests/fixtures/askai-stream/rate-limited-author-workflow.v3.sse.txt`): stream 200, uscita dello strumento `author-workflow` `{"success":false,"message":"Rate limit reached for author-workflow (50/day). Resets in 24 hours.","error":"RATE_LIMITED"}`, poi istruzioni manuali in testo. Nessun 429. **Il limite è per location**: con test-location ancora rifiutato alle 19:18, harbor-sofas ha generato quattro volte fra le 19:10 e le 19:17, stesso utente e stessa company. Il registro (`registroLane` in `src/askai/budget.mjs`) è uno per location. Un HTTP 429 di Firebase durante rinnovo credenziali è una quota diversa e non ferma Ask AI come se fosse la quota giornaliera.

La domanda live ha `source:"assistant"`, `adapter:"edit"`, `clarificationId`, `intent`, `canonicalRequest`, dimensions e `questions`. Ogni domanda ha `id`, `question`, `type`, options, optionMappings, gapDimension e `defaultIfSkipped`. Nella prova il default è una stringa vuota. La fixture `text-question.json` mostra inoltre una domanda nel solo testo dell'assistente, senza workflow:clarification; il classificatore la distingue come risposta testuale, senza pretendere una card che il server non ha inviato. “Skip” non equivale dunque a una scelta utile.

Il bundle invia la risposta attraverso lo stesso `/message`. Mette `clarificationResponse` e `pendingClarification` nello state. Per `source:"assistant"` aggiunge `authoringControl:{mode:"answer",runId:clarificationId,answers}`. Skip usa risposte `selectedOption:"__skipped__"` e `freeText` solo quando è disponibile un default. La fixture live `skip-partial.json` ha selectedOption e nessun freeText, più authoringControl answer. Il server conclude `partially_applied`, con requisito `setup_required` perché manca attributes.html; il workflow resta senza passi. Resume usa mode `resume`, discard usa `discard`; stop usa `discard_active`. I modi sono letti nel bundle; lo stato server enumerato per intero non è esposto dal client.

## Build, Chat, Make changes, Point & Edit e Clear chat

Build e Chat condividono endpoint, sessione e trasporto. Il client imposta `chatMode`, che diventa `state.chatOnly`. Il placeholder Build è `Make changes to your workflow...`; quello Chat è `Ask Workflow AI...`. Un cambio di scheda non genera una route distinta. La fixture live `chat.json` porta `chatOnly:true`, chiude senza risultato workflow e mantiene la baseline di una nota. Prova bundle `WorkflowNew`, offset 300450 e 274961.

Make changes invia un normale messaggio con il workflow esistente nello state. La prova modifica ha rispettato entrambe le note sul server. È utile alla pipeline per riparazioni esplicite, purché ownership, drift e draft restino verificati.

La fixture live `point-edit.json` prova selezione di una nota, modifica del suo testo e conservazione della seconda nota sul server. Point & Edit in Build e Point & Ask in Chat trasmettono `state.pointAndEdit:{triggerIds,actionIds}`. La selezione è un dato di contesto del messaggio, non una chiamata per nodo. Prova bundle `WorkflowNew`, offset 189354 e `syncTransportState` di `use-ai-session`. Per una riparazione circoscritta può essere utile; non assumere che il modello conservi gli altri nodi senza confronto server.

Clear chat azzera messaggi, chiarimenti, controlli pendenti, trace e artifact map. Mantiene il session ID deterministico. Se c'è un run pendente può inviare `discard`, altrimenti non ha una route dedicata. La prova live `legacy-1791998938367/clear-chat.json` conferma workflow invariato. Prova bundle `TestWorkflowExitButton`, offset 107000.

Il footer della chat usa **`#v3-chat-input`**, ma la vista iniziale usa `.zs-input-textarea`. Il probe sceglie la textarea visibile dentro **`.sidebar-container`**, che copre entrambe le viste. Nel workflow vuoto c'è anche una textarea del canvas. `textarea:visible.last()` può selezionare quella del canvas, riportando l'invio in Build anche dopo un click su Chat. La prima prova informativa aveva `state.chatOnly:false` e `requestedIntent:"authoring-build"`; non è una prova di Chat puro.

## Vecchio e nuovo

| Aspetto | Lane storica build-workflow | Message corrente |
|---|---|---|
| Endpoint principale UI | `/v3/ai/build-workflow` | `/v3/ai/message` |
| Prompt | `userRequest` | `messages[].parts[].text`, `trigger:"submit-message"` |
| Envelope custom | `type:"data"` e JSON annidato nella cattura storica | `type:"data-workflow-event"`, data JSON stringa oppure oggetto |
| Fine generazione | `workflow:complete` | Tool `finalizeWorkflow` con candidato canonico e wrapper `author-workflow`; SDK `finish` e `[DONE]` |
| Catalogo | `state.actionConfigs` | Ancora `state.actionConfigs`; ricerca e definizione tramite tool server |
| Contesto | Workflow e catalogo | Workflow, catalogo, editor/save mode, intent, surface, selezione, controlli |
| Chiarimenti | `clarificationResponse` e Skip | State di clarification più authoringControl answer per source assistant |
| Salvataggio | UI applica e salva | UI applica differito, programma salvataggio, gestisce versione artifact e ack |
| Conclusione della lane | Stabilità di conteggio per due giri | Da migrare a terminale protocollo più rilettura conforme |
| Coesistenza | Protocollo storico | Vecchio path v3 ancora 200, ma envelope aggiornato; path v2 presenti nel bundle |

## Catalogo

Il nuovo protocollo manda ancora `actionConfigs`, con `{name,description,category,type,attributes}` per type. `availableActions` e `availableTriggers` sono array vuoti nelle catture di questa location. Il catalogo viene costruito da `state-CfLqtvEe.js`, funzione `Yt()`, offset 26563, e inserito nel transport state da `use-ai-session`, offset 3500.

`knowledge/azioni/parita-askai.md` descrive la fonte storica. La fonte nuova da estrarre è `requestBody.state.actionConfigs` di un exchange `/v3/ai/message`, anche inspect. La cattura inspect di questa prova contiene **66 voci** in actionConfigs. Il numero di voci effettivo è riportato da `evidence.json`; non sostituirlo con il numero delle azioni del marketplace. `searchStepCatalog/getStepDefinitions` indicano anche un catalogo server, ma la sua route interna e il suo inventario completo non sono esposti dal bundle.

## Strumenti e limiti

```bash
node bin/ghl.mjs capture-ai-builder --client test-location
node bin/ghl.mjs probe-askai-v3 --client test-location
node bin/ghl.mjs probe-askai-v3 --client test-location --scenario suite
node bin/ghl.mjs probe-askai-v3 --client test-location --scenario legacy
node bin/ghl.mjs probe-askai-v3 --client test-location --scenario interactions
node bin/ghl.mjs probe-askai-v3 --client test-location --scenario domanda --answer skip
```

La cattura read-only apre una pagina CDP, blocca le mutazioni workflow e salva bootstrap e bundle. Il probe riusa lo stesso recorder durante le interazioni. I POST generativi hanno budget persistente massimo 15, riservato prima dell'invio, senza retry. I controlli osservati inspect/acknowledge sono contati separatamente. Un rate limit chiude il budget subito. Tutti gli oggetti sono propri draft, con receipt di creazione, baseline e prefisso. Prima del DELETE si confronta la snapshot fresca; un blocco di guardia lascia un residuo nel risultato.

Il probe esce con 0 per finito, domanda o risposta testuale, 1 per esiti mancanti, vuoti, parziali, rifiuti ed errori, 4 per rate limit. Non equiparare un exit 0 a workflow consegnabile quando il kind è domanda o risposta.

La cattura usa il body integrale Playwright della risposta conclusa. Per una risposta interrotta indica `complete:false` e l'errore di acquisizione; non conserva i chunk parziali che Playwright non restituisce. Non attribuire a quel file una risposta completa. Il test del classificatore sulle interruzioni è offline. I bundle completi sono pubblici e conservati localmente; i corpi di rete sono oscurati senza troncamento, anche per JSON annidato in SSE.

## Lane e prove della migrazione

`scripts/askai-run.mjs` conserva `traffic.json` con exchange completi e `traffico.json` nel formato dei consumer storici. `capture-format.json` dichiara la versione 3. `protocol.json` conserva terminale, candidato, target, outcome, totals e requirements. `readback.json` contiene documento normalizzato e trigger; per un successo viene aggiornato dopo la chiusura del canvas e l'eventuale rinomina.

Un errore di tool precedente alla finalizzazione canonica può essere recuperato dal server. La lane conserva quel diagnostico. Errori di quota, policy e gli errori successivi alla finalizzazione restano terminali negativi. Un messaggio completo privo del terminale richiesto, una cattura interrotta o un target difforme fermano il tentativo come incerto. Nessun secondo invio automatico segue quel tentativo.

Skip viene confermato dalla richiesta UI correlata alla clarification. La lane aspetta la risposta di continuazione. Un requisito `setup_required` resta parziale anche se altri passi sono persistiti. La consegna non lo promuove dal solo conteggio. Un parziale non viene rinominato via API.

Il budget conta prima dell'invio i POST generativi, incluse answer e resume. Inspect e acknowledge restano controlli. La lane usa un ledger per run; `ASKAI_GENERATION_BUDGET_FILE` permette un ledger condiviso fra prove e lane. Per la migrazione il ledger contiene un massimo esplicito di 12 generazioni. La risposta di rate limit ferma gli invii senza cercare di esaurire apposta la quota.

Limite noto: il registro giornaliero (`prenotaGenerazione` in `src/askai/budget.mjs`) conta solo le generazioni della lane `askai-run`. Probe, prove e uso a mano della UI non lo scrivono, quindi il registro puo' stare sotto la quota reale di 50 in 24 ore: la sola misura autorevole resta il rate limit del server.
