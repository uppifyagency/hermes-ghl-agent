// Registro unico del contesto opportunita' portato dai trigger dello spec.
// Le forme e le prove sono descritte in knowledge/trigger/contesto-opportunita.md.
import { chain } from '../../ghl/wf-schema.mjs';

export const REGISTRO_CONTESTO_OPPORTUNITA = Object.freeze({
  pipeline_stage_entered: {
    portaOpportunita: true,
    prova: 'src/ghl/wf.mjs: T.pipelineStageEntered e knowledge/trigger/registro.md',
  },
  opportunity_created: {
    portaOpportunita: true,
    prova: 'knowledge/trigger/registro.md: trigger nella categoria Opportunita e pipeline',
  },
  opportunity_status_changed: {
    portaOpportunita: true,
    prova: 'knowledge/trigger/registro.md: trigger nella categoria Opportunita e pipeline',
  },
  opportunity_changed: {
    portaOpportunita: true,
    prova: 'HighLevel 155000000886 (Opportunity Changed) + 155000004753 (Update Opportunity); A.updateOpportunity in src/ghl/wf.mjs; knowledge/trigger/contesto-opportunita.md',
  },
  opportunity_decay: {
    portaOpportunita: true,
    prova: 'knowledge/trigger/registro.md: Stale Opportunities nella categoria Opportunita e pipeline',
  },
  appointment: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Appuntamenti' },
  customer_appointment: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Appuntamenti' },
  tag_added: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Contatto' },
  form_submitted: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Moduli e sondaggi' },
  contact_created: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Contatto' },
  contact_changed: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Contatto' },
  payment_received: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Pagamenti e commercio' },
  reputation_review_received: { portaOpportunita: null, prova: 'Candidato oak-street-bakery/AI-bisR: review.rating riletto, contesto opportunita non provato' },
  invoice: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Pagamenti e commercio' },
  birthday_reminder: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Contatto' },
  custom_date_reminder: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Altri' },
  scheduler_trigger: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Altri' },
  task_added: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Attivita e note' },
  task_due_date_reminder: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Attivita e note' },
  customer_reply: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Comunicazione' },
  trigger_link: { portaOpportunita: false, prova: 'src/compile/trigger/base.mjs: click su link, senza associazione a una pratica' },
  mailgun_email_event: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Comunicazione' },
  inbound_webhook: { portaOpportunita: false, prova: 'knowledge/trigger/registro.md: categoria Altri' },
  manual: { portaOpportunita: false, prova: 'manuale: nessun oggetto CRM portato dal trigger' },
  appointment_status: { portaOpportunita: false, prova: 'trigger non governato, mantenuto per errore esplicito' },
});

export function triggerPortaOpportunita(kind) {
  // null distingue l'associazione ignota dall'assenza gia' classificata (false).
  return REGISTRO_CONTESTO_OPPORTUNITA[kind ?? 'manual']?.portaOpportunita ?? null;
}

const UPDATE = 'update_opportunity';
const CREA_OPPORTUNITA = new Set(['create_opportunity', 'internal_create_opportunity']);

function ramoConPassi(branch, steps) {
  return { ...branch, steps };
}

/**
 * Segna il find che il compilatore inserisce da se': la voce find_opportunity lo riconosce
 * per l'errore senza pipeline e per la riga di checklist. Un simbolo, perche' uno spec
 * JSON non lo puo' scrivere.
 */
export const FIND_IMPLICITO = Symbol('findImplicito');

/**
 * Conserva il fallback legacy solo per il contesto classificato assente (false).
 * Un'associazione ignota (null) resta al controllo strutturale, senza latest.
 * L'uscita found mantiene update e seguito; not_found il seguito senza update.
 * Il find inserito cerca solo pratiche aperte nella pipeline dell'update.
 */
export function inserisciFindPrimaDegliUpdate(steps, { opportunita = false } = {}) {
  if (!Array.isArray(steps)) return steps;
  const out = [];
  let contesto = opportunita;

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];

    if (step?.type === 'find_opportunity') {
      const branches = Array.isArray(step.branches)
        ? step.branches.map((branch) => ramoConPassi(
          branch,
          inserisciFindPrimaDegliUpdate(branch.steps, {
            // Un Find esplicito puo' sostituire la pratica del trigger. Se non la
            // trova, non scegliere un'altra pratica con un latest implicito.
            opportunita: branch.when === 'found' ? true : contesto === false ? false : null,
          }),
        ))
        : step.branches;
      out.push({ ...step, branches });
      contesto = false;
      continue;
    }

    if (step?.type === 'if_else') {
      const branches = Array.isArray(step.branches)
        ? step.branches.map((branch) => ramoConPassi(
          branch,
          inserisciFindPrimaDegliUpdate(branch.steps, { opportunita: contesto }),
        ))
        : step.branches;
      out.push({ ...step, branches });
      continue;
    }

    if (step?.type === UPDATE && contesto === false) {
      const seguito = steps.slice(index + 1);
      const nomeUpdate = step.name || 'aggiornamento opportunita';
      const find = {
        type: 'find_opportunity',
        name: `Trova opportunita per ${nomeUpdate}`,
        ...(step.pipeline !== undefined ? { pipeline: step.pipeline, status: 'open' } : {}),
        [FIND_IMPLICITO]: step,
        branches: [
          {
            when: 'found',
            steps: inserisciFindPrimaDegliUpdate([step, ...seguito], { opportunita: true }),
          },
          {
            when: 'not_found',
            steps: inserisciFindPrimaDegliUpdate(seguito, { opportunita: false }),
          },
        ],
      };
      out.push(find);
      return out;
    }

    out.push(step);
    // Il contratto di Update seleziona il record del Find o del trigger, non quello
    // di Create. Non ritrovare la pratica appena creata con un latest implicito.
    if (CREA_OPPORTUNITA.has(step?.type) && contesto !== true) contesto = null;
  }

  return out;
}

function isFoundPath(path) {
  return path?.nodo?.name === 'Opportunity Found'
    || path?.nodo?.meta?.__branchKey__ === 'predefined_Opportunity Found';
}

/**
 * I nodi dei `tipi` raggiunti senza una pratica in contesto, sul grafo dei template: la pratica
 * la porta il trigger (`contestoIniziale`) o il ramo "Opportunity Found" di un Find. Vale anche
 * per una rilettura del server (src/askai/sostanza.mjs). Il compilatore guarda solo l'update.
 */
export function passiSenzaPratica(templates, contestoIniziale, tipi = new Set(['internal_update_opportunity'])) {
  const senzaContesto = new Set();
  if (!templates.length) return senzaContesto;
  const perId = new Map(templates.map((t) => [t.id, t]));
  const visitati = new Map();
  const coda = [];
  const accoda = (id, presente) => {
    const stato = presente ? 2 : 1;
    if (!perId.has(id) || ((visitati.get(id) || 0) & stato)) return;
    visitati.set(id, (visitati.get(id) || 0) | stato);
    coda.push([id, presente]);
  };
  accoda(templates[0].id, contestoIniziale === true);
  // Al massimo due stati per nodo, anche con goto ciclici. parentKey e sibling
  // descrivono il canvas: non sono archi di esecuzione e non concedono contesto.
  for (let i = 0; i < coda.length; i += 1) {
    const [id, presente] = coda[i];
    const nodo = perId.get(id);
    if (tipi.has(nodo.type) && !presente) senzaContesto.add(id);
    const successivi = nodo.type === 'goto'
      ? [nodo.attributes?.targetNodeId]
      : [].concat(nodo.next ?? []);
    for (const prossimo of successivi) {
      // Solo l'esecuzione del Find seleziona (o perde) la pratica. Un salto al
      // nodo transition found, o a un suo discendente, conserva lo stato entrante.
      accoda(prossimo, nodo.type === 'find_opportunity'
        ? isFoundPath({ nodo: perId.get(prossimo) })
        : presente);
    }
  }
  return senzaContesto;
}

/**
 * Controllo strutturale e di tutti i percorsi entranti nel grafo risolto.
 * Verifica i template risolti senza modificare gli step o il grafo.
 * Vale per entrambi gli update dello spec, che emettono lo stesso tipo interno.
 */
export function erroriContestoOpportunita(steps, { triggerKind = null, templates = chain(steps) } = {}) {
  const errori = [];
  const senzaContesto = passiSenzaPratica(templates, triggerPortaOpportunita(triggerKind));
  const visita = (lista, contesto, percorso) => {
    let presente = contesto;
    for (const [index, step] of (lista || []).entries()) {
      const dove = `${percorso}[${index}]`;
      if (step?.type === 'find_opportunity' && Array.isArray(step.percorsi)) {
        for (const path of step.percorsi) {
          visita(path.passi, isFoundPath(path), `${dove}.${path.nodo?.name || 'ramo'}`);
        }
        presente = false;
        continue;
      }
      if (Array.isArray(step?.percorsi)) {
        for (const path of step.percorsi) {
          visita(path.passi, presente, `${dove}.${path.nodo?.name || 'ramo'}`);
        }
        continue;
      }
      if (step?.rami) {
        for (const ramo of step.rami) visita(ramo.passi, presente, `${dove}.${ramo.nome || 'ramo'}`);
        continue;
      }
      if (step?.type === 'internal_update_opportunity' && (!presente || senzaContesto.has(step.id))) {
        errori.push(`${dove}: internal_update_opportunity senza opportunita nel contesto ` +
          `(trigger ${triggerKind ?? 'manual'}): associazione alla pratica non provata. ` +
          'La creazione di un\'opportunita non prova la selezione per l\'update. ' +
          'Serve un contesto evento provato oppure un find_opportunity esplicito nel ramo found. ' +
          'Il find governato seleziona latest del contatto: non identifica la pratica esatta dell\'evento.' +
          (presente ? ' Un percorso next/goto entra qui senza selezione: il ramo found sintattico non prova l\'esecuzione del Find.' : ''));
      }
    }
  };
  visita(steps, triggerPortaOpportunita(triggerKind), 'steps');
  return errori;
}
