// Costruttori di azioni, trigger e grafo GHL, senza client o ambiente della location.
import { randomUUID } from 'node:crypto';
import { lowerRouterControlFlow, routerControlFlowProblems } from './wf-router-control-flow.mjs';

export const uid = () => randomUUID();

/**
 * Trigger la cui forma esatta non e' ancora stata catturata dalla UI di questa location.
 *
 * Ridotto dopo `npm run discover`: i type veri sono `pipeline_stage_updated` e
 * `form_submission`, catturati dai workflow configurati a mano. Sia la mia ipotesi
 * (`pipeline_stage_changed`) sia quella del repo builder erano sbagliate — ed e'
 * esattamente il tipo di errore che non da' errore: il trigger viene accettato e
 * non scatta mai.
 */
export const UNVERIFIED_TRIGGERS = new Set([
  'appointment_status',
]);

// ---------------- TRIGGER ----------------
// Forma catturata dalla UI: status/schedule_config/conditions/type/masterType/name/actions/active.
// Esportata per i trigger nuovi delle famiglie (src/compile/trigger/*): la busta e' la stessa.
export const trig = (type, name, conditions = []) => ({
  status: 'draft',
  schedule_config: {},
  conditions,
  type,
  masterType: 'highlevel',
  name,
  actions: [{ type: 'add_to_workflow' }], // workflow_id riempito da setTriggers
  active: true,
});

export const T = {
  tagAdded: (tag) => trig('contact_tag', `Tag aggiunto: ${tag}`, [
    { operator: 'index-of-true', field: 'tagsAdded', value: tag, title: 'Tag added', type: 'select', id: 'tag-added' },
  ]),

  /** Senza linkId scatta su QUALSIASI trigger link della location: passalo sempre. */
  triggerLinkClicked: (linkId, name = 'Link cliccato') => trig('trigger_link', name,
    linkId ? [{ operator: '==', field: 'link.id', value: linkId, title: 'Trigger link', type: 'select' }] : []),

  paymentReceived: (name = 'Pagamento ricevuto') => trig('payment_received', name),

  appointmentBooked: (name = 'Appuntamento prenotato') => trig('customer_appointment', name, [
    { operator: 'is-any-of', field: 'contactMode', value: ['contact'], type: 'input' },
  ]),

  contactCreated: (name = 'Contatto creato') => trig('contact_created', name),

  /** Type reale: `form_submission`, non `form_submitted`. */
  formSubmitted: (formId, name = 'Modulo inviato') => trig('form_submission', name,
    formId ? [{ operator: '==', field: 'form.id', value: formId, title: 'Form', type: 'select' }] : []),

  /**
   * Ingresso in una fase di pipeline: il trigger portante del documento cliente.
   *
   * Il type e' `pipeline_stage_updated`. Le due condizioni vogliono gli ID di
   * pipeline e fase. Fino al 23/09/2026 portavano i NOMI, copiati da un trigger
   * catturato dalla UI (e Ask AI fa lo stesso): il validatore di GHL, quando riceve i
   * trigger, rifiuta i nomi con 400 "Referenced asset(s) missing: Pipeline '<nome>'"
   * anche se la pipeline esiste, e accetta gli id (probe-validate-trigger, test-location).
   * Nessuno ha visto scattare ne' l'una ne' l'altra forma su un contatto vero.
   */
  // status: 'open' (default, invariato per i consegnati), 'won', 'lost', 'abandoned', oppure
  // 'any' per non filtrare sullo status. I valori ammessi li controlla trigger/base.mjs.
  pipelineStageEntered: (pipelineId, stageId, name = 'Entrato in fase', status = 'open') =>
    trig('pipeline_stage_updated', name, [
      { operator: '==', field: 'opportunity.pipelineId', value: pipelineId, title: 'In pipeline', type: 'select', id: uid() },
      { operator: '==', field: 'opportunity.pipelineStageId', value: stageId, title: 'In fase', type: 'select', id: uid() },
      ...(status === 'any' ? [] : [{ operator: '==', field: 'opportunity.status', value: status, title: 'Status', type: 'select', id: uid() }]),
    ]),

  /**
   * Evento catturato dall'editor Ask AI sulla location di prova. La UI non
   * conserva un filtro per il singolo custom field: il filtro deterministico
   * resta quindi nel primo router del workflow.
   */
  opportunityChanged: (name = 'Campo opportunita aggiornato') => trig('opportunity_changed', name),
};

// ---------------- AZIONI ----------------
const step = (type, name, attributes) => ({ id: uid(), type, name, attributes });

/**
 * I campi delle azioni opportunita' nella forma che l'editor mostra, nell'ordine in cui
 * vanno scritti. Ogni riga e' catturata salvando dal pannello su test-location il 06/10/2026
 * e riletta dal server (tests/fixtures/golden-ui/opportunita.json). Scritti invece come
 * attributi diretti (`attributes.status`) il server li accetta e li rilegge identici, ma
 * il pannello non li mostra e al primo salvataggio da UI li cancella.
 */
const CAMPI_OPPORTUNITA = {
  pipelineId: { dataType: 'SINGLE_OPTIONS', valueFieldType: 'select' },
  pipelineStageId: { dataType: 'SINGLE_OPTIONS', valueFieldType: 'select' },
  status: { dataType: 'SINGLE_OPTIONS', valueFieldType: 'select' },
  lostReasonId: { dataType: 'SINGLE_OPTIONS', valueFieldType: 'select' },
  name: { dataType: 'TEXT', valueFieldType: 'string' },
  monetaryValue: { dataType: 'NUMERICAL', valueFieldType: 'numerical' },
};

/** `__customInputFields__` dai valori presenti, nell'ordine di CAMPI_OPPORTUNITA. */
export function campiOpportunita(valori, customFields = []) {
  for (const k of Object.keys(valori)) {
    if (!CAMPI_OPPORTUNITA[k]) throw new Error(`campo opportunita' "${k}" senza forma UI catturata`);
  }
  const standard = Object.entries(CAMPI_OPPORTUNITA)
    .filter(([k]) => valori[k] !== undefined && valori[k] !== null && valori[k] !== '')
    .map(([filterField, { dataType, valueFieldType }]) => ({
      __customInputs__: {}, dataType, filterField, value: valori[filterField], valueFieldType,
    }));
  return standard.concat([].concat(customFields || []).map((field) => ({
    __customInputs__: {},
    dataType: field.dataType,
    filterField: `custom_fields.${field.id}`,
    value: field.value,
    valueFieldType: field.valueFieldType,
  })));
}

export const A = {
  email: ({ name, subject, html, fromName, fromEmail }) => step('email', name || 'Invia email', {
    isCloned: false,
    fieldDefaults: {},
    trackingOptions: { hasTrackingLinks: false, hasUtmTracking: false, hasTags: false },
    conditions: [],
    html,
    from_name: fromName,
    from_email: fromEmail,
    subject,
    attachments: [],
  }),

  sms: ({ name, body }) => step('sms', name || 'Invia SMS', { body, attachments: [] }),

  wait: ({ value, unit = 'days', name }) => {
    const n = name || `Aspetta ${value} ${unit}`;
    return {
      id: uid(),
      type: 'wait',
      name: n,
      attributes: {
        type: 'time',
        startAfter: { type: unit, value, when: 'after' },
        name: n,
        // Forma di Ask AI e dell'editor (era-wait.json): cat 'action' negli attributi,
        // nessun cat sullo step. Fino al 23/09/2026 era '' in entrambi i posti.
        cat: 'action',
        timePeriodInputMode: 'standard',
        unitInputMode: 'standard',
        isHybridAction: true,
        hybridActionType: 'wait',
        convertToMultipath: false,
        transitions: [],
      },
    };
  },

  addTag: (tags, name) => step('add_contact_tag', name || 'Aggiungi tag', { tags: [].concat(tags) }),
  removeTag: (tags, name) => step('remove_contact_tag', name || 'Togli tag', { tags: [].concat(tags) }),

  /**
   * Scrive uno o piu' campi custom del contatto. `field` e' l'id GHL risolto
   * dall'inventario, mentre `title` e `type` restano nel payload per seguire la
   * forma della UI. Non accetta nomi umani: la risoluzione sta nel compilatore.
   */
  updateContactField: ({ name, fields }) => step('update_contact_field', name || 'Aggiorna campo contatto', {
    type: 'update_contact_field',
    actionType: 'update_field_data',
    fields,
  }),

  /** DND globale del contatto: la forma specifica per canale resta non collegata. */
  dndContact: ({ name, mode }) => step('dnd_contact', name || 'Imposta DND contatto', {
    type: 'dnd_contact',
    dnd_contact: mode,
  }),

  /** Modifica il punteggio di engagement, con l'involucro INTERNAL dichiarato dal server. */
  contactEngagementScore: ({ name, operator, points }) => ({
    ...step('contact_engagement_score', name || 'Modifica engagement score', { operator, points }),
    workflowsActionType: 'INTERNAL',
  }),

  /** Genera un link di prenotazione usa-e-getta per un calendario gia' risolto. */
  generateOneTimeBookingLink: ({ name, calendarId }) => ({
    ...step('calendars_generate_one_time_booking_link', name || 'Genera link prenotazione', { calendarId }),
    workflowsActionType: 'INTERNAL',
  }),

  /**
   * type: 'task-notification' col TRATTINO. `add_task` e' un'altra azione (bacheche).
   *
   * ⚠ Il commento precedente diceva: «solo `title` e `body`, nessun `assignTo` —
   * l'assegnazione la porta lo step precedente». Era falso, e per 36 task
   * consegnati (30 Acme Sailing, 6 Bluebird-movers) ha voluto dire task che non arrivavano a
   * nessuno: gli spec portavano `assignTo` su tutti e questo builder lo buttava.
   *
   * Il campo si chiama **`assignedTo`** e vuole l'**id** dell'utente. Non e' un
   * nome indovinato: la definizione ufficiale dell'azione lo dichiara
   * (`GET /workflows-marketplace/actions/published/task-notification`:
   * `{ field: 'assignedTo', fieldType: 'select', mappedTo: 'USERS' }`) e la
   * scrittura sull'account di test lo conferma — con un nome al posto dell'id il
   * server risponde `Referenced asset(s) missing from this location: User 'Piero t'`.
   * Provato il 10/09/2026, riletto identico, `validate-workflows` "successful".
   *
   * `dueDate` e' **minuti, come stringa**: `'1440'` passa, `1440` (numero) e ogni
   * forma a oggetto (`{type:'days',value:1}`, `{days:1}`, …) prendono
   * "Due Date is invalid". Senza il campo il server salva e valida, ma l'editor
   * rifiuta di pubblicare il workflow (test-location, 22/12/2026: knowledge/azioni/capacita.md).
   * Se lo spec non la da', il compilatore mette un giorno (compile/azioni/comunicazione.mjs).
   *
   * `type: 'task_notification'` (con l'UNDERSCORE) dentro `attributes` e' cio' che
   * la UI scrive di suo (lo mette il `dataTransformer` della definizione). Il
   * server accetta anche senza; lo mandiamo per stare sulla forma della UI.
   */
  task: ({ name, title, body, assignedTo, dueDateMinuti }) => ({
    ...step('task-notification', name || 'Crea task', {
      title,
      body,
      type: 'task_notification',
      ...(assignedTo ? { assignedTo } : {}),
      ...(dueDateMinuti != null ? { dueDate: String(dueDateMinuti) } : {}),
    }),
    workflowsActionType: 'INTERNAL',
  }),

  /**
   * Assegna il proprietario dell'opportunita'.
   *
   * `user` vuole l'ID utente. Il workflow catturato dalla UI conteneva il nome
   * ("Marta"), ma quel trigger era `active: false`: dato mai validato dal
   * server. Col nome l'API risponde ASSET_USER_NOT_FOUND anche per un utente che
   * esiste — la cattura dal vivo va verificata, non copiata alla cieca.
   */
  assignOpportunityOwner: ({ name, user, onlyUnAssigned = false, dynamic = '' }) => ({
    ...step('internal-add-opportunity-owner', name || 'Assegna opportunita', {
      user,
      onlyUnAssigned,
      dynamic,
    }),
    workflowsActionType: 'INTERNAL',
  }),

  /**
   * Sposta di fase / chiude l'opportunita'.
   *
   * Vuole gli **id** di pipeline e fase, non i nomi: e' l'unica azione del set
   * dove la convenzione si rovescia rispetto al trigger di fase, che invece porta
   * i nomi. Confermato per rilettura in `probe-ai` (gradini R7): gli id tornano
   * intatti negli attributi salvati.
   *
   * Perche' questa nota conta. Il progetto ha portato per due mesi il verdetto
   * "l'API la rifiuta sempre", e mandava questo passo in checklist manuale. Era
   * falso: il rifiuto nasceva dal payload del probe, che sbagliava due cose
   * indipendenti, ognuna sufficiente a un 400.
   *
   *   `next: null` esplicito sull'ultimo step  ->  "Next is invalid"
   *   `workflowsActionType: 'INTERNAL'` assente ->  "action has a corrupted type"
   *
   * Il primo lo evita `chain()`, che omette `next`. Il secondo lo mette questo
   * builder, ed e' la ragione per cui va usato invece di comporre lo step a mano:
   * il campo sta sullo step, fuori da `attributes`, e a mano ci si dimentica. Il
   * messaggio del server, poi, sembra dire "questo type non esiste".
   *
   * `lostReasonId` invece va usato solo con un id vero: il server accetta una
   * stringa qualsiasi e la rilegge, quindi un testo libero e' un fallimento
   * silenzioso.
   *
   * Pipeline, fase, stato e lost reason stanno in `__customInputFields__`, anche la
   * pipeline: e' la forma che il pannello mostra (CAMPI_OPPORTUNITA).
   */
  updateOpportunity: ({ name, pipeline, stage, status, lostReason, customFields = [], allowBackward = false }) => ({
    ...step('internal_update_opportunity', name || 'Aggiorna opportunita', {
      allowBackward,
      type: 'internal_update_opportunity',
      __customInputFields__: campiOpportunita({ pipelineId: pipeline, pipelineStageId: stage, status, lostReasonId: lostReason }, customFields),
      __customInputs__: {},
    }),
    workflowsActionType: 'INTERNAL',
  }),

  internalEmail: ({ name, subject, html, userId }) => {
    if (!userId) throw new Error('internalEmail richiede userId verificato: nessun fallback all\'actor');
    return step('internal_notification', name || 'Notifica interna', {
      type: 'email',
      email: { isCloned: false, html, selectedUser: [userId], userType: 'user', subject, attachments: [] },
    });
  },

  /**
   * Assegna il CONTATTO a uno o piu' utenti. Cosa diversa da
   * `assignOpportunityOwner`, che assegna l'opportunita': questo e' l'assegnatario
   * che la inbox mostra.
   *
   * ⚠ La versione precedente era `step('assign_user', …, { userId })`, un campo che
   * **non esiste**. I probe di aprile lo mandavano come `probe-value` e lo
   * rileggevano intatto, quindi l'azione risultava "provata": era il 200 bugiardo
   * di manuale. Interrogato con quel payload, il server elenca cio' che vuole
   * davvero:
   *
   *   Only Unassigned Contact is required., Total Index is required.,
   *   Traffic Split is required., Traffic Weightage is required.,
   *   Traffic Index is required., User List is required.
   *
   * Sei campi, e nessuno si chiama `userId`. La forma qui sotto e' quella della
   * classe della UI, scritta e riletta sull'account di test il 10/09/2026 con
   * `validate-workflows` "successful".
   *
   * E porta con se' la **rotazione fra commerciali**, che
   * `knowledge/azioni/da-collegare.md` dava per non fattibile senza
   * `workflow_split`: con piu' utenti nella lista, `traffic_weightage` da' il peso
   * di ognuno e `traffic_index` gli indici che gli toccano. La distribuzione la
   * calcola questo builder con la stessa aritmetica della UI (`setTrafficIndex`):
   * i pesi si normalizzano sul minimo, e ogni utente prende tanti indici quanto
   * il suo peso normalizzato.
   */
  assignContact: ({ name, utenti, pesi = null, soloNonAssegnati = false }) => {
    const lista = [].concat(utenti).filter(Boolean);
    const peso = Object.fromEntries(lista.map((id) => [id, Number(pesi?.[id]) > 0 ? Number(pesi[id]) : 1]));
    const minimo = Math.min(...Object.values(peso));
    let corrente = 0;
    const indici = lista.map((id) => {
      const quante = Math.round(peso[id] / minimo);
      const mie = [];
      for (let k = corrente + 1; k <= corrente + quante; k++) mie.push(k);
      corrente += quante;
      return { id, indexes: mie };
    });
    return step('assign_user', name || 'Assegna contatto', {
      type: 'assign_user',
      user_list: lista,
      only_unassigned_contact: soloNonAssegnati,
      // I due valori ammessi sono `equally` e `unevenly`: li dichiara lo schema che
      // la UI genera per lo stesso campo (`__tool_schema__.traffic_split`, options
      // Equally/Unevenly nel bundle). "weighted" sarebbe stato un valore inventato,
      // e questa API accetta e rilegge valori che non esistono (AGENTS.md, regola 3).
      traffic_split: lista.length > 1 && pesi ? 'unevenly' : 'equally',
      traffic_weightage: peso,
      traffic_index: indici,
      total_index: corrente,
    });
  },

  /** L'attributo e' `html`, non `body`, nonostante il nome dell'azione. */
  addNote: (html, name) => step('add_notes', name || 'Aggiungi nota', { html }),

  /**
   * L'API valida questa azione e pretende anche `source`, `monetary_value` e
   * `fields`: senza, risponde INVALID_FIELD_VALUE. `fields` puo' essere vuoto,
   * ma deve esserci.
   */
  createOpportunity: ({ name, pipelineId, stageId, opportunityName, source = 'Automazione', monetaryValue = 0 }) =>
    step('create_opportunity', name || 'Crea opportunita', {
      pipeline_id: pipelineId,
      stage_id: stageId,
      opportunity_name: opportunityName,
      opportunity_source: source, // `source` da solo non basta: la chiave e' questa
      monetary_value: monetaryValue,
      fields: [],
    }),

  removeFromWorkflow: (workflowIds, name) => step('remove_from_workflow', name || 'Esci da workflow', {
    type: 'remove_from_workflow',
    workflow_id: [].concat(workflowIds),
  }),

  webhook: ({ name, url, method = 'POST' }) => step('webhook', name || 'Webhook', { method, url }),

  /** `language` e' obbligatorio: senza, l'API risponde "Language is required". */
  customCode: ({ name, code, language = 'javascript' }) =>
    step('custom_code', name || 'Codice custom', { code, language }),

  /**
   * Un passo che BIFORCA. Da mettere per ultimo nella sua catena: i rami sono la
   * continuazione, e in GHL non si richiudono.
   *
   * `rami` e' una lista di `{ nome, condizioni, passi }`. L'ultimo ramo puo' non
   * avere condizioni: e' il "altrimenti" — ma va detto con `condizioni: []`, non
   * dimenticandolo, perche' `branchType: 'none'` il server lo rifiuta e il ramo di
   * scarto va scritto come un ramo normale con la condizione rovesciata.
   */
  /**
   * L'obiettivo di uscita: il contatto che soddisfa la condizione salta qui.
   *
   * Forma provata sull'account di test il 10/09/2026 (riletta identica, `validate`
   * "successful"). Tre cose che nessuna definizione dichiara, e che la forma dei
   * probe di aprile sbagliava tutte e tre:
   *   - `op` serve ALLA RADICE e su ogni segmento (senza: "Op is required.");
   *   - ogni segmento e ogni condizione vogliono il loro `id`;
   *   - la condizione si scrive con `goal_condition` + `extras`, non con
   *     `conditionType`/`conditionOperator` — quella e' la forma delle condizioni di
   *     un `router`, e chi l'ha copiata qui ha preso la scheda sbagliata.
   *
   * `azione` e' cosa accade a chi ARRIVA a questo passo **senza** aver raggiunto
   * l'obiettivo: `exit` (esce dal workflow), `continue` (prosegue), `wait` (aspetta
   * che l'obiettivo si raggiunga). Non ha un default qui di proposito: e' una scelta
   * che cambia cosa riceve un contatto vero, e la fa lo spec.
   */
  goal: ({ name, tag, azione, condizione: quale = 'add_contact_tag' }) =>
    step('workflow_goal', name || 'Obiettivo', {
      action: azione,
      op: 'and',
      segments: [{
        id: uid(),
        op: 'and',
        conditions: [{ id: uid(), op: 'and', goal_condition: quale, extras: { tags: [].concat(tag) } }],
      }],
    }),

  ramifica: ({ name, rami, nomeCondizione = 'Condizione', nomeRamoNessuno = 'Nessuna condizione' }) => ({
    id: uid(),
    type: 'router',
    cat: 'conditions',
    name: name || 'Se...',
    // L'id di ogni ramo nasce QUI, non in `chain()`. Il ramo e' due cose che devono
    // portare lo stesso id — la voce in `attributes.branches` e il nodo ramo — e se
    // l'id lo generasse `chain()` al momento della scrittura, il piano su disco non
    // lo conoscerebbe: `src/run/review.mjs` ricostruisce la forma scritta chiamando
    // `chain()` sul piano, e con id nuovi a ogni giro direbbe "step sostituito" su
    // ogni ramo di ogni workflow.
    // Anche il SEGMENTO nasce qui, e per la stessa ragione dell'id del ramo: se lo
    // generasse `chain()` al momento della scrittura, il piano su disco porterebbe un
    // id e il server un altro, e la review direbbe "valore diverso" su
    // `branches[].segments[].id` a ogni giro. Trovato dalla review, su questo.
    rami: (rami || []).map((r) => ({
      ...r,
      id: r.id ?? uid(),
      segmenti: r.segmenti ?? [{ id: uid(), operator: 'and', conditions: r.condizioni || [] }],
    })),
    nomeCondizione,
    nomeRamoNessuno,
  }),
};

/**
 * Una condizione, nella forma che l'API accetta per i rami di un `router`.
 *
 * Provata sull'account di test il 10/09/2026: scritta, riletta identica, cinque
 * step nel documento. La forma non e' quella dei probe di aprile — li' le
 * condizioni erano senza `id` e senza `operator`, e oggi il server risponde
 * "Op is required".
 *
 * ⚠ `conditionOperator` NON e' validato dal server: `index-of-true` (tag presente)
 * viene dalla UI, e un operatore inventato si salva, si rilegge e non scatta mai.
 * Gli operatori confermati stanno in `knowledge/azioni/enum-condizioni.md`.
 */
export const condizione = ({ tipo, sottotipo, operatore, valore }) => ({
  id: uid(),
  operator: 'and',
  conditionType: tipo,
  conditionSubType: sottotipo,
  conditionOperator: operatore,
  conditionValue: valore,
});

/**
 * La condizione piu' usata dai documenti: "ha il tag X" (o non lo ha).
 *
 * ⚠ L'operatore del caso negativo e' **`index-of-false`**. Il primo albero scritto da
 * questo progetto usava `not-index-of-true`, che non esiste: il server l'ha accettato,
 * riletto intatto, e `validate-workflows` ha detto valido — su una condizione che non
 * sarebbe mai scattata, cioe' un ramo che manda tutti dall'altra parte in silenzio.
 * Gli insiemi chiusi degli operatori stanno in `knowledge/azioni/condizioni-bundle.json`,
 * estratti dal codice della UI: su `tags` sono due, `index-of-true` e `index-of-false`.
 */
export const condizioneTag = (tag, { negato = false } = {}) =>
  condizione({
    tipo: 'contact_detail',
    sottotipo: 'tags',
    operatore: negato ? 'index-of-false' : 'index-of-true',
    valore: [].concat(tag),
  });

/** Gli operatori ammessi su `tags`. Serve al compilatore per fermarsi prima di scrivere. */
export const OPERATORI_TAG = new Set(['index-of-true', 'index-of-false']);


/**
 * Collega gli step. La forma vera li lega in due direzioni: `next` al successivo e
 * `parentKey` al precedente. Senza `parentKey` il canvas non sa disegnare la
 * sequenza.
 *
 * E ORA ANCHE AD ALBERO. Un passo con `rami` diventa tre cose distinte, che e'
 * la ragione per cui `knowledge/azioni/da-collegare.md` metteva `if_else` davanti a
 * tutte le altre azioni:
 *
 *   1. il NODO CONDIZIONE   `type: 'router'`, `nodeType: 'condition-node'`, con
 *                            `attributes.branches` (una voce per ramo, con i suoi
 *                            segmenti) e `next` = ARRAY degli id dei rami;
 *   2. un NODO RAMO per ramo `type: 'router'`, `nodeType: 'branch-yes'`,
 *                            `attributes: { routerBranch: true }`, `parent` e
 *                            `parentKey` sul nodo condizione, `sibling` con gli
 *                            altri rami. Il suo id e' lo stesso della voce in
 *                            `branches`: e' cosi' che GHL li appaia;
 *   3. i PASSI DEL RAMO      catena normale, `parentKey` sul nodo ramo.
 *
 * Quattro cose che il server rifiuta, ognuna imparata da un suo errore:
 *   - senza `nodeType`         → "If/else node is missing nodeType"
 *   - `nodeType: 'branch-no'`  → "Invalid nodeType \"branch-no\"" (su `router` non esiste:
 *                                 anche il ramo di scarto e' `branch-yes`)
 *   - `attributes.version` ≠ 1 → "Version has an invalid value"
 *   - `branchType: 'none'`     → "Branch Type has an invalid value \"none\""
 *
 * Provato il 10/09/2026 sull'account di test: `router` + due rami + un'azione per
 * ramo, 5 step riletti nella forma mandata. `scripts/probe-albero.mjs` lo rifa'.
 *
 * E I MULTI-PATH (`find_opportunity`, `find_contact`, `workflow_split`). Un passo con
 * `percorsi` (lo preparano le voci in src/compile/azioni/opportunita.mjs e
 * contatto.mjs) diventa:
 *
 *   1. lo STEP stesso, con `next` = ARRAY degli id dei nodi transition, nello stesso
 *      ordine di `attributes.transitions`;
 *   2. un NODO TRANSITION per uscita, gia' costruito dalla voce (id compreso): qui
 *      prende `parent` e `parentKey` sullo step e `next` sul suo primo passo;
 *   3. i PASSI DELL'USCITA, catena normale con `parentKey` sul nodo transition.
 *
 * Forma dei golden era-find_opportunity e par-find_contact (Ask AI, riletti dal server).
 * Un'uscita senza passi resta un nodo transition senza `next`, come l'uscita Not Found
 * che Ask AI lascia vuota.
 *
 * E IL `goto` (23/09/2026, catturato dal vivo sull'editor di test-location, non da un
 * probe API: due workflow di scarto, uno in catena semplice e uno con un goto dentro
 * l'uscita "not_found" di un find_opportunity, entrambi scritti e riletti, poi
 * cancellati). La voce (src/compile/azioni/opportunita.mjs) scrive solo un
 * segnaposto col nome del passo bersaglio, `_gotoTo`: qui, non li', si vede l'intero
 * albero gia' compilato, quindi qui si risolve il nome in un id vero, si controlla
 * che il bersaglio venga prima di questo punto (mai in avanti, mai un nome ignoto) e
 * che il ciclo che un goto all'indietro crea non sia stretto (senza `wait` in mezzo,
 * un goto che torna sui suoi passi non si fermerebbe mai). `risolviGoto()` sotto.
 */
function risolviGoto(s, fuori, parentKey) {
  const nome = s._gotoTo;
  const candidati = fuori.filter((t) => t.name === nome);
  if (!candidati.length) {
    throw new Error(
      `il passo "${s.name}" (goto) punta a "${nome}", ma nessun passo con questo nome e' stato scritto prima ` +
      'di questo punto nel workflow. Un goto salta solo a un passo che viene prima sullo stesso documento: ' +
      'mai in avanti, mai a un nome che non esiste (controlla il nome esatto del passo bersaglio).'
    );
  }
  // Il piu' vicino: l'ultimo con questo nome scritto prima di qui. Con nomi duplicati
  // (lo spec non li vieta) e' la lettura piu' prevedibile — "torna al passo con
  // questo nome piu' vicino", non "al primo che compare nel documento".
  const target = candidati.at(-1);
  const porId = new Map(fuori.map((t) => [t.id, t]));
  const INTRODUCONO_ATTESA = new Set(['wait']); // wait e wait_condition condividono type: 'wait'
  let cursore = parentKey;
  let vistaAttesa = false;
  let raggiunto = false;
  while (cursore) {
    const nodo = porId.get(cursore);
    if (!nodo) break;
    if (INTRODUCONO_ATTESA.has(nodo.type)) vistaAttesa = true;
    if (cursore === target.id) { raggiunto = true; break; }
    cursore = nodo.parentKey;
  }
  // Se il bersaglio non e' un antenato di questo goto (e' in un ramo diverso, non su
  // un ciclo), risalire non lo raggiunge mai: nessun ciclo, nessun controllo d'attesa.
  if (raggiunto && !vistaAttesa) {
    throw new Error(
      `il passo "${s.name}" (goto) torna a "${target.name}" senza un'attesa nel mezzo: e' un ciclo stretto, ` +
      'si ripeterebbe senza mai fermarsi. Metti un "wait" da qualche parte nel ciclo, o punta altrove.'
    );
  }
  return target.id;
}

export function chain(steps) {
  const fuori = [];
  const piatto = (lista, genitore) => {
    lista.forEach((s, i) => {
      const successivo = lista[i + 1];
      if ((s.rami || s.percorsi || s.type === 'goto') && successivo) {
        throw new Error(s.type === 'goto'
          ? `il passo "${s.name}" e' un goto e non e' l'ultimo della sua catena: dopo di lui c'e' "${successivo.name}". ` +
            'Un goto salta altrove: cio\' che segue non verrebbe mai eseguito da li\'. Mettilo per ultimo, o togli cio\' che segue.'
          : `il passo "${s.name}" biforca e non e' l'ultimo della sua catena: dopo di lui c'e' "${successivo.name}". ` +
            'In GHL i rami non si richiudono, quindi il passo che segue non avrebbe da quale ramo arrivare: ' +
            'mettilo dentro un ramo.');
      }
      if (s.type === 'goto') {
        const parentKey = i > 0 ? lista[i - 1].id : (genitore ?? null);
        const targetNodeId = risolviGoto(s, fuori, parentKey);
        const { _gotoTo, attributes, ...step } = s;
        fuori.push({ ...step, attributes: { ...attributes, targetNodeId }, parentKey });
        return;
      }
      if (s.percorsi) {
        const { percorsi, ...step } = s;
        fuori.push({
          ...step,
          next: percorsi.map((p) => p.nodo.id),
          parentKey: i > 0 ? lista[i - 1].id : (genitore ?? null),
        });
        for (const p of percorsi) {
          const primo = (p.passi || [])[0];
          fuori.push({
            ...p.nodo,
            parentKey: s.id,
            parent: s.id,
            ...(primo ? { next: primo.id } : {}),
          });
          piatto(p.passi || [], p.nodo.id);
        }
        return;
      }
      if (s.rami) {
        const rami = s.rami.map((r) => ({ ...r, id: r.id ?? uid() }));
        fuori.push({
          id: s.id,
          type: 'router',
          cat: 'conditions',
          name: s.name,
          nodeType: 'condition-node',
          attributes: {
            version: 1,
            conditionName: s.nomeCondizione,
            operator: 'and',
            noneBranchName: s.nomeRamoNessuno,
            branches: rami.map((r) => ({
              id: r.id,
              name: r.nome,
              branchType: 'custom',
              operator: 'and',
              // `segmenti` lo prepara `A.ramifica`; il ripiego serve a chi costruisce
              // un albero a mano in un probe.
              segments: r.segmenti ?? [{ id: uid(), operator: 'and', conditions: r.condizioni || [] }],
            })),
          },
          next: rami.map((r) => r.id),
          // Lo stesso `parentKey` degli altri passi: il precedente della sua catena,
          // e il genitore solo se e' il primo. Scritto come `genitore ?? null`, un
          // nodo condizione in mezzo a una sequenza restava staccato da chi lo
          // precede — due radici in un documento solo, e il canvas disegna due isole.
          // Trovato dal nuovo `controllaCatena()` ad albero, non da una rilettura.
          parentKey: i > 0 ? lista[i - 1].id : (genitore ?? null),
        });
        for (const r of rami) {
          const primoFiglio = (r.passi || [])[0];
          fuori.push({
            id: r.id,
            type: 'router',
            cat: 'conditions',
            name: r.nome,
            nodeType: 'branch-yes',
            attributes: { routerBranch: true },
            parent: s.id,
            parentKey: s.id,
            sibling: rami.filter((x) => x.id !== r.id).map((x) => x.id),
            ...(primoFiglio ? { next: primoFiglio.id } : {}),
          });
          piatto(r.passi || [], r.id);
        }
        return;
      }
      fuori.push({
        ...s,
        ...(successivo ? { next: successivo.id } : {}),
        parentKey: i > 0 ? lista[i - 1].id : (genitore ?? null),
      });
    });
  };
  piatto(steps, null);
  // `order` e' posizionale sul documento intero, non per ramo: e' il campo che la
  // UI usa per disegnare, e numerarlo per ramo rimescolava il canvas.
  return assegnaStepIndex(lowerRouterControlFlow(fuori.map((s, i) => ({ ...s, order: i }))));
}

/**
 * I tipi che la UI numera con `stepIndex` (vKe nel bundle dell'editor, index.js): e'
 * il numero che compare come "#1" sul nodo e il pezzo di mezzo delle variabili fra
 * passi, `{{custom_code.1.output}}`, `{{math_operation.1.result}}`,
 * `{{ivr_gather.1.digits}}`. La UI numera anche le azioni marketplace
 * (`isMarketplaceAction`, o `workflowsActionType` con `showStepIndex`).
 */
export const TIPI_CON_STEP_INDEX = new Set([
  'google_sheets', 'datetime_formatter', 'number_formatter', 'custom_webhook', 'chatgpt',
  'workflow_ai_generate_image', 'ivr_gather', 'ivr_collect_voicemail', 'ivr_connect_call',
  'array_functions', 'text_formatter', 'math_operation', 'custom_code', 'ai_agent', 'task-notification',
]);

const numerato = (t) => TIPI_CON_STEP_INDEX.has(t.type)
  || t.isMarketplaceAction === true
  || Boolean(t.workflowsActionType && t.showStepIndex);

/**
 * Assegna `stepIndex` come la UI: un contatore per tipo che parte da 1, nell'ordine
 * del documento (quello di `order`, che scende nei rami dopo il loro nodo). La UI
 * incrementa `meta.stepIndexCounter[tipo]` a ogni nodo aggiunto (bKe) e, al
 * caricamento, lo ricalcola come massimo per tipo sui template (Vt): quindi conta solo
 * che i numeri siano unici per tipo. Uno `stepIndex` gia' presente si tiene, e i nuovi
 * partono dal massimo. Ask AI salva gli stessi numeri e `meta: null`; noi uguale.
 */
export function assegnaStepIndex(templates) {
  const massimo = new Map();
  for (const t of templates) {
    if (numerato(t) && typeof t.stepIndex === 'number') massimo.set(t.type, Math.max(massimo.get(t.type) ?? 0, t.stepIndex));
  }
  return templates.map((t) => {
    if (!numerato(t) || typeof t.stepIndex === 'number') return t;
    const n = (massimo.get(t.type) ?? 0) + 1;
    massimo.set(t.type, n);
    return { ...t, stepIndex: n };
  });
}

/**
 * Marca degli errori di `controllaCatena` nel compilatore. Un grafo rotto viene da `chain()`,
 * non dallo spec: l'autore non deve riceverlo da correggere.
 */
export const DIFETTO_CATENA = '[difetto del compilatore: grafo]';

export function controllaCatena(templates) {
  const problemi = routerControlFlowProblems(templates);
  if (!templates.length) return problemi;

  const perId = new Map();
  for (const s of templates) {
    if (perId.has(s.id)) problemi.push(`due step con lo stesso id "${s.id}" ("${perId.get(s.id).name}" e "${s.name}")`);
    perId.set(s.id, s);
  }

  const figli = (s) => (Array.isArray(s.next) ? s.next : s.next ? [s.next] : []);

  templates.forEach((s, i) => {
    if (s.order !== i) problemi.push(`step ${i} ("${s.name}"): order ${s.order} invece di ${i}`);

    for (const idFiglio of figli(s)) {
      const f = perId.get(idFiglio);
      if (!f) { problemi.push(`step ${i} ("${s.name}"): next punta a "${idFiglio}", che non e' nel workflow`); continue; }
      if (f.parentKey !== s.id) {
        problemi.push(`il legame fra "${s.name}" e "${f.name}" e' rotto in un verso: next lo nomina, ma il suo parentKey e' "${f.parentKey}"`);
      }
    }

    if (s.nodeType === 'condition-node') {
      const rami = (s.attributes?.branches || []).map((b) => b.id);
      // Binary V2 has one predicate and an explicit, predicate-free no branch.
      if (s.type === 'if_else' && Array.isArray(s.next)) rami.push(s.next[1]);
      if (!Array.isArray(s.next)) {
        problemi.push(`nodo condizione "${s.name}": next e' ${JSON.stringify(s.next)}, deve essere l'array degli id dei rami`);
      } else if (JSON.stringify([...s.next].sort()) !== JSON.stringify([...rami].sort())) {
        problemi.push(`nodo condizione "${s.name}": next ${JSON.stringify(s.next)} non combacia con attributes.branches ${JSON.stringify(rami)}`);
      }
      for (const b of s.attributes?.branches || []) {
        if (!b.segments?.[0]?.conditions?.length) {
          problemi.push(`nodo condizione "${s.name}": il ramo "${b.name}" non ha condizioni, quindi manda tutti da una parte`);
        }
      }
    }

    if (s.nodeType === 'branch-yes' || s.nodeType === 'branch-no') {
      if (s.type !== 'if_else' && !s.attributes?.routerBranch) problemi.push(`nodo ramo "${s.name}": manca attributes.routerBranch`);
      if (s.parent !== s.parentKey) problemi.push(`nodo ramo "${s.name}": parent "${s.parent}" e parentKey "${s.parentKey}" non coincidono`);
      const padre = perId.get(s.parentKey);
      if (padre && padre.nodeType !== 'condition-node') {
        problemi.push(`nodo ramo "${s.name}": pende da "${padre.name}", che non e' un nodo condizione`);
      }
    }
  });

  const radici = templates.filter((s) => !s.parentKey);
  if (radici.length !== 1) {
    problemi.push(`${radici.length} step senza parentKey (${radici.map((s) => `"${s.name}"`).join(', ')}): la radice deve essere una sola`);
  }
  if (radici.length === 1) {
    const visti = new Set();
    const coda = [radici[0].id];
    while (coda.length) {
      const id = coda.pop();
      if (visti.has(id)) continue;
      visti.add(id);
      const s = perId.get(id);
      if (s) coda.push(...figli(s));
    }
    for (const s of templates) {
      if (!visti.has(s.id)) {
        problemi.push(`step "${s.name}" non e' raggiungibile dalla radice: sta nel documento e non verra' mai eseguito`);
      }
    }
  }

  return problemi;
}
