// Cosa e' cambiato sul CRM dopo la consegna, in sola lettura: ogni chiamata e' una GET.
//
// Ad Harbor Bistro (09/12/2026), dopo la consegna, 21 workflow erano stati modificati
// dall'editor e 7 cancellati senza che nessuno se ne accorgesse; il campo «Non risposto»
// era passato da "Si'" a 1/2/3 con il router di "02.1" che cercava ancora "Si'"; le
// notifiche assegnate in via provvisoria all'utente di servizio non erano mai passate alla
// persona vera, creata dopo. Questo controllo confronta la ricevuta di apply con cio' che
// il server ha adesso, e non corregge niente: la correzione e' una ri-run o una persona.
import { fotoDa } from '../ghl/wf.mjs';
import { leggiDocumento, leggiListaWorkflow, leggiTrigger, workflowCancellatoCon } from '../ghl/letture-workflow.mjs';
import { RECIPIENT_OUTCOMES, resolveRecipient } from '../compile/recipient-resolver.mjs';

/** Le condizioni dei rami (router) e delle attese, come le salva la UI. */
export function condizioniDi(templates = []) {
  const righe = [];
  for (const t of templates) {
    for (const b of [...(t?.attributes?.branches ?? []), ...(t?.attributes?.condition?.branches ?? [])]) {
      for (const s of b?.segments ?? []) {
        for (const c of s?.conditions ?? []) righe.push({ passo: t.name, ramo: b.name, condizione: c });
      }
    }
  }
  return righe;
}

// Gli operatori che confrontano un valore con le opzioni del campo: gli stessi che il
// compilatore controlla in `src/compile/azioni/opportunita.mjs` (== / != a scelta singola,
// index-of-* a scelta multipla).
const CONFRONTA_VALORE = new Set(['==', '!=', 'index-of-true', 'index-of-false']);

function valoriFuoriOpzioni(nome, templates, campi) {
  const perId = new Map(campi.map((campo) => [campo.id, campo]));
  return condizioniDi(templates).flatMap(({ passo, ramo, condizione: c }) => {
    const id = String(c?.conditionSubType ?? '').replace(/^custom_fields\./, '');
    const campo = perId.get(id);
    const opzioni = campo?.options || campo?.picklistOptions || [];
    if (!campo || !opzioni.length || !CONFRONTA_VALORE.has(c.conditionOperator)) return [];
    const fuori = [].concat(c.conditionValue ?? []).filter((valore) => !opzioni.includes(valore));
    return fuori.map((valore) => ({ workflow: nome, passo, ramo, campo: campo.name, campoId: campo.id, valore, opzioni }));
  });
}

async function statoDelWorkflow(chiama, location, nome, ricordo, riga) {
  const base = { nome, id: ricordo.id };
  if (!riga) {
    // Assente dalla lista: lo dice solo la GET del documento (404 o deleted), come per la cancellazione.
    return (await workflowCancellatoCon(chiama, location, ricordo.id))
      ? { ...base, stato: 'cancellato' }
      : { ...base, stato: 'non_letto', perche: 'assente dalla lista, ma il documento esiste' };
  }
  const [wf, triggers] = await Promise.all([leggiDocumento(chiama, location, ricordo.id), leggiTrigger(chiama, location, ricordo.id)]);
  // Lo stato di pubblicazione sta nella lista, non nel documento (AGENTS.md regola 8).
  const foto = fotoDa(ricordo.id, wf, triggers, riga.status ?? undefined);
  const templates = wf?.workflowData?.templates;
  const letto = { ...base, version: { consegna: ricordo.version, letta: foto.version }, templates };
  if (!foto.impronta) return { ...letto, stato: 'non_letto', perche: 'step non leggibili' };
  // Le ricevute da questa PR in poi portano l'impronta di contenuto, che non conta un salvataggio
  // a vuoto dall'editor; le piu' vecchie hanno solo l'impronta del cancello della ri-run.
  const contenuto = ricordo.improntaContenuto ? foto.improntaContenuto !== ricordo.improntaContenuto : foto.impronta !== ricordo.impronta;
  const diverso = contenuto || riga.name !== nome;
  const rinominato = riga.name !== nome ? { nomeLetto: riga.name } : {};
  // La ri-run confronta `impronta`, non quella di contenuto: un salvataggio a vuoto la ferma comunque.
  const riscrivibile = foto.impronta === ricordo.impronta && riga.name === nome && riga.status !== 'published';
  if (riga.status === 'published') return { ...letto, ...rinominato, stato: 'pubblicato', modificato: diverso, riscrivibile };
  return { ...letto, ...rinominato, stato: diverso ? 'modificato' : 'uguale', riscrivibile };
}

function destinatario(entry, { inventario, location, userMap, policy, nomiSpec }) {
  const indice = Number(String(entry.path ?? '').match(/^\/workflows\/(\d+)\//)?.[1]);
  const intento = entry.requestedIntent ?? entry.intent;
  const servizio = entry.selected?.userId ?? null;
  const r = resolveRecipient(intento, inventario, {
    locationId: location, userMap, policy, roleAliases: inventario.roleAliases || policy.roleAliases || {},
  });
  const scelto = [RECIPIENT_OUTCOMES.ACCEPTED, RECIPIENT_OUTCOMES.WARNING].includes(r.outcome) ? r.selected : null;
  const persona = scelto?.userId && scelto.userId !== servizio ? { userId: scelto.userId, name: scelto.name ?? null } : null;
  return {
    percorso: entry.path,
    workflow: Number.isInteger(indice) ? nomiSpec[indice] ?? null : null,
    richiesto: intento?.name || intento?.email || intento?.role || intento?.userId || '(non indicato)',
    stato: persona ? 'risolvibile' : 'non_risolto',
    ...(persona ? { persona } : { codice: r.code ?? null }),
  };
}

/**
 * @param {object} p
 * @param {(method: string, path: string, options?: object) => Promise<any>} p.chiama  trasporto con la firma di ghl(); qui solo GET
 * @param {string[]} p.attesi        i nomi dei workflow della run (manifest.expectedWorkflowNames)
 * @param {Map<string, {id: string, impronta: string, version: number}>} p.ricordi  ricevuta di apply (memoriaPrecedente)
 * @param {{customFields: object[], users: object[]}} p.inventario  l'inventario letto adesso
 * @param {{entries: object[], policy?: object}|null} p.risoluzioni  recipient-resolution.run-<RUN>.json
 */
export async function controllaConsegna({ chiama, location, attesi, ricordi, inventario, risoluzioni = null, userMap = {}, policy = {}, nomiSpec = [] }) {
  const righe = await leggiListaWorkflow(chiama, location, { allowDuplicateNames: true, allowIncomplete: true });
  const perId = new Map(righe.map((riga) => [riga.id, riga]));
  const workflow = [];
  const condizioni = [];
  for (const nome of attesi) {
    const ricordo = ricordi.get(nome);
    if (!ricordo) { workflow.push({ nome, stato: 'senza_ricevuta' }); continue; }
    let letto;
    try {
      letto = await statoDelWorkflow(chiama, location, nome, ricordo, perId.get(ricordo.id));
    } catch (error) {
      letto = { nome, id: ricordo.id, stato: 'non_letto', perche: String(error?.message || error) };
    }
    const { templates, ...riga } = letto;
    if (Array.isArray(templates)) condizioni.push(...valoriFuoriOpzioni(nome, templates, inventario.customFields || []));
    workflow.push(riga);
  }
  const destinatari = (risoluzioni?.entries || [])
    .filter((entry) => entry?.code === 'service_assignee_fallback' || entry?.serviceFallback === true)
    .map((entry) => destinatario(entry, { inventario, location, userMap, policy, nomiSpec }));
  return { workflow, condizioni, destinatari };
}

const CAMBIATO = new Set(['modificato', 'cancellato', 'pubblicato']);

/** 0 tutto uguale, 1 qualcosa e' cambiato, 2 niente di cambiato ma la lettura e' incompleta. */
export function codiceUscita({ workflow, condizioni, destinatari }) {
  if (workflow.some((w) => CAMBIATO.has(w.stato)) || condizioni.length || destinatari.some((d) => d.stato === 'risolvibile')) return 1;
  if (workflow.some((w) => w.stato === 'non_letto') || !workflow.some((w) => w.stato !== 'senza_ricevuta')) return 2;
  return 0;
}

export function refertoMarkdown(referto, { client = '<slug>', run = '<RUN>', spec = 'specs/<file>.json', lettoIl = new Date().toISOString() } = {}) {
  const { workflow, condizioni, destinatari } = referto;
  const esito = ['tutto uguale alla consegna', 'qualcosa e\' cambiato dopo la consegna', 'lettura incompleta'][codiceUscita(referto)];
  const conta = (stato) => workflow.filter((w) => w.stato === stato).length;
  const out = [`# Controllo della consegna: ${client}, run ${run}`, '',
    `Letto dal server il ${lettoIl}, in sola lettura. Esito: **${esito}**.`, '',
    `Workflow: ${['uguale', 'modificato', 'cancellato', 'pubblicato', 'non_letto', 'senza_ricevuta'].map((s) => `${s} ${conta(s)}`).join(', ')}.`, ''];
  const diversi = workflow.filter((w) => w.stato !== 'uguale');
  if (diversi.length) {
    out.push('## Workflow diversi dalla consegna', '',
      '«modificato» vuol dire contenuto diverso da quello della ricevuta. Un salvataggio dall\'editor senza modifiche non conta ' +
      '(ricalcola ordine e rami e aggiunge campi di default, cattura del 09/12/2026), ma solo per le ricevute che portano l\'impronta di contenuto: ' +
      'su una ricevuta piu\' vecchia anche quel salvataggio risulta modificato. Va aperto e guardato.', '',
      '| workflow | stato | dettaglio |', '|---|---|---|');
    for (const w of diversi) {
      const dettaglio = [w.nomeLetto && `rinominato in "${w.nomeLetto}"`, w.stato === 'pubblicato' && (w.modificato ? 'modificato dopo la consegna' : 'contenuto come alla consegna'),
        w.version && w.version.consegna !== w.version.letta && `version ${w.version.consegna} → ${w.version.letta}`,
        w.stato === 'senza_ricevuta' && 'nessuna ricevuta di apply: non consegnato da questa run', w.perche].filter(Boolean).join('; ');
      out.push(`| ${w.nome} | ${w.stato} | ${dettaglio} |`);
    }
    out.push('');
  }
  if (condizioni.length) {
    out.push('## Condizioni su valori che il campo non ha piu\'', '', 'Il ramo non scatta mai finche\' la condizione cerca un valore che il campo non offre.', '',
      '| workflow | passo | ramo | campo | valore cercato | opzioni del campo adesso |', '|---|---|---|---|---|---|');
    for (const c of condizioni) out.push(`| ${c.workflow} | ${c.passo} | ${c.ramo ?? ''} | ${c.campo} | ${JSON.stringify(c.valore)} | ${c.opzioni.map((o) => JSON.stringify(o)).join(', ')} |`);
    out.push('');
  }
  if (destinatari.length) {
    out.push('## Destinatari provvisori (utente di servizio)', '', '| workflow | percorso | persona richiesta | adesso |', '|---|---|---|---|');
    for (const d of destinatari) out.push(`| ${d.workflow ?? ''} | ${d.percorso} | ${d.richiesto} | ${d.stato === 'risolvibile' ? `si' risolve: ${d.persona.name ?? d.persona.userId}` : `ancora non risolta (${d.codice ?? 'senza codice'})`} |`);
    out.push('');
    if (destinatari.some((d) => d.stato === 'risolvibile')) {
      out.push(`Per spostare le notifiche sulla persona: \`node bin/ghl.mjs implement --client ${client} --spec ${spec} --apply\`. ` +
        'La ri-run ricalcola i destinatari provvisori nei workflow non toccati; il cancello della ri-run lascia intatti quelli modificati o pubblicati, che restano da sistemare a mano.', '');
      const fermi = workflow.filter((w) => w.riscrivibile === false).map((w) => w.nome);
      if (fermi.length) out.push(`La ri-run non riscrive (salvati o pubblicati dopo la consegna, anche senza modifiche): ${fermi.join(', ')}.`, '');
    }
  }
  return out.join('\n');
}
