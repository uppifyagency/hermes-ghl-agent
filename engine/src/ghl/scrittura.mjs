// La sequenza di una scrittura di workflow: letture di guardia, regola del draft, scrittura,
// registrazione del creato. Il trasporto, l'identita' e il permesso li mette muta() in
// client.mjs; i test che sostituiscono il client la riusano invece di imitarla.
import { assertWorkflowId, classificaScrittura, regolaDraft } from './guard.mjs';
import { leggiAlberoWorkflow, leggiDocumento, leggiListaWorkflow, leggiTrigger } from './letture-workflow.mjs';

/*
 * Il workflow che un tentativo ha creato. Lo registra solo questa porta, dopo il POST
 * che l'ha creato, e lo dimentica dopo il DELETE che lo cancella; fuori si legge
 * soltanto. Un oggetto con un id dentro non vale come prova.
 */
const CREATI = new WeakMap();
export const nuovoTentativo = () => Object.freeze({});
export const idCreatoDa = (tentativo) => (tentativo && typeof tentativo === 'object' ? CREATI.get(tentativo) ?? null : null);
export const creatoDa = (tentativo, id) => Boolean(id) && idCreatoDa(tentativo) === id;
// La prova `builder` la chiedono solo la rinomina e la riparazione della lane Ask AI e il
// validate di golden; una richiesta senza questa chiave non la ottiene.
export const PROVA_BUILDER = Symbol('prova builder');
// La prova `reset-autorizzato` la chiede solo `deleteWorkflowReset`, e la porta la concede
// solo con `resetAllowed` in locations.allow.json.
export const PROVA_RESET = Symbol('prova reset');

// La lista e' a consistenza differita: un workflow appena generato dal builder puo'
// mancarvi per qualche secondo. Chi lo sa chiede `attendiLista`: si rilegge, con un
// limite, e solo la lista dice draft. E' solo un'attesa, non una prova.
const RILETTURE_LISTA = 3;
const ATTESA_LISTA_MS = 1000;

/*
 * La prova la calcola la porta: `creato` se il tentativo ha fatto il POST di questo id.
 * Tre richieste del chiamante ALLARGANO la regola su celle precise di `REGOLA_DRAFT`, e
 * ognuna vale solo per la sua operazione: `soloGuscioVuoto` cancella un guscio vuoto
 * mai pubblicato o senza stato, `riservaDelLedger` nomina una riserva che il ledger ha
 * gia' provato nostra se e' un guscio vuoto, `PROVA_BUILDER` valida o salva il documento di
 * un workflow del builder mai pubblicato senza trigger attivi. Su ogni altra cella bloccano come
 * `nessuna`, o di piu'.
 */
const provaDi = (richiesta, workflowId) => (richiesta[PROVA_RESET] === true ? 'reset-autorizzato'
  : richiesta.soloGuscioVuoto ? 'guscio-da-cancellare'
  : creatoDa(richiesta.tentativo, workflowId) ? 'creato'
    : richiesta.riservaDelLedger ? 'riserva'
      : richiesta[PROVA_BUILDER] === true ? 'builder' : 'nessuna');

// La lista con righe senza nome vale per chi ha una prova sua: chi crea, il creato, la
// riserva e il guscio da cancellare.
const LISTA_INCOMPLETA = new Set(['creato', 'riserva', 'guscio-da-cancellare', 'reset-autorizzato']);

/**
 * Membership, lista, documento e trigger di un workflow esistente partono in una sola
 * attesa. Poi la regola del draft (`regolaDraft`, una tabella), la `verifica` del
 * chiamante e il `corpo`, che
 * riceve l'osservazione fresca: la version viene dal documento letto qui.
 */
async function preparaScrittura(richiesta, { leggiIdentita, chiama, location, bozzaIgnota = false, resetAmmesso = false }) {
  const { metodo, path, attendiLista = false, verifica, corpo } = richiesta;
  const bersaglio = classificaScrittura(metodo, path);
  if (!bersaglio) throw new Error(`muta() scrive solo workflow: ${metodo} ${path}`);
  if (bersaglio.workflowId && richiesta.workflowId && bersaglio.workflowId !== richiesta.workflowId) {
    throw new Error(`muta(): il path scrive il workflow ${bersaglio.workflowId}, non ${richiesta.workflowId}: scrittura bloccata`);
  }
  const workflowId = bersaglio.workflowId ?? richiesta.workflowId ?? null;
  const conId = bersaglio.tipo !== 'crea';
  if (conId) assertWorkflowId(workflowId);
  if (richiesta.cartellaDaCancellare !== undefined) {
    const folder = richiesta.cartellaDaCancellare;
    if (metodo !== 'DELETE' || bersaglio.tipo !== 'workflow' || bersaglio.operazione !== 'cancella' || corpo !== undefined) {
      throw new Error('cartellaDaCancellare ammette solo DELETE della cartella senza corpo');
    }
    if (!folder || folder.id !== workflowId || typeof folder.name !== 'string' || !folder.name.trim()) {
      throw new Error('cartellaDaCancellare richiede id uguale al path e nome esplicito');
    }
    const [, righe] = await Promise.all([leggiIdentita(), leggiAlberoWorkflow(chiama, location)]);
    const riga = righe.find(row => row.id === workflowId);
    if (riga?.type !== 'directory' || riga.name !== folder.name) throw new Error(`cartella ${workflowId}: tipo o nome live diverso, cancellazione bloccata`);
    if (righe.some(row => row.parentId === workflowId)) throw new Error(`cartella ${workflowId} non vuota: cancellazione bloccata`);
    verifica?.({ righe, riga });
    return { oss: { righe, riga }, body: undefined, bersaglio };
  }
  const { tentativo } = richiesta;
  if (!conId && tentativo !== undefined && (typeof tentativo !== 'object' || !Object.isFrozen(tentativo))) throw new Error('tentativo non valido: usa nuovoTentativo()');
  if (!conId && idCreatoDa(tentativo)) throw new Error(`tentativo gia' usato per creare ${idCreatoDa(tentativo)}: un secondo POST vuole un tentativo nuovo`);
  const prova = conId ? provaDi(richiesta, workflowId) : null;
  if (prova === 'reset-autorizzato' && !resetAmmesso) {
    throw new Error(`RESET BLOCCATO su location ${location}: serve resetAllowed=true ratificato a mano in locations.allow.json`);
  }
  const doc = () => leggiDocumento(chiama, location, workflowId);
  const trigger = () => leggiTrigger(chiama, location, workflowId);
  const lista = () => leggiListaWorkflow(chiama, location, { allowDuplicateNames: true,
    allowIncomplete: bersaglio.tipo === 'crea' || LISTA_INCOMPLETA.has(prova) });
  // La lista non prova l'assenza di pubblicazione o trigger attivi. Ogni mutazione
  // di un workflow esistente rilegge entrambe le fonti, anche senza flag del caller.
  const leggiDoc = conId;
  const leggiTrig = conId;
  const [, righe, letto, triggerLetti] = await Promise.all([
    leggiIdentita(),
    lista(),
    leggiDoc ? doc() : undefined,
    leggiTrig ? trigger() : undefined,
  ]);
  let oss = { righe, doc: letto, trigger: triggerLetti };
  const presente = () => oss.righe.some((r) => r.id === workflowId);
  if (conId && attendiLista && !presente()) {
    for (let i = 0; i < RILETTURE_LISTA && !presente(); i++) {
      await new Promise((fatto) => setTimeout(fatto, ATTESA_LISTA_MS));
      oss.righe = await lista();
    }
    if (presente()) {
      const [d, t] = await Promise.all([leggiDoc ? doc() : undefined, leggiTrig ? trigger() : undefined]);
      oss = { ...oss, doc: d, trigger: t };
    }
  }
  oss.riga = oss.righe.find((r) => r.id === workflowId) ?? null;
  if (conId) {
    const regola = () => regolaDraft({ workflowId, prova, operazione: bersaglio.operazione, righe: oss.righe, doc: oss.doc, trigger: oss.trigger,
      locationId: location, bozzaIgnota });
    let esito = regola();
    if (esito.esito === 'serve-evidenza') {
      const [d, t] = await Promise.all([oss.doc ?? doc(), oss.trigger ?? trigger()]);
      oss = { ...oss, doc: d, trigger: t };
      esito = regola();
    }
    if (esito.esito !== 'draft') throw new Error(esito.perche);
  }
  if (bersaglio.triggerId && !oss.trigger.some((t) => t?.id === bersaglio.triggerId)) {
    throw Object.assign(new Error(`trigger ${bersaglio.triggerId} non osservato sul workflow ${workflowId}: non lo cancello`),
      { triggerNonOsservato: bersaglio.triggerId });
  }
  verifica?.(oss);
  const body = corpo ? corpo(oss) : undefined;
  if (bersaglio.tipo === 'trigger' && !bersaglio.triggerId
    && (body?.workflowId !== workflowId || (body.actions || []).some((a) => a?.workflow_id !== undefined && a.workflow_id !== workflowId))) {
    throw new Error(`trigger nuovo legato a ${body?.workflowId ?? '(nessun workflow)'}, non al workflow ${workflowId} controllato: scrittura bloccata`);
  }
  return { oss, body, bersaglio };
}

const idDellaRisposta = (r) => r?.data?.id ?? r?.data?.workflow?.id ?? r?.id ?? r?.workflow?.id ?? null;

/**
 * La sequenza intera: `scrivi(body)` manda la richiesta. Un POST di creazione col
 * `tentativo` registra l'id creato; un DELETE riuscito del creato lo dimentica, con
 * qualunque prova sia passato.
 */
export async function eseguiScrittura(richiesta, { scrivi, ...porta }) {
  const { oss, body, bersaglio } = await preparaScrittura(richiesta, porta);
  const risposta = await scrivi(body);
  const riuscita = richiesta.raw ? risposta?.ok : true;
  const { tentativo } = richiesta;
  const creato = bersaglio.tipo === 'crea' && riuscita && tentativo ? idDellaRisposta(risposta) : null;
  if (creato) CREATI.set(tentativo, assertWorkflowId(creato));
  if (bersaglio.operazione === 'cancella' && riuscita && creatoDa(tentativo, bersaglio.workflowId)) CREATI.delete(tentativo);
  return { risposta, oss };
}
