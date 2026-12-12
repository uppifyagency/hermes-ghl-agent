# Mappa dell'API GoHighLevel: cosa si crea davvero

Generata il 2026-09-22 da `node bin/ghl.mjs mappa-api --client test-location` sulla
location `TESTLOC0000000000001` (account di test). **Non si corregge a mano: si rigenera.**

Ogni riga qui sotto e' il risultato della stessa procedura di convalida in sei gradini,
eseguita contro il server:

| # | gradino | cosa prova |
|---|---|---|
| 1 | CREA | la richiesta esatta, col payload dichiarato in `src/ghl/api-superficie.mjs` |
| 2 | RILEGGI | che l'oggetto esista dopo la creazione, con retry: molte liste hanno consistenza differita |
| 3 | CONFRONTA | campo per campo: **e' qui che si vede cosa il server scarta in silenzio** |
| 4 | MODIFICA | che un aggiornamento venga applicato, riletto dopo |
| 5 | CANCELLA | il codice del DELETE |
| 6 | ASSENZA | che sia sparito davvero: la rilettura, non il codice del DELETE |

Il grezzo di ogni richiesta e risposta sta in `artifacts/test-location/api/mappa.json`,
e `knowledge/api/mappa.certificato.json` ne porta il digest: e' quello che lega questa
pagina alle prove, e che fa fallire il test se qualcuno la corregge a mano.

## Cosa si puo' fare

| risorsa | canale | verdetto | campi che il server scarta |
|---|---|---|---|
| **Tag della location** (`tag`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Custom field (contact)** (`campo-personalizzato`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Custom value** (`valore-personalizzato`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Lost reason** (`motivo-perdita`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Contatto** (`contatto`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Pipeline con fasi** (`pipeline`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Opportunita' in pipeline** (`opportunita`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Prodotto** (`prodotto`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Prezzo di un prodotto** (`prezzo`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Fattura in bozza** (`fattura`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Tag applicato a un contatto** (`tag-su-contatto`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Nota su un contatto** (`nota`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Task su un contatto** (`task`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Calendario round robin** (`calendario`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Appuntamento sul calendario** (`appuntamento`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Trigger link** (`trigger-link`) | interno (sessione admin, fallback di pit()) | crea, rilegge, modifica, cancella | — |
| **Template email** (`template-email`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Form** (`form`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Sito / funnel (API interna)** (`sito`) | interno (sessione admin) | crea, rilegge, cancella | — |
| **Pagina di un sito (API interna)** (`pagina`) | interno (sessione admin) | crea, rilegge, NON cancella | — |
| **Schema oggetto custom** (`oggetto-custom`) | interno (sessione admin, fallback di pit()) | crea, rilegge, cancella | — |
| **Blog (API interna)** (`blog`) | interno (sessione admin) | crea, rilegge, cancella | — |
| **Workflow (API interna)** (`workflow`) | interno (sessione admin) | crea, rilegge, cancella | — |
| **Trigger di un workflow (API interna)** (`trigger`) | interno (sessione admin) | crea, rilegge, cancella | — |
| **Payment link (API interna)** (`payment-link`) | interno (sessione admin) | crea, rilegge, NON cancella | — |

## Il dettaglio, risorsa per risorsa

### Tag della location

> Il repo non ha mai cancellato un tag: qui si scopre se si puo'. I nomi dei tag tornano sempre in minuscolo.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /locations/TESTLOC0000000000001/tags` | **201** |
| 2. rilegge | `GET /locations/TESTLOC0000000000001/tags` | trovato al tentativo 2 |
| 3. confronta | 1 campi | ✓ name="_probe tag 2026-09-22t15:00:09" |
| 4. modifica | `PUT /locations/TESTLOC0000000000001/tags/9CZm5i6m9ncD0Q9zq3mR` | **200**, ✓ name |
| 5. cancella | `DELETE /locations/TESTLOC0000000000001/tags/9CZm5i6m9ncD0Q9zq3mR` | **200** |
| 6. assenza | `GET /locations/TESTLOC0000000000001/tags` | confermata |

### Custom field (contact)


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /locations/TESTLOC0000000000001/customFields` | **201** |
| 2. rilegge | `GET /locations/TESTLOC0000000000001/customFields?model=all` | trovato al tentativo 2 |
| 3. confronta | 2 campi | ✓ name="_probe campo-personalizzato 2026-09-22T15:00:09"; ✓ dataType="TEXT" |
| 4. modifica | `PUT /locations/TESTLOC0000000000001/customFields/qdbWzZ2USCOKl9YBnuyN` | **200**, ✓ name |
| 5. cancella | `DELETE /locations/TESTLOC0000000000001/customFields/qdbWzZ2USCOKl9YBnuyN` | **200** |
| 6. assenza | `GET /locations/TESTLOC0000000000001/customFields?model=all` | confermata |

### Custom value


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /locations/TESTLOC0000000000001/customValues` | **201** |
| 2. rilegge | `GET /locations/TESTLOC0000000000001/customValues` | trovato al tentativo 3 |
| 3. confronta | 2 campi | ✓ name="_probe valore-personalizzato 2026-09-22T15:00:09"; ✓ value="probe" |
| 4. modifica | `PUT /locations/TESTLOC0000000000001/customValues/lOBwfvtoiBp8hDd7GMGN` | **200**, ✓ value |
| 5. cancella | `DELETE /locations/TESTLOC0000000000001/customValues/lOBwfvtoiBp8hDd7GMGN` | **200** |
| 6. assenza | `GET /locations/TESTLOC0000000000001/customValues` | confermata |

### Lost reason

> CRUD gia' provato l'08/09 con probe-council; qui rientra per confronto.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /opportunities/lost-reason` | **201** |
| 2. rilegge | `GET /opportunities/lost-reason?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ name="_probe motivo-perdita 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /opportunities/lost-reason/6ab29815f68e8e4c506b6757?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /opportunities/lost-reason?locationId=TESTLOC0000000000001` | confermata |

### Contatto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /contacts/upsert` | **201** |
| 2. rilegge | `GET /contacts/pLUYMZWm4U1MQeHPdN1c` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ firstName="_probe" |
| 4. modifica | `PUT /contacts/pLUYMZWm4U1MQeHPdN1c?locationId=TESTLOC0000000000001` | **200**, ✓ firstName |
| 5. cancella | `DELETE /contacts/pLUYMZWm4U1MQeHPdN1c?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /contacts/pLUYMZWm4U1MQeHPdN1c` | confermata |

### Pipeline con fasi


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /opportunities/pipelines` | **201** |
| 2. rilegge | `GET /opportunities/pipelines?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 2 campi | ✓ name="_probe pipeline 2026-09-22T15:00:09"; ✓ stages.length=2 |
| 4. modifica | `PUT /opportunities/pipelines/r0R4mU62XxlwaTb1fXSW?locationId=TESTLOC0000000000001` | **200**, ✓ stages.length |
| 5. cancella | `DELETE /opportunities/pipelines/r0R4mU62XxlwaTb1fXSW?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /opportunities/pipelines?locationId=TESTLOC0000000000001` | confermata |

### Opportunita' in pipeline


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /opportunities/` | **201** |
| 2. rilegge | `GET /opportunities/w6KwpRYCdlyBh0Oy8mfL` | trovato al tentativo 1 |
| 3. confronta | 2 campi | ✓ name="_probe opportunita 2026-09-22T15:00:09"; ✓ status="open" |
| 4. modifica | `PUT /opportunities/w6KwpRYCdlyBh0Oy8mfL?locationId=TESTLOC0000000000001` | **200**, ✓ name |
| 5. cancella | `DELETE /opportunities/w6KwpRYCdlyBh0Oy8mfL?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /opportunities/w6KwpRYCdlyBh0Oy8mfL` | confermata |

### Prodotto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /products/` | **201** |
| 2. rilegge | `GET /products/6ab298256210a01ae8a3a90b?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 2 campi | ✓ name="_probe prodotto 2026-09-22T15:00:09"; ✓ productType="SERVICE" |
| 4. modifica | `PUT /products/6ab298256210a01ae8a3a90b?locationId=TESTLOC0000000000001` | **200**, ✓ name |
| 5. cancella | `DELETE /products/6ab298256210a01ae8a3a90b?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /products/6ab298256210a01ae8a3a90b?locationId=TESTLOC0000000000001` | confermata |

### Prezzo di un prodotto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /products/6ab298256210a01ae8a3a90b/price` | **201** |
| 2. rilegge | `GET /products/6ab298256210a01ae8a3a90b/price/6ab29828013ef5fdc09f93d6?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 3 campi | ✓ name="_probe prezzo 2026-09-22T15:00:09"; ✓ amount=990; ✓ currency="EUR" |
| 4. modifica | `PUT /products/6ab298256210a01ae8a3a90b/price/6ab29828013ef5fdc09f93d6?locationId=TESTLOC0000000000001` | **200**, ✓ amount |
| 5. cancella | `DELETE /products/6ab298256210a01ae8a3a90b/price/6ab29828013ef5fdc09f93d6?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /products/6ab298256210a01ae8a3a90b/price/6ab29828013ef5fdc09f93d6?locationId=TESTLOC0000000000001` | confermata |

### Fattura in bozza

> Schema ricostruito: se risponde 422 il messaggio del server e' il dato, non un fallimento del probe.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /invoices/` | **201** |
| 2. rilegge | `GET /invoices/6ab2982a1536abb339911580?altId=TESTLOC0000000000001&altType=location` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ title="_probe fattura 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /invoices/6ab2982a1536abb339911580?altId=TESTLOC0000000000001&altType=location` | **200** |
| 6. assenza | `GET /invoices/6ab2982a1536abb339911580?altId=TESTLOC0000000000001&altType=location` | confermata |

### Tag applicato a un contatto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /contacts/pLUYMZWm4U1MQeHPdN1c/tags?locationId=TESTLOC0000000000001` | **201** |
| 2. rilegge | `GET /contacts/pLUYMZWm4U1MQeHPdN1c` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ tags.length=1 |
| 5. cancella | `DELETE /contacts/pLUYMZWm4U1MQeHPdN1c/tags?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /contacts/pLUYMZWm4U1MQeHPdN1c` | confermata |

### Nota su un contatto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /contacts/pLUYMZWm4U1MQeHPdN1c/notes?locationId=TESTLOC0000000000001` | **201** |
| 2. rilegge | `GET /contacts/pLUYMZWm4U1MQeHPdN1c/notes/s03NyRYIrF5vf7joZggU` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ body="nota di prova 2026-09-22T15:00:09" |
| 4. modifica | `PUT /contacts/pLUYMZWm4U1MQeHPdN1c/notes/s03NyRYIrF5vf7joZggU?locationId=TESTLOC0000000000001` | **200**, ✓ body |
| 5. cancella | `DELETE /contacts/pLUYMZWm4U1MQeHPdN1c/notes/s03NyRYIrF5vf7joZggU?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /contacts/pLUYMZWm4U1MQeHPdN1c/notes/s03NyRYIrF5vf7joZggU` | confermata |

### Task su un contatto


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /contacts/pLUYMZWm4U1MQeHPdN1c/tasks?locationId=TESTLOC0000000000001` | **201** |
| 2. rilegge | `GET /contacts/pLUYMZWm4U1MQeHPdN1c/tasks/U49mTzhk19caF3AluZP5` | trovato al tentativo 1 |
| 3. confronta | 2 campi | ✓ title="_probe task 2026-09-22T15:00:09"; ✓ completed=false |
| 4. modifica | `PUT /contacts/pLUYMZWm4U1MQeHPdN1c/tasks/U49mTzhk19caF3AluZP5?locationId=TESTLOC0000000000001` | **200**, ✓ completed |
| 5. cancella | `DELETE /contacts/pLUYMZWm4U1MQeHPdN1c/tasks/U49mTzhk19caF3AluZP5?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /contacts/pLUYMZWm4U1MQeHPdN1c/tasks/U49mTzhk19caF3AluZP5` | confermata |

### Calendario round robin

> Il dettaglio per tipo di calendario sta in src/ghl/probe-calendario.mjs.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /calendars/` | **201** |
| 2. rilegge | `GET /calendars/1w9PzeJvuPGdDzN2B9Xd` | trovato al tentativo 1 |
| 3. confronta | 6 campi | ✓ name="_probe calendario 2026-09-22T15:00:09"; ✓ calendarType="round_robin"; ✓ slotDuration=45; ✓ isActive=true; ✓ openHours.length=5; ✓ teamMembers.length=1 |
| 5. cancella | `DELETE /calendars/1w9PzeJvuPGdDzN2B9Xd?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /calendars/1w9PzeJvuPGdDzN2B9Xd` | confermata |

### Appuntamento sul calendario

> L'audit di luglio si fermava a «400 Calendar is inactive»: mancava un calendario attivo, non il permesso.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /calendars/events/appointments` | **201** |
| 2. rilegge | `GET /calendars/events/appointments/KtGq8GrFEEycrFdM4Ahh` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ title="_probe appuntamento 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /calendars/events/KtGq8GrFEEycrFdM4Ahh?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /calendars/events/appointments/KtGq8GrFEEycrFdM4Ahh` | confermata |

### Trigger link


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /links/` | **201** |
| 2. rilegge | `GET /links/?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 2 campi | ✓ name="_probe trigger-link 2026-09-22T15:00:09"; ✓ redirectTo="https://example.com/probe" |
| 4. modifica | `PUT /links/M3pd9ivtzA8zcEqkVbc4?locationId=TESTLOC0000000000001` | **200**, ✓ redirectTo |
| 5. cancella | `DELETE /links/M3pd9ivtzA8zcEqkVbc4?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /links/?locationId=TESTLOC0000000000001` | confermata |

### Template email

> La forma della risposta non e' documentata: `idDa` prova le tre che compaiono nelle fonti.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /emails/builder` | **201** |
| 2. rilegge | `GET /emails/builder?locationId=TESTLOC0000000000001&limit=50&offset=0` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ name="_probe template-email 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /emails/builder/TESTLOC0000000000001/6ab298517919774ef21a36f1?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /emails/builder?locationId=TESTLOC0000000000001&limit=50&offset=0` | confermata |

### Form

> Era in tabella come muro: «401, la rotta rifiuta i PIT» (GHL_CAPABILITIES.md:189). Con la sessione admin sull'API interna risponde 201: il 401 era del PIT, non della rotta.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /forms/` | **201** |
| 2. rilegge | `GET /forms/0ll4TNaIVvWEzNln96FW?locationId=TESTLOC0000000000001` | trovato al tentativo 2 |
| 3. confronta | 1 campi | ✓ name="_probe form 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /forms/0ll4TNaIVvWEzNln96FW?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /forms/0ll4TNaIVvWEzNln96FW?locationId=TESTLOC0000000000001` | confermata |

### Sito / funnel (API interna)

> Le rotte del primo audit (`POST /funnels/funnel`, `/funnels/page`) NON esistono: sono 404 e da li' veniva «creare un sito e' impossibile». Quelle vere hanno `/create` e stanno sull'API interna (GHL_CAPABILITIES.md:807 e la mappa del site builder).

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /funnels/funnel/create` | **201** |
| 2. rilegge | `GET /funnels/funnel/list?locationId=TESTLOC0000000000001&type=website&category=all&offset=0&limit=50` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ name="_probe sito 2026-09-22T15:00:09" |
| 5. cancella | `POST /funnels/funnel/delete` | **201** |
| 6. assenza | `GET /funnels/funnel/list?locationId=TESTLOC0000000000001&type=website&category=all&offset=0&limit=50` | confermata |

### Pagina di un sito (API interna)

> `create-step` popola `step.pages[]` in ritardo: dopo il 201 il fetch torna senza pageId per qualche secondo (GHL_CAPABILITIES.md:817).

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /funnels/funnel/create-step?locationId=TESTLOC0000000000001` | **201** |
| 2. rilegge | `GET /funnels/funnel/fetch/oBqTLEfDej2CamCwKZWb` | trovato al tentativo 2 |
| 3. confronta | 1 campi | ✓ steps.length=1 |
| 5. cancella | — | nessun DELETE dichiarato per questa risorsa |

### Schema oggetto custom

> L'API pubblica rifiuta la cancellazione (400 «not supported yet»), l'interna la fa (GHL_CAPABILITIES.md:425). Se qui il DELETE passa, la riga «irreversibile» cade.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /objects/` | **201** |
| 2. rilegge | `GET /objects/custom_objects.probe_20260922150009?locationId=TESTLOC0000000000001` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ labels.singular="probe 150009" |
| 5. cancella | `DELETE /objects/custom_objects.probe_20260922150009?locationId=TESTLOC0000000000001` | **200** |
| 6. assenza | `GET /objects/custom_objects.probe_20260922150009?locationId=TESTLOC0000000000001` | confermata |

### Blog (API interna)

> La rotta del primo audit era `POST /blogs/` (404), e da li' veniva «creare un blog e' impossibile». Quella vera e' `POST /blogs/site` con {locationId, title}, catturata dalla rete della UI il 22/09/2026 con `bin/ghl.mjs ui`. Il documento che nasce sta in `funnels/`: per leggerlo e cancellarlo valgono le rotte dei funnel, con `type=blog`.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /blogs/site` | **201** |
| 2. rilegge | `GET /funnels/funnel/list?locationId=TESTLOC0000000000001&type=blog&category=all&offset=0&limit=50` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ name="_probe blog 2026-09-22T15:00:09" |
| 5. cancella | `POST /funnels/funnel/delete` | **201** |
| 6. assenza | `GET /funnels/funnel/list?locationId=TESTLOC0000000000001&type=blog&category=all&offset=0&limit=50` | confermata |

### Workflow (API interna)

> Il `name` nel POST viene ignorato: il nome si scrive col PUT successivo (src/ghl/wf.mjs).

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /workflow/TESTLOC0000000000001` | **200** |
| 2. rilegge | `GET /workflow/TESTLOC0000000000001/49651017-3230-43f9-9f53-7702ada4155c` | trovato al tentativo 1 |
| 5. cancella | `DELETE /workflow/TESTLOC0000000000001/49651017-3230-43f9-9f53-7702ada4155c` | **200** |
| 6. assenza | `GET /workflow/TESTLOC0000000000001/49651017-3230-43f9-9f53-7702ada4155c` | confermata |

### Trigger di un workflow (API interna)


| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /workflow/TESTLOC0000000000001/trigger` | **200** |
| 2. rilegge | `GET /workflow/TESTLOC0000000000001/trigger?workflowId=49651017-3230-43f9-9f53-7702ada4155c` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ triggers.length=1 |
| 5. cancella | `DELETE /workflow/TESTLOC0000000000001/trigger/lH7ZCVc3Vf3c1KJO4uI2` | **200** |
| 6. assenza | `GET /workflow/TESTLOC0000000000001/trigger?workflowId=49651017-3230-43f9-9f53-7702ada4155c` | confermata |

### Payment link (API interna)

> Il DELETE col body {altId, altType} risponde 400 «The token in Authorization header is not valid!»: quell'endpoint vuole l'header `authorization`, che la nostra sessione butta via al primo refresh (src/ghl/client.mjs:108, contraddizione C1 del catalogo). Qui si prova la forma in query.

| gradino | richiesta | esito |
|---|---|---|
| 1. crea | `POST /payment-links/` | **201** |
| 2. rilegge | `GET /payment-links/?altId=TESTLOC0000000000001&altType=location&limit=50&offset=0` | trovato al tentativo 1 |
| 3. confronta | 1 campi | ✓ linkName="_probe payment-link 2026-09-22T15:00:09" |
| 5. cancella | `DELETE /payment-links/6ab298719a013c156f1f9751?altId=TESTLOC0000000000001&altType=location` | **422** |
| 6. assenza | `GET /payment-links/?altId=TESTLOC0000000000001&altType=location&limit=50&offset=0` | **ancora presente** |

## I muri: cosa l'API rifiuta

| tentativo | richiesta | risposta | atteso |
|---|---|---|---|
| Creare un workflow dall'API pubblica | `POST /workflows/` | **404** `{"message":"Cannot POST /workflows/","error":"Not Found","statusCode":404}` | 404 la rotta non esiste al plurale |
| Creare un funnel dall'API pubblica | `POST /funnels/funnel` | **404** `{"message":"Cannot POST /funnels/funnel","error":"Not Found","statusCode":404}` | 404 Cannot POST |
| Creare una pagina | `POST /funnels/page` | **404** `{"message":"Cannot POST /funnels/page","error":"Not Found","statusCode":404}` | 404 Cannot POST |
| Creare un blog | `POST /blogs/` | **404** `{"message":"Cannot POST /blogs/","error":"Not Found","statusCode":404}` | 404 / 401 scope |
| Modificare le impostazioni della location | `PUT /locations/TESTLOC0000000000001` | **422** `{"message":["property locationId should not exist"],"error":"Unprocessable Entity","statusCode":422,"traceId":"baf8dbc3-` | 401 scope agency |
| Generare un link di checkout | `POST /payments/checkout-link` | **404** `{"message":"Cannot POST /payments/checkout-link","error":"Not Found","statusCode":404}` | 404 nessun endpoint |

## ⚠ Residui lasciati dall'ultimo giro

| oggetto | id | il DELETE ha risposto |
|---|---|---|
| Payment link (API interna) | `6ab298719a013c156f1f9751` | 422 |

Vanno tolti a mano dalla UI dell'account di test.

## Cosa NON e' stato provato, e perche'

| cosa | motivo |
|---|---|
| Inviare email o SMS (POST /conversations/messages) | invasiva: manda davvero. Il permesso e' gia' attestato (400 su un contatto finto, non 401). Si prova solo con --includi-invasive e un destinatario dichiarato. |
| Creare un utente (POST /users/) | invasiva: manda un invito a una persona vera e lascia un account nella location. |
| Pubblicare un post social | invasiva e senza account collegato su questa location (422 Invalid accountId). |
| Caricare un file in media library | il nostro client parla solo JSON: l'endpoint vuole multipart/form-data. Va aggiunto a src/ghl/client.mjs prima di poterlo provare. |

⚠ Una riga di questa tabella non e' un limite dell'API: e' una prova che non abbiamo
fatto. La differenza e' esattamente quella che ha tenuto «i calendari non si creano»
in piedi per due mesi (`knowledge/trappole/verdetti-sbagliati.md` §12).
