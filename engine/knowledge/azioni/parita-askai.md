# Parita' fra compilatore e Ask AI (23/09/2026)

Cosa Ask AI sa scrivere, cosa la lane API (`implement`) sa scrivere, e per ogni voce che
manca dove sta gia' una forma vera. La tabella leggibile da macchina e' `parita-askai.json`,
rigenerata da `node scripts/parita-askai.mjs` (legge solo file della VM e i golden in git,
non chiama GHL). I percorsi `artifacts/...` esistono solo sulla VM.

**Forma vera** = il server l'ha tenuta. Fonte prima: i golden della fase 2,
`tests/fixtures/golden-askai/par-*.json` (in git, scritti da
`node bin/ghl.mjs golden-askai --client test-location --run <RUN>`), con esito `riletta`. Poi
il tipo nel `readback.json` che askai-run scrive rileggendo il workflow salvato, oppure la
campagna dell'11/09 che l'ha data `piena`. Uno step visto solo nello stream SSE e' una
proposta, non una prova. Un golden `rifiutata` non e' forma vera: e' la proposta di Ask AI
piu' l'errore con cui l'auto-save l'ha respinta, cioe' il campo che manca. Le catture di
`artifacts/test-location/askAi/` (09/09) non provano niente: la lane ritirata riscriveva il
piano del compilatore sopra l'output di Ask AI.

<!-- generato da scripts/parita-askai.mjs il 2026-09-24: non modificare a mano fra questi due segni -->
## Numeri

| | perimetro Ask AI | nel compilatore | provate dal vivo | valide solo con integrazione del cliente | collegate, non provate | non ricostruibili |
|---|---|---|---|---|---|---|
| azioni | 75 | 74 | 64 | 9 | 1 | 1 |
| trigger | 21 | 20 | 20 | 0 | 0 | 1 |

Fuori dal perimetro Ask AI il compilatore ha altre 6 voci: 6 provate dal vivo.

"Provata dal vivo" = `node bin/ghl.mjs prova-voce --client test-location` ha scritto il workflow draft,
salvato col ciclo PUT/auto-save/commit, avuto `valid: true` da validate-workflows con i trigger nel corpo,
riletto step e trigger per tipo, e cancellato (referti in `artifacts/test-location/prova-voce/<caso>.json`, solo sulla VM).
"Valida solo con integrazione del cliente" = il compilatore scrive la forma, e il server la respinge su
test-location perche' manca l'integrazione o l'asset che nomina: l'errore e' quello del server.

## Stato per voce

| type | tipo | spec | stato | prova o motivo |
|---|---|---|---|---|
| `add_appointment_booking_ai_bot` | azione | `add_appointment_booking_ai_bot` | provata dal vivo | add_appointment_booking_ai_bot |
| `add_contact_tag` | azione | `add_contact_tag` | provata dal vivo | find_contact, find_opportunity-pipeline |
| `add_notes` | azione | `add_notes` | provata dal vivo | add_notes |
| `add_to_affiliate_campaign` | azione | `add_to_affiliate_campaign` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Affiliate Campaign 'PROVAcampagna0001'. (add_to_affiliate_campaign) |
| `add_to_affiliate_manager` | azione | `add_to_affiliate_manager` | provata dal vivo | add_to_affiliate_manager |
| `add_to_workflow` | azione | `add_to_workflow` | provata dal vivo | add_to_workflow |
| `ai_agent` | azione | `ai_agent` | provata dal vivo | ai_agent |
| `array_functions` | azione | `array_functions` | provata dal vivo | array_functions-testo, array_functions |
| `assign_user` | azione | `assign_contact` | provata dal vivo | assign_contact |
| `call` | azione | `call` | provata dal vivo | call |
| `chatgpt` | azione | `chatgpt` | provata dal vivo | chatgpt |
| `conversation_ai` | azione | `conversation_ai` | provata dal vivo | conversation_ai |
| `copy_contact_to_subaccount` | azione | `copy_contact_to_subaccount` | collegata, non provata dal vivo | copia un contatto in un'altra location: serve una destinazione in locations.allow.json con allowWrite e copyContactsFrom (verificaCopia in contatto.mjs), che test-location non ha. Provata solo offline (famiglia1-rami.test.mjs). |
| `create_opportunity` | azione | `create_opportunity` | provata dal vivo | create_opportunity, goto-in-multipath |
| `create_update_contact` | azione | `create_update_contact` | provata dal vivo | create_update_contact |
| `custom_code` | azione | `custom_code` | provata dal vivo | array_functions-testo, array_functions |
| `custom_webhook` | azione | `custom_webhook` | provata dal vivo | custom_webhook |
| `datetime_formatter` | azione | `datetime_formatter` | provata dal vivo | datetime_formatter-confronto, datetime_formatter |
| `dnd_contact` | azione | `dnd_contact` | provata dal vivo | dnd_contact |
| `drip` | azione | `drip` | provata dal vivo | drip |
| `email` | azione | `email` | provata dal vivo | email, find_opportunity-ramo-vuoto, find_opportunity |
| `event_start_date` | azione | `event_start_date` | provata dal vivo | event_start_date |
| `facebook_add_to_custom_audience` | azione | `facebook_add_to_custom_audience` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Integration 'facebook'. (facebook_add_to_custom_audience) |
| `facebook_conversion_api` | azione | `facebook_conversion_api` | provata dal vivo | facebook_conversion_api |
| `facebook_remove_from_custom_audience` | azione | `facebook_remove_from_custom_audience` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Integration 'facebook'. (facebook_remove_from_custom_audience) |
| `fb_interactive_messenger` | azione | `fb_interactive_messenger` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Integration 'facebook'. (fb_interactive_messenger) |
| `find_contact` | azione | `find_contact` | provata dal vivo | find_contact-ramo-vuoto, find_contact |
| `find_opportunity` | azione | `find_opportunity` | provata dal vivo | find_opportunity-pipeline, find_opportunity-ramo-vuoto, find_opportunity, ... |
| `google_adword` | azione | `google_adword` | provata dal vivo | google_adword |
| `google_analytics` | azione | `google_analytics` | provata dal vivo | google_analytics |
| `google_sheets` | azione |  | non ricostruibile | non ricostruibile senza un account Google e un foglio collegati alla location: Ask AI prende auto-save 400 "ID has an invalid value" (PAR2 05), e la forma dipende dalle colonne del foglio (sheetHeaders), che su test-location non esiste. |
| `if_else` | azione | `if_else` | provata dal vivo (parziale: il compilatore scrive `router` (condizioni di tag, opportunita', campi); Ask AI scrive `if_else` v2 con ramo branch-no) | if_else-annidato, if_else-opportunita, if_else-ramo-vuoto, ... |
| `ig_interactive_messenger` | azione | `ig_interactive_messenger` | provata dal vivo | ig_interactive_messenger |
| `instagram-dm` | azione | `instagram-dm` | provata dal vivo | instagram-dm |
| `internal_create_opportunity` | azione | `internal_create_opportunity` | provata dal vivo | internal_create_opportunity |
| `internal_notification:notification` | azione | `internal_notification` | provata dal vivo | internal_notification-app |
| `internal_update_opportunity` | azione | `update_opportunity` | provata dal vivo | update_opportunity |
| `ivr_collect_voicemail` | azione | `ivr_collect_voicemail` | provata dal vivo | ivr_collect_voicemail |
| `ivr_connect_call` | azione | `ivr_connect_call` | provata dal vivo | ivr_connect_call |
| `ivr_gather` | azione | `ivr_gather` | provata dal vivo | ivr_gather |
| `ivr_hangup` | azione | `ivr_hangup` | provata dal vivo | ivr_gather, ivr_hangup |
| `ivr_say` | azione | `ivr_say` | provata dal vivo | ivr_say |
| `manual-sms` | azione | `manual-sms` | provata dal vivo | manual-sms |
| `math_operation` | azione | `math_operation` | provata dal vivo | math_operation |
| `membership_grant_offer` | azione | `membership_grant_offer` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Membership Offer 'PROVAofferta0001'. (membership_grant_offer) |
| `membership_revoke_offer` | azione | `membership_revoke_offer` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Membership Offer 'PROVAofferta0001'. (membership_revoke_offer) |
| `messenger` | azione | `messenger` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Integration 'facebook'. (messenger) |
| `number_formatter` | azione | `number_formatter` | provata dal vivo | number_formatter |
| `remove_assigned_user` | azione | `remove_assigned_user` | provata dal vivo | find_contact-ramo-vuoto, find_contact, remove_assigned_user |
| `remove_contact_tag` | azione | `remove_contact_tag` | provata dal vivo | remove_contact_tag |
| `remove_from_affiliate_campaign` | azione | `remove_from_affiliate_campaign` | valida solo con un'integrazione o un asset del cliente | validate 400: Referenced asset(s) missing from this location: Affiliate Campaign 'PROVAcampagna0001'. (remove_from_affiliate_campaign) |
| `remove_from_workflow` | azione | `remove_from_workflow` | provata dal vivo | remove_from_workflow |
| `remove_opportunity` | azione | `remove_opportunity` | provata dal vivo | remove_opportunity |
| `respond_on_comment` | azione | `respond_on_comment` | provata dal vivo | respond_on_comment |
| `review_request` | azione | `review_request` | provata dal vivo | review_request |
| `send_to_eliza` | azione | `send_to_eliza` | provata dal vivo | send_to_eliza |
| `slack_message` | azione | `slack_message` | valida solo con un'integrazione o un asset del cliente | validate 400: Action validation failed for slack_message (65283b58-66ea-4c86-995b-e1dd073e8fdf): ID has an invalid value "send_message_to_channel". Please choose a valid option. (slack_message) |
| `sms` | azione | `sms` | provata dal vivo | conversation_ai, drip, event_start_date, ... |
| `stripe_one_time_charge` | azione | `stripe_one_time_charge` | provata dal vivo | stripe_one_time_charge |
| `task-notification` | azione | `task (alias task-notification)` | provata dal vivo | task |
| `transition` | azione | `find_contact` | provata dal vivo | conversation_ai, find_contact-ramo-vuoto, find_contact, ... |
| `update_affiliate` | azione | `update_affiliate` | provata dal vivo | update_affiliate |
| `update_appointment_status` | azione | `update_appointment_status` | provata dal vivo | update_appointment_status |
| `update_contact_field` | azione | `update_contact_field` | provata dal vivo | update_contact_field |
| `update_custom_value` | azione | `update_custom_value` | provata dal vivo | update_custom_value |
| `voicemail` | azione | `voicemail` | provata dal vivo | voicemail |
| `wait:appointment` | azione | `wait` | provata dal vivo | wait-appointment-ore, wait-appointment |
| `wait:condition` | azione | `wait_condition` | provata dal vivo | wait_condition |
| `wait:overdue` | azione | `wait` | provata dal vivo | wait-overdue |
| `wait:specific_date` | azione | `wait` | provata dal vivo | wait-specific_date |
| `wait:time` | azione | `wait` | provata dal vivo | goto, wait |
| `webhook` | azione | `webhook` | provata dal vivo | webhook |
| `workflow_ai_generate_image` | azione | `workflow_ai_generate_image` | provata dal vivo | workflow_ai_generate_image |
| `workflow_goal` | azione | `goal (alias workflow_goal)` | provata dal vivo | goal |
| `workflow_split` | azione | `workflow_split` | provata dal vivo | workflow_split-ramo-vuoto, workflow_split |
| `appointment` | trigger | `appointment` | provata dal vivo | trigger-appointment, wait-appointment-ore, wait-appointment |
| `birthday_reminder` | trigger | `birthday_reminder` | provata dal vivo | trigger-birthday_reminder-anticipo, trigger-birthday_reminder |
| `contact_changed` | trigger | `contact_changed` | provata dal vivo | trigger-contact_changed |
| `contact_created` | trigger | `contact_created` | provata dal vivo | add_notes, array_functions-testo, array_functions, ... |
| `contact_tag` | trigger | `tag_added` | provata dal vivo | add_to_workflow, create_update_contact, drip, ... |
| `custom_date_reminder` | trigger | `custom_date_reminder` | provata dal vivo | trigger-custom_date_reminder |
| `customer_appointment` | trigger | `customer_appointment` | provata dal vivo | trigger-customer_appointment |
| `customer_reply` | trigger | `customer_reply` | provata dal vivo | trigger-customer_reply |
| `form_submission` | trigger | `form_submitted` | provata dal vivo | trigger-form_submitted |
| `inbound_webhook` | trigger | `inbound_webhook` | provata dal vivo | trigger-inbound_webhook |
| `invoice` | trigger | `invoice` | provata dal vivo | trigger-invoice, wait-overdue |
| `ivr_incoming_call` | trigger |  | non ricostruibile | non ricostruibile su test-location: e' il trigger dei workflow IVR, vuole un numero di telefono della location in inbound_number (validazione della UI), e Ask AI non l'ha mai salvato (PAR2 07, salvataggio-ui-assente). Le azioni IVR si scrivono e si validano anche senza (avviso in controllaWorkflow). |
| `mailgun_email_event` | trigger | `mailgun_email_event` | provata dal vivo | trigger-mailgun_email_event |
| `opportunity_created` | trigger | `opportunity_created` | provata dal vivo | trigger-opportunity_created |
| `opportunity_decay` | trigger | `opportunity_decay` | provata dal vivo | trigger-opportunity_decay |
| `opportunity_status_changed` | trigger | `opportunity_status_changed` | provata dal vivo | trigger-opportunity_status_changed |
| `payment_received` | trigger | `payment_received` | provata dal vivo | trigger-payment_received |
| `pipeline_stage_updated` | trigger | `pipeline_stage_entered` | provata dal vivo | find_opportunity-pipeline, find_opportunity-ramo-vuoto, find_opportunity, ... |
| `scheduler_trigger` | trigger | `scheduler_trigger` | provata dal vivo | trigger-scheduler_trigger |
| `task_added` | trigger | `task_added` | provata dal vivo | trigger-task_added |
| `task_due_date_reminder` | trigger | `task_due_date_reminder` | provata dal vivo | trigger-task_due_date_reminder-anticipo, trigger-task_due_date_reminder |

### Voci del compilatore fuori dal perimetro Ask AI

| type | tipo | spec | stato | prova o motivo |
|---|---|---|---|---|
| `contact_engagement_score` | azione | `contact_engagement_score` | provata dal vivo | contact_engagement_score |
| `calendars_generate_one_time_booking_link` | azione | `generate_booking_link` | provata dal vivo | generate_booking_link |
| `internal-add-opportunity-owner` | azione | `assign_opportunity (alias assign_user)` | provata dal vivo | assign_opportunity |
| `router` | azione | `if_else` | provata dal vivo | if_else-annidato, if_else-opportunita, if_else-ramo-vuoto |
| `goto` | azione | `goto` | provata dal vivo | goto-in-multipath, goto |
| `internal_notification:email` | azione | `internal_notification` | provata dal vivo | internal_notification |
<!-- fine del blocco generato -->

## 1. Il perimetro di Ask AI

**Azioni.** Il client manda ad Ask AI `state.actionConfigs` nel corpo di
`POST /workflow/{loc}/v3/ai/build-workflow`. Cattura del 23/09 su test-location
(`node bin/ghl.mjs catalogo-askai --client test-location`, esito in
`artifacts/test-location/ai-builder/esito.json`): **66 azioni**, le 65 dell'08/09
(`docs/ai-builder/actionConfigs.json`) piu' `ai_agent` (categoria `workflow_ai`); `chatgpt`
ha il modello di default passato a `gpt-6-luna`. Le 27 catture col corpo intero (26 del
09/09, una del 23/09) hanno tutte `availableActions: []` e `availableTriggers: []`.

Ask AI pero' emette anche tipi **fuori dal catalogo**, accettati e riletti dal server:
`internal_update_opportunity`, `internal_create_opportunity`, `task-notification`,
`find_opportunity` e il nodo ramo `transition`. Il catalogo e' un sottoinsieme di cio' che
il modello conosce lato server, non il confine. Il perimetro qui sotto e' quindi
catalogo + tipi osservati, con `wait` e `internal_notification` spezzati per variante
(`wait:time|appointment|specific_date|overdue|condition`, `internal_notification:notification`):
cambiano cosa serve al compilatore.

**Trigger.** Non arrivano dal client: `availableTriggers` e' sempre vuoto, e nel traffico
catturato durante la generazione non c'e' nessuna chiamata a `workflows-marketplace` (il
filtro di askai-run registra ogni URL con `workflow`). Ask AI li sceglie lato server e li
restituisce nello stream (`workflow:complete` → `workflow.triggers`, forma
`{type, name, filters, conditions}`); la UI li trasforma in `POST /workflow/{loc}/trigger`.
Il vocabolario completo non e' osservabile: qui ci sono i **21 tipi visti** nelle catture (12 fino alla fase 1, 9 nuovi nella fase 2).
Il limite superiore noto sono i 57 tipi del registro dal bundle
(`knowledge/trigger/registro.json`) e i 208 della location (`capacita.md`).

**Quota.** Northwind Realty ha preso `Rate limit reached for build-workflow (50/day)` fino alle
14:40 del 23/09 (`artifacts/northwind-realty/askai/AI1/11-01-nuovo-lead-agenzie/generation.sse.txt`).
Alle 16:06 dello stesso giorno test-location ha ottenuto una generazione completa (19 KB di stream,
`artifacts/test-location/ai-builder/build-workflow.response.txt`). Stesso utente
(service-agent) e stessa company (`LOC00000000000000004`): **la quota e' per location**,
non per utente ne' per agency. Non escluso: un azzeramento del contatore fra le 14:40 e
le 16:06 (il messaggio dice "Resets in 24 hours"; ERA non e' stata riprovata).

## 2. Fase 2: esito del 23/09

Due lotti su test-location, `--tentativi 1`, workflow in draft:

- **PAR** (`artifacts/test-location/prompts/parita-askai.askai.prompts.md`, 13 prompt, 16:21-16:47):
  9 salvati, 4 respinti dall'auto-save (03 formattatori, 05 webhook, 08 opportunita'
  ferma) o non registrati (11 fattura: salvato, ma la lista workflow e' cambiata durante
  il tentativo).
- **PAR2** (`artifacts/test-location/prompts/parita-askai-2.askai.prompts.md`, 11 prompt, 16:49-17:08):
  le voci d'integrazione piu' tre riprese del primo lotto. 1 salvato (09 contatto); gli
  altri respinti dall'auto-save per campi d'integrazione vuoti, e 5 persi al primo giro
  per scritture concorrenti su test-location (lista workflow "sovrapposta"/"riga senza id"),
  rilanciati uno per volta: 05, 08, 10 respinti dall'auto-save, 07 IVR generato ma non
  salvato dalla UI, 09 salvato.

Generazioni consumate: 29 (13 + 11 + 5 rilanci), nessun rate limit. Poi
`node bin/ghl.mjs golden-askai --client test-location --run PAR` (e `PAR2`) ha riletto i
workflow ancora presenti, li ha passati da `validate-workflows` coi trigger e senza, e
ha scritto 61 golden `par-*`.

Cosa si impara, oltre alle forme:

- Ask AI lascia vuoto ogni campo che richiede di risolvere un oggetto della location
  (workflow, custom value, opportunita' da cercare, campagna, offerta, calendario, canale,
  foglio, file audio), e perfino campi che il prompt gli da' (url del webhook, importo e
  valuta di Stripe, prompt dell'immagine, `action` dei formattatori). L'auto-save li
  respinge tutti con un messaggio che nomina il campo: e' la lista dei REQUISITI da
  scrivere nel compilatore.
- I quattro promemoria (`birthday_reminder`, `custom_date_reminder`, `scheduler_trigger`,
  `task_due_date_reminder`) escono senza condizioni anche con campo, anticipo e orario nel
  prompt: il nome del trigger porta l'intento, la configurazione no. Va presa dalla UI.
- Ask AI sostituisce le voci che non sa fare: `update_contact_field` al posto di
  `create_update_contact` (01), `find_contact` al posto di `workflow_split` (04), una wait
  `specific_date` al posto di `overdue` (07), e un campo `contact.assignedTo` al posto di
  Email nel trigger `contact_changed` (01). Nominare la voce ("Create Contact (non Update
  Contact Field)", "Wait di tipo Overdue") basta a farla uscire.
- Nomi al posto di id nei trigger (calendario, pipeline): 400 `ASSET_*_NOT_FOUND` col
  validatore che guarda i trigger, come su ERA.
- IVR: Ask AI propone `ivr_incoming_call` con `ivr_say`, `ivr_collect_voicemail`,
  `ivr_hangup`, ma la UI non salva i passi (due volte `salvataggio-ui-assente`).

Trigger nuovi oltre i 12 della fase 1: `contact_changed`, `customer_reply`,
`opportunity_created`, `opportunity_status_changed`, `customer_appointment`, `task_added`,
`opportunity_decay`, `invoice` (tutti riletti) e `ivr_incoming_call` (solo proposta).

Ogni voce delle 40 senza forma ha ora un golden. Restano senza forma
vera 31 azioni (29 respinte dall'auto-save, `ivr_say` e `ivr_collect_voicemail` solo
proposte) e il trigger `ivr_incoming_call`.

I workflow di prova della fase 2 sono stati cancellati il 23/09 con
`node bin/ghl.mjs reset-owned --client test-location --run PAR` (e `PAR2`): per una run della
lane askai gli id vengono da `applied.run-<RUN>.json` e dalle cartelle di cattura di ogni
prompt (readback, traffico, tentativi, history), senza `setup.run-<RUN>.json`
(`src/run/proprieta-run.mjs`). Dodici workflow, fra cui due gusci del builder che applied
non elencava.

## Non verificato

- Che le forme (di Ask AI e del compilatore) **funzionino** su un contatto: "provata dal
  vivo" vuol dire salvata, validata e riletta, non eseguita. `chatgpt` e
  `google_analytics` sono passate con segreti finti (`sk-test-finto...`): il server non
  controlla la chiave al salvataggio. `internal_update_opportunity` di Ask AI e' uno stub `DYNAMIC` senza id.
- Le azioni delle forme ERA davanti al validatore: 9 workflow su 11 si sono fermati prima,
  sul riferimento per nome nel trigger (form, calendario, pipeline). Il perche' e' chiarito
  (il validatore guarda i trigger solo in `newTriggers`, e li' i nomi prendono 400), le
  azioni ERA non sono state rivalidate da sole.
- La configurazione dei quattro promemoria e di `inbound_webhook`: Ask AI non la produce.
- Il vocabolario completo dei trigger di Ask AI.
- La quota per location: un solo confronto, a 85 minuti di distanza.
