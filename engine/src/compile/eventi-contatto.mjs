/**
 * Un evento, un workflow che scrive al contatto (knowledge/spec-workflow.md).
 *
 * Ogni workflow sullo stesso trigger parte nello stesso istante: Manfrini AI1 aveva cinque
 * workflow sulla fase "Prima visita" e fino a sei messaggi insieme. `validateMessageExitPolicy`
 * guarda un workflow alla volta e non lo vede; questo controllo guarda gli spec interi.
 */
import { norm, testo } from './comune.mjs';
import { vociAzioni } from './registro.mjs';

const MESSAGGI_CONTATTO = new Set(vociAzioni()
  .filter((voce) => voce.messaggioAlContatto)
  .flatMap((voce) => [voce.spec, ...(voce.alias || [])]));
const ATTESE = new Set(['wait', 'wait_condition']);
// Nessun evento condiviso: manual parte da add_to_workflow, lo scheduler ha la sua lista, e ogni
// inbound_webhook riceve da GHL un URL suo, che lo spec non porta.
const SENZA_EVENTO = new Set(['manual', 'scheduler_trigger', 'inbound_webhook']);
const NON_FILTRI = new Set(['kind', 'name', 'note']);

const normalizza = (valore) => {
  if (typeof valore === 'string') return norm(valore).replace(/\s+/g, ' ');
  if (Array.isArray(valore)) return valore.map(normalizza).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (valore && typeof valore === 'object') {
    return Object.fromEntries(Object.keys(valore).sort().map((k) => [k, normalizza(valore[k])]));
  }
  return valore;
};

/**
 * `opportunity_changed` non conserva filtri: il campo che lo distingue sta nel primo router
 * della catena (un `if_else`, o un `wait_condition` dentro `find_opportunity`).
 */
function primaCondizione(passi = []) {
  for (const passo of Array.isArray(passi) ? passi : []) {
    if (passo?.type === 'if_else') {
      const ramo = passo.branches?.[0];
      // Le stesse condizioni in OR prendono altri contatti: la chiave lo distingue.
      return ramo?.match === 'any' ? { match: 'any', conditions: ramo.conditions } : ramo?.conditions ?? null;
    }
    if (passo?.type === 'wait_condition') {
      const { type: _t, name: _n, timeout: _o, branches: _b, allowEmptyExit: _a, ...condizione } = passo;
      return condizione;
    }
    if (Array.isArray(passo?.branches)) return primaCondizione(passo.branches[0]?.steps);
  }
  return null;
}

function chiaveTrigger(workflow) {
  const trigger = workflow.trigger || {};
  const filtri = Object.keys(trigger).filter((k) => !NON_FILTRI.has(k)).sort()
    .map((k) => [k, normalizza(trigger[k])]);
  if (trigger.kind === 'opportunity_changed' && !filtri.length) {
    filtri.push(['router', normalizza(primaCondizione(workflow.steps))]);
  }
  return [trigger.kind, ...filtri.map(([k, v]) => `${k}=${JSON.stringify(v)}`)].join(' ');
}

/**
 * Messaggi al contatto prima della prima attesa, sul percorso che ne manda di piu'. Un
 * aiutante avviato con `add_to_workflow` prima dell'attesa parte nello stesso istante, quindi
 * i suoi messaggi iniziali si sommano. Un passo con rami chiude la catena (preflightSpec).
 */
function messaggiT0(passi, perNome, visti) {
  let n = 0;
  for (const passo of Array.isArray(passi) ? passi : []) {
    if (ATTESE.has(passo?.type)) return n;
    if (MESSAGGI_CONTATTO.has(passo?.type)) n += 1;
    const aiutante = passo?.type === 'add_to_workflow' ? perNome.get(norm(passo.workflow)) : null;
    if (aiutante && !visti.has(aiutante)) n += messaggiT0(aiutante.steps, perNome, new Set([...visti, aiutante]));
    if (Array.isArray(passo?.branches)) {
      return n + Math.max(0, ...passo.branches.map((ramo) => messaggiT0(ramo?.steps, perNome, visti)));
    }
  }
  return n;
}

/** I trigger con due o piu' workflow, e per ognuno i messaggi che manda all'ingresso. */
export function gruppiStessoTrigger(spec) {
  const workflows = (Array.isArray(spec?.workflows) ? spec.workflows : []).filter((w) => w && typeof w === 'object');
  const perNome = new Map(workflows.map((w) => [norm(w.name), w]));
  const gruppi = new Map();
  for (const workflow of workflows) {
    if (!workflow.trigger?.kind || SENZA_EVENTO.has(workflow.trigger.kind)) continue;
    const chiave = chiaveTrigger(workflow);
    gruppi.set(chiave, [...(gruppi.get(chiave) || []), {
      nome: workflow.name,
      messaggiT0: messaggiT0(workflow.steps, perNome, new Set([workflow])),
      eventoSeparato: testo(workflow.evento_separato?.reason),
    }]);
  }
  return [...gruppi].filter(([, membri]) => membri.length > 1).map(([chiave, workflow]) => ({ chiave, workflow }));
}

export function erroriEventoContatto(spec) {
  return gruppiStessoTrigger(spec).flatMap(({ chiave, workflow }) => {
    const scrittori = workflow.filter((w) => w.messaggiT0 > 0 && !w.eventoSeparato);
    if (scrittori.length < 2) return [];
    const elenco = scrittori.map((w) => `"${w.nome}" ${w.messaggiT0}`).join(', ');
    return [`trigger ${chiave}: ${scrittori.length} workflow scrivono al contatto nello stesso istante (${elenco}). ` +
      'Un evento ha un solo workflow che scrive al contatto: sposta i messaggi nella catena del principale, ' +
      'o in un workflow manual avviato con add_to_workflow (knowledge/spec-workflow.md, "Un evento, un workflow"). ' +
      'Se la fonte chiede workflow separati, dichiaralo con "evento_separato": { "reason": "..." }.'];
  });
}
