# Contesto opportunita'

Questo e' il registro usato dal compilatore per decidere se un trigger porta gia'
un'opportunita' nel contesto del workflow. `true` conserva il contesto riconosciuto dal
compilatore, `false` conserva il fallback legacy senza opportunita', `null` indica
un'associazione non provata. Un kind non classificato vale `null`.

Il lowering inserisce un find solo per `update_opportunity` con contesto `false`, con
la pipeline dell'update e `status: "open"` (solo pratiche aperte, dal 09/12) e una riga in
checklist su quale pratica sceglie. Senza pipeline nell'update e' un errore.
Il controllo strutturale richiede contesto per ogni `internal_update_opportunity`,
emesso anche da `update_opportunity_field` e dal suo alias
`update_opportunity_custom_field`. Questi ultimi non ricevono un find automatico.

| kind dello spec | contesto opportunita' | fonte nel repo | conseguenza |
|---|---:|---|---|
| `pipeline_stage_entered` | si | `src/ghl/wf.mjs`, `knowledge/trigger/registro.md` | update diretto |
| `opportunity_created` | si | `knowledge/trigger/registro.md`, categoria Opportunita e pipeline | update diretto |
| `opportunity_status_changed` | si | `knowledge/trigger/registro.md`, categoria Opportunita e pipeline | update diretto |
| `opportunity_changed` | si, contratto documentale | HighLevel: Opportunity Changed `155000000886`, Update Opportunity `155000004753`; adapter `A.updateOpportunity` | update diretto, senza find implicito |
| `opportunity_decay` | si | `knowledge/trigger/registro.md`, categoria Opportunita e pipeline | update diretto |
| `appointment` | no | `knowledge/trigger/registro.md`, categoria Appuntamenti | find automatico |
| `customer_appointment` | no | `knowledge/trigger/registro.md`, categoria Appuntamenti | find automatico |
| `tag_added` | no | `knowledge/trigger/registro.md`, categoria Contatto | find automatico |
| `form_submitted` | no | `knowledge/trigger/registro.md`, categoria Moduli e sondaggi | find automatico |
| `contact_created` | no | `knowledge/trigger/registro.md`, categoria Contatto | find automatico |
| `contact_changed` | no | `knowledge/trigger/registro.md`, categoria Contatto | find automatico |
| `payment_received` | no | `knowledge/trigger/registro.md`, categoria Pagamenti e commercio | find automatico |
| `invoice` | no | `knowledge/trigger/registro.md`, categoria Pagamenti e commercio | find automatico |
| `birthday_reminder` | no | `knowledge/trigger/registro.md`, categoria Contatto | find automatico |
| `custom_date_reminder` | no | `knowledge/trigger/registro.md`, categoria Altri | find automatico |
| `scheduler_trigger` | no | `knowledge/trigger/registro.md`, categoria Altri | find automatico |
| `task_added` | no | `knowledge/trigger/registro.md`, categoria Attivita e note | find automatico |
| `task_due_date_reminder` | no | `knowledge/trigger/registro.md`, categoria Attivita e note | find automatico |
| `customer_reply` | no | `knowledge/trigger/registro.md`, categoria Comunicazione | find automatico |
| `trigger_link` | no | `src/compile/trigger/base.mjs`: click del contatto su link | find automatico |
| `mailgun_email_event` | no | `knowledge/trigger/registro.md`, categoria Comunicazione | find automatico |
| `inbound_webhook` | no | `knowledge/trigger/registro.md`, categoria Altri | find automatico |
| `manual` | no | il trigger manuale non porta un oggetto CRM | find automatico |

`appointment_status` resta nel registro per produrre l'errore esplicito gia' previsto dal
compilatore, ma non e' un trigger governato.

Le altre classificazioni `si` sono mantenute dal contratto legacy del compilatore. La
categoria del trigger e il suo salvataggio non sono prove del firing su contatti reali.
Il test del registro legge `nomiTrigger()`, cosi' un nuovo kind non puo' restare
silenziosamente fuori dalla classificazione.

Il `find_opportunity` provato dal repo cerca l'opportunita' del contatto corrente. Il
selettore governato e' `latest`, anche se filtrato per pipeline: non identifica la pratica
esatta dell'evento. Nel fallback legacy il compilatore aggiunge `pipeline` solo quando
l'update la dichiara. Un update con solo `status` usa la forma senza filtro di pipeline.
Condizioni di router, nomi di workflow e creazioni precedenti non fanno dedurre filtri.

Un if_else su stato, pipeline o fase dell'opportunita' senza la pratica in contesto (trigger
di contatto, o dopo una creazione) compila, e il compilatore aggiunge alla checklist una riga
NON VERIFICATO: non e' provato quale opportunita' del contatto il motore legga. Come errore
avrebbe fermato 49 workflow in 35 spec (misura del 05/11/2026 su 86 spec).

Con `"status": "open"` (sempre insieme a `pipeline`) il find filtra anche sullo stato. Provata
e' la forma: Ask AI v3 l'ha salvata su test-location il 05/11/2026 e il server l'ha tenuta alla
rilettura. Dedotto da quella forma, con l'esecuzione mai provata su un contatto: `found` vuol
dire che il contatto ha una pratica aperta in quella pipeline, anche se ne ha una chiusa piu'
recente. Se le aperte sono piu' d'una, quale delle due seleziona non e' provato.

Quando il find non trova nulla, il ramo `not_found` conserva il seguito dell'originale,
senza l'update. Il ramo `found` contiene invece update e seguito. Questa duplicazione e'
necessaria perche' i multi-path GHL non si richiudono e garantisce che messaggi e task
successivi non vengano persi.

## Pratica dell'evento e selezione esplicita

La documentazione [Opportunity Changed](https://help.gohighlevel.com/support/solutions/articles/155000000886-workflow-trigger-opportunity-changed)
descrive un evento sulla singola opportunita' modificata, inclusi i campi custom.
Il contratto di [Update Opportunity](https://help.gohighlevel.com/support/solutions/articles/155000004753-workflow-action-update-opportunity)
indica la pratica del trigger oppure quella selezionata da Find. Insieme documentano
la conservazione della pratica dell'evento senza lookup aggiuntivo. Entrambi gli update
dello spec chiamano `A.updateOpportunity` in `src/ghl/wf.mjs`, che emette la nuova
`internal_update_opportunity` con `workflowsActionType: INTERNAL`, non la vecchia Create/Update.

Il compilatore conserva questo contesto anche nei router annidati e nelle uscite di
`wait_condition` e `workflow_split`. Non inserisce un latest che possa scegliere la
pratica B quando l'evento riguarda A dello stesso contatto. E' un contratto documentale
applicato al grafo; nessun firing sul cliente e' provato dai test locali.

Un [Find Opportunity](https://help.gohighlevel.com/support/solutions/articles/155000004751-workflow-action-find-opportunity)
esplicito seleziona invece un record e lo rende riferimento per le azioni successive.
La forma governata usa latest, con pipeline facoltativa: non garantisce l'identita' della
pratica dell'evento. `found` abilita gli update secondo questa selezione dichiarata.
`not_found` non concede contesto a un aggiornamento di campo; i rami restano separati.
Quando il contesto iniziale e' presente o ignoto, `not_found` non abilita un secondo
latest implicito. Il fallback legacy per contesto inizialmente assente resta invariato.

## Associazione ignota e creazione

`create_opportunity` e `internal_create_opportunity` non concedono nuovo contesto.
La FAQ ufficiale di Update Opportunity esclude che una precedente Create fornisca
automaticamente contesto. Il catalogo marketplace catturato per test-location conferma i
selettori Find e trigger in `artifacts/test-location/capacita/actions/internal_update_opportunity.json`,
`info.description`. Il metadato `internalCustomVariablesMapping` di Create non prova
la selezione per un update successivo. La vecchia Create/Update resta compilabile, ma
non viene considerata una prova di selezione per la nuova Update.
Senza contesto precedente, Create seguito da un update viene bloccato senza find
implicito. Un contesto preesistente del trigger o del ramo `found` resta valido per il
compilatore: creare un'altra pratica non dimostra che l'update selezioni quella nuova.

Un kind davvero ignoto resta `null` e gli update privi di selezione sono bloccati.
Per eventi di contatto, appuntamenti o form che richiedono una pratica esatta serve
una risoluzione con identita' verificata: il latest legacy non risolve tale correlazione.
Il caso runtime discriminante resta A e B dello stesso contatto nella stessa pipeline,
con B piu' recente e modifica su A. Le catture OPP2 usano un find esplicito; OPP3 non
aggiorna opportunita'. Il golden opportunity-changed con sola nota prova la forma del
trigger, non l'esecuzione su A. Questi limiti restano distinti dal contratto documentato.
