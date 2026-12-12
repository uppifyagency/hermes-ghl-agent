import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'acorn';
import { ATTESE, BLOCCHI, osservaAttesa, uscitaDovuta, registraUscita, fuoriCoda, azionePiano } from '../src/turno/attese.mjs';
import { codiceAttesa } from '../src/turno/lifecycle.mjs';
import { planRecovery, beginCorrectiveAttempt, RECOVERY_WAIT_ACTIONS } from '../../engine/src/run/recovery.mjs';
import { preflightRecipients } from '../../engine/src/run/recipient-preflight.mjs';

const ROOT = join(import.meta.dirname, '..');
const source = (file) => readFileSync(join(ROOT, file), 'utf8');
const ORA = 60 * 60_000;

// Ogni ramo di attesa del piano, provato su un piano vero.
const spec = { run: 'R', workflows: [{ name: 'A' }] };
const manifest = { manifestId: 'm1', client: 'c1', run: 'R', specSha256: 's1', expectedWorkflowNames: ['[R] A'] };
const ours = { name: '[R] A', id: 'one', ok: true, nostro: true, impronta: 'content1', version: 3 };
const draft = { name: '[R] A', id: 'one', status: 'draft' };
const snapshot = { one: { id: 'one', status: 'draft', impronta: 'content1', version: 3 } };
function pianoEsausto(attempts) {
  const key = planRecovery({ spec, manifest }).decisions[0].key;
  let budget = {};
  for (let i = 0; i < attempts; i++) budget = beginCorrectiveAttempt(budget, key, { now: '2026-10-04T10:00:00Z' });
  return planRecovery({ spec, manifest, budget, now: Date.parse('2026-10-04T10:01:00Z') });
}
const PIANI = {
  semantic_blocked: planRecovery({spec,manifest,semanticExecution:{approved:[],decisionSha256:'scope-fixture',residuals:[]}}),
  protected: planRecovery({ spec, manifest, applied: [ours], live: [{ ...draft, status: 'published' }] }),
  access_blocked: planRecovery({ spec, manifest, applied: [ours], live: [draft], accessBlocked: true }),
  execution_cycle_unsafe: planRecovery({ spec: { run: 'R', workflows: [{ name: 'A', steps: [{ type: 'add_to_workflow', workflow: 'A' }] }] }, manifest }),
  compiler_not_applicable: planRecovery({ spec, manifest, applicableNames: new Set() }),
  ownership_unproved: planRecovery({ spec, manifest, applied: [], live: [draft] }),
  drift: planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: { one: { ...snapshot.one, impronta: 'manual' } } }),
  budget_exhausted: pianoEsausto(2),
  corrective_cooldown: pianoEsausto(1),
  // B1: riaperto dopo la consegna, il compilato sparito (cancellato o rinominato in review) non si ricrea.
  riaperto_senza_riscrittura: planRecovery({ spec, manifest, applied: [ours], live: [], riaperto: true }),
};
// La voce Ask AI non chiusa non e' un workflow del piano: la porta scripts/recover-client.mjs in `riserva`.
const PIANO_RISERVA = planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: snapshot,
  riserva: [{ name: '[R] R01 voce Ask AI', attesa: 'askai_non_chiusa', motivo: 'vuoto' }] });
// Una voce che nessuna ripresa ritenta, come un draft salvato con un requisito unsupported.
const PIANO_RISERVA_DA_COMPLETARE = planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: snapshot,
  riserva: [{ name: '[R] R01 voce Ask AI', attesa: 'askai_da_completare', id: 'r1', motivo: 'unsupported' }] });
const PIANO_RISERVA_IN_CORSO = planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: snapshot,
  riserva: [{ name: '[R] Ask AI lane', attesa: 'askai_in_corso', motivo: 'lane ancora viva' }] });
// La lane fermata dal tempo con la voce 2 mai tentata, come Harbor Cafe il 28/10/2026: la decisione sta nel piano.
const pianoLane = (ripresaAskAi) => {
  const planned = planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: snapshot,
    riserva: [{ name: '[R] R01 voce chiusa', attesa: null, id: 'r1' }, { name: '[R] R02 voce mai tentata', attesa: 'askai_non_chiusa', motivo: 'non tentato' }] });
  return { ...planned, ripresaAskAi };
};

test('ogni ramo di attesa del piano di recovery produce un codice con una riga in ATTESE', () => {
  for (const [atteso, piano] of Object.entries(PIANI)) {
    assert.deepEqual(piano.blocked.map((d) => d.attesa), [atteso], atteso);
    assert.ok(ATTESE[atteso], `ATTESE senza riga per ${atteso}`);
  }
});

test('un ramo di attesa nuovo nel piano senza fixture qui fa fallire il test', () => {
  const codici = [...source('../engine/src/run/recovery.mjs').matchAll(/action = '(\w+)'; errorCode = '(\w+)'/g)]
    .filter(([, action]) => RECOVERY_WAIT_ACTIONS.includes(action)).map(([, , code]) => code);
  assert.ok(codici.length >= 5, 'la scansione di recovery.mjs non trova piu i rami: aggiorna la regex');
  for (const code of codici) assert.ok(PIANI[code], `ramo ${code} di recovery.mjs senza fixture in PIANI`);
});

// Ogni stato non terminale di completionStatus, e ogni sotto-caso di 'blocked'.
const base = { slug: 'c1', run: 'R', intake: { locationId: 'L', markdownSha256: 'm', sourceSha256: 's' }, fasi: {} };
const consegnato = { ...base, reviewFileId: 'f1', esito: { pulito: true }, fasi: { apply: {}, slack: { status: 'sent' }, consegna: { sha256: 'x' }, drive03: {} },
  slackDelivery: { recipient: { id: 'U1' }, messages: { channel: { status: 'sent', ts: '1.1' }, dm: { status: 'sent', ts: '1.2' } } } };
const CLIENTI = {
  notification_pending: [{ ...consegnato, fasi: { ...consegnato.fasi, slack: { status: 'partial' } } }],
  awaiting_recipient: [{ ...consegnato, fasi: { ...consegnato.fasi, slack: { status: 'partial' } }, slackDelivery: {} }],
  delivery_pending: [{ ...consegnato, fasi: { ...consegnato.fasi, consegna: {} } }],
  human_handoff: [{ ...consegnato, humanHandoff: { type: 'human-partial-handoff', status: 'accepted', binding: { client: 'altro' } } }],
  source_changed: [{ ...base, fasi: { apply: {} }, recovery: { attempts: 1, sourceChanged: true } }],
  access_blocked: [{ ...base, fasi: { apply: {} }, recovery: { attempts: 1 } }, { accessoBloccato: true }],
  recovery_retry: [{ ...base, fasi: { apply: {} }, recovery: { attempts: 1 } }],
  author_failed: [{ ...base, author: { status: 'failed', attempts: 4 } }],
  author_retry: [{ ...base, author: { status: 'failed', attempts: 1, failureKind: 'spawn' }, recovery: { attempts: 1 } }],
  rientro_in_attesa: [{ ...base, fasi: { apply: {} }, recovery: { attempts: 1 }, chiusura: { motivo: 'fonte_cambiata', run: 'R' } }],
  fonte_dopo_consegna: [{ ...consegnato, fonteDopoConsegna: { markdownSha256: 'n', at: '2026-11-13T10:00:00.000Z' } }],
};

test('ogni stato non terminale di un cliente ha un codice e una riga in ATTESE', () => {
  for (const [atteso, [t, ctx]] of Object.entries(CLIENTI)) {
    assert.equal(codiceAttesa(structuredClone(t), ctx), atteso);
    assert.ok(ATTESE[atteso], `ATTESE senza riga per ${atteso}`);
  }
  assert.equal(codiceAttesa(consegnato), null, 'un cliente consegnato non aspetta');
  assert.equal(codiceAttesa({ ...base, fasi: { apply: {} } }), null, 'la prima recovery non e ancora un\'attesa');
});

function completionReturnStates(code) {
  const ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  const fn = ast.body.map(node => node.declaration).find(node => node?.type === 'FunctionDeclaration' && node.id.name === 'completionStatus');
  assert.ok(fn, 'completionStatus non trovata');
  const bindings = new Map(), mutable = new Set(), returns = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type?.includes('Function')) return;
    if (node.type === 'VariableDeclaration' && node.kind !== 'const') {
      for (const declaration of node.declarations) if (declaration.id.type === 'Identifier') mutable.add(declaration.id.name);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') bindings.set(node.id.name, [...(bindings.get(node.id.name) ?? []), node.init]);
    if (node.type === 'ReturnStatement') returns.push(node.argument);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(fn.body);
  const values = (node, seen = new Set()) => {
    if (node?.type === 'Identifier' && mutable.has(node.name)) throw new Error(`ritorno completionStatus con binding mutabile: ${node.name}`);
    if (node?.type === 'Literal' && typeof node.value === 'string') return [node.value];
    if (node?.type === 'ConditionalExpression') return [...values(node.consequent, seen), ...values(node.alternate, seen)];
    if (node?.type === 'Identifier' && bindings.has(node.name) && !seen.has(node.name)) {
      return bindings.get(node.name).flatMap(value => values(value, new Set([...seen, node.name])));
    }
    throw new Error(`ritorno completionStatus non enumerabile: ${node?.type}`);
  };
  return new Set(returns.flatMap(node => values(node)));
}

function assertTrackedCompletionStates(code) {
  const stati = completionReturnStates(code);
  for (const s of ['completed', 'delivered_partial', 'blocked']) assert.ok(stati.delete(s), `completionStatus non nomina piu ${s}`);
  for (const s of stati) assert.ok(CLIENTI[s], `stato ${s} di completionStatus senza fixture in CLIENTI`);
}

test('uno stato nuovo di completionStatus senza fixture qui fa fallire il test', () => {
  assertTrackedCompletionStates(source('src/turno/lifecycle.mjs'));
});

test('il gate AST ignora stringhe non restituite ma rileva un nuovo stato anche tramite binding locale', () => {
  const code = source('src/turno/lifecycle.mjs');
  const marker = 'export function completionStatus(t) {';
  assertTrackedCompletionStates(code.replace(marker, `${marker}\n  const diagnosticPath = 'not_a_state';`));
  const changed = code.replace(marker, `${marker}\n  const addedStatus = t.extra ? 'missing_state_fixture' : 'blocked';\n  if (t.extra) return addedStatus;`);
  assert.throws(() => assertTrackedCompletionStates(changed), /missing_state_fixture/);
  const reassigned = code.replace(marker, `${marker}\n  let reassignedState = 'blocked';\n  if (t.extra) reassignedState = 'missing_state_fixture';\n  return reassignedState;`);
  assert.throws(() => assertTrackedCompletionStates(reassigned), /binding mutabile|missing_state_fixture/);
});

test('ogni blocco d\'intake e ogni attesa di cartella hanno una riga in ATTESE', () => {
  const turno = source('scripts/turno.mjs');
  const titoli = [...turno.matchAll(/new Blocco\('([^']+)'/g)].map(([, t]) => t);
  assert.ok(titoli.length >= 10);
  for (const t of titoli) assert.ok(ATTESE[BLOCCHI[t]], `Blocco "${t}" senza riga in BLOCCHI o in ATTESE`);
  assert.deepEqual(Object.keys(BLOCCHI).sort(), [...new Set(titoli)].sort(), 'BLOCCHI nomina un titolo che turno.mjs non usa piu');
  const cartella = [...turno.matchAll(/attesa: (?:[\w.]+ \? )?'(\w+)'(?: : '(\w+)')?/g)].flatMap(([, a, b]) => [a, b]).filter(Boolean);
  assert.deepEqual(cartella.sort(), ['cartelle_omonime', 'checkpoint_ambiguo', 'checkpoint_assente']);
  for (const c of cartella) assert.ok(ATTESE[c], c);
});

test('un destinatario che il preflight non risolve ha una riga in ATTESE', () => {
  const r = preflightRecipients({ inventory: { location: { id: 'L', companyId: 'C' }, users: [] },
    spec: { client: 'C', run: 'R', workflows: [{ name: 'W', steps: [{ type: 'internal_notification', subject: 'S', body: 'B' }] }] } });
  assert.equal(r.hasBlockers, true);
  assert.ok(ATTESE.destinatari_in_attesa);
});

test('nessuna riga orfana: ogni riga di ATTESE nasce da un origine provata qui', () => {
  const prodotti = new Set([...Object.keys(PIANI), ...PIANO_RISERVA.riserva.map((r) => r.attesa), ...PIANO_RISERVA_DA_COMPLETARE.riserva.map((r) => r.attesa), ...PIANO_RISERVA_IN_CORSO.riserva.map((r) => r.attesa), ...Object.keys(CLIENTI), ...Object.values(BLOCCHI),
    'cartelle_omonime', 'checkpoint_ambiguo', 'checkpoint_assente', 'destinatari_in_attesa']);
  assert.deepEqual(Object.keys(ATTESE).sort(), [...prodotti].sort());
});

test('ogni riga ha un\'uscita con scadenza, oppure nessuna uscita con la ragione', () => {
  for (const [codice, riga] of Object.entries(ATTESE)) {
    assert.ok(['workflow', 'cliente', 'cartella'].includes(riga.livello), codice);
    assert.ok(typeof riga.decide === 'string' && riga.decide.length, `${codice}: chi decide`);
    if (riga.uscita === 'nessuna') assert.equal(riga.scadenzaMs, null, codice);
    else assert.ok(Number.isFinite(riga.scadenzaMs) && riga.scadenzaMs >= 0, `${codice}: scadenza`);
  }
});

test('l\'orologio parte alla prima osservazione: un record vecchio non esce al primo tick', () => {
  const deploy = Date.parse('2026-10-05T08:00:00Z');
  const t = structuredClone(CLIENTI.access_blocked[0]);
  t.recovery.lastAttemptAt = '2026-10-03T03:52:59.080Z';
  assert.equal(osservaAttesa(t, 'access_blocked', deploy), true);
  assert.equal(t.attesa.dal, '2026-10-05T08:00:00.000Z');
  assert.equal(uscitaDovuta(t, deploy), null);
  assert.equal(osservaAttesa(t, 'access_blocked', deploy + ORA), false, 'lo stesso codice non riavvia');
  assert.equal(uscitaDovuta(t, deploy + 72 * ORA - 1), null);
  assert.deepEqual(uscitaDovuta(t, deploy + 72 * ORA), { codice: 'access_blocked', uscita: 'fuori_coda', consegna: ATTESE.access_blocked.consegna });
  registraUscita(t, { uscita: 'fuori_coda', riga: 'avviso inviato' }, deploy + 72 * ORA);
  assert.equal(uscitaDovuta(t, deploy + 100 * ORA), null, 'una sola uscita per attesa');
  assert.equal(fuoriCoda(t), true);
  assert.equal(osservaAttesa(t, null, deploy + 101 * ORA), true, 'blocco tolto: l\'attesa sparisce');
  assert.equal(fuoriCoda(t), false);
});

test('la recovery esce dopo 8 tentativi fatti nell\'attesa, anche prima delle 24 ore', () => {
  const t = structuredClone(CLIENTI.recovery_retry[0]);
  t.recovery = { fingerprint: 'f', attempts: 7 };
  osservaAttesa(t, 'recovery_retry', 0);
  assert.equal(uscitaDovuta(t, ORA), null, 'un record che entra con 7 tentativi non esce al primo tick');
  t.recovery.attempts = 14;
  assert.equal(uscitaDovuta(t, ORA), null);
  t.recovery.attempts = 15;
  assert.equal(uscitaDovuta(t, ORA).uscita, 'consegna_parziale');
});

test('un\'impronta nuova azzera i tentativi e l\'attesa li conta da capo', () => {
  const t = structuredClone(CLIENTI.recovery_retry[0]);
  t.recovery = { fingerprint: 'f', attempts: 12 };
  osservaAttesa(t, 'recovery_retry', 0);
  t.recovery = { fingerprint: 'g', attempts: 7 };
  assert.equal(uscitaDovuta(t, ORA), null);
  t.recovery.attempts = 8;
  assert.equal(uscitaDovuta(t, ORA).uscita, 'consegna_parziale');
});

test('nessuno stato di un cliente resta senza uscita: una fonte cambiata esce subito con una presa nuova', () => {
  const senza = Object.entries(ATTESE).filter(([, r]) => r.livello === 'cliente' && r.uscita === 'nessuna').map(([c]) => c);
  assert.deepEqual(senza, []);
  const t = structuredClone(CLIENTI.source_changed[0]);
  osservaAttesa(t, 'source_changed', 0);
  assert.deepEqual(uscitaDovuta(t, 0), { codice: 'source_changed', uscita: 'nuova_presa', consegna: ATTESE.source_changed.consegna });
});

test('una fonte cambiata vale anche per un handoff o una notifica in sospeso, non per un consegnato', () => {
  for (const codice of ['human_handoff', 'notification_pending', 'delivery_pending']) {
    const t = structuredClone(CLIENTI[codice][0]);
    t.recovery = { sourceChanged: true };
    assert.equal(codiceAttesa(t), 'source_changed', codice);
  }
  assert.equal(codiceAttesa({ ...structuredClone(consegnato), recovery: { sourceChanged: true } }), null);
});

test('D1: un piano fermo si consegna in parziale solo se ogni residuo si salta e qualcosa e consegnato', () => {
  const reuse = planRecovery({ spec: { run: 'R', workflows: [{ name: 'A' }, { name: 'B' }] },
    manifest: { ...manifest, expectedWorkflowNames: ['[R] A', '[R] B'] }, applied: [ours, { ...ours, name: '[R] B', id: 'two' }],
    live: [draft, { ...draft, name: '[R] B', id: 'two', status: 'published' }], liveSnapshots: snapshot });
  assert.equal(reuse.action, 'wait');
  assert.equal(azionePiano(reuse), 'deliver_partial');
  for (const codice of ['access_blocked', 'corrective_cooldown']) {
    assert.equal(azionePiano({ ...reuse, blocked: [{ ...reuse.blocked[0], attesa: codice }] }), 'wait', codice);
  }
  assert.equal(azionePiano({ ...reuse, decisions: reuse.decisions.map(d => ({ ...d, action: 'needs_human' })) }), 'wait', 'niente da consegnare');
  assert.equal(azionePiano(PIANI.drift), 'wait', 'un solo workflow, saltato: niente da consegnare');
  assert.equal(azionePiano({ ...reuse, action: 'apply_selected' }), 'apply_selected');
});

test('ogni uscita di un\'attesa del cliente ha un esecutore nel tick', () => {
  const corpo = source('scripts/turno.mjs').split('function esciDallAttesa')[1].split('\n}\n')[0];
  const eseguite = new Set([...corpo.matchAll(/uscita === '(\w+)'/g)].map(([, u]) => u));
  for (const [codice, riga] of Object.entries(ATTESE).filter(([, r]) => r.livello === 'cliente' && r.uscita !== 'nessuna')) {
    assert.ok(eseguite.has(riga.uscita), `${codice}: uscita ${riga.uscita} senza ramo in esciDallAttesa`);
  }
});

test('ogni attesa di workflow con uscita salta_workflow esce al primo piano in una consegna parziale', () => {
  const riusato = planRecovery({ spec, manifest, applied: [ours], live: [draft], liveSnapshots: snapshot }).decisions[0];
  assert.equal(riusato.action, 'reuse');
  const salta = Object.entries(ATTESE).filter(([, r]) => r.livello === 'workflow' && r.uscita === 'salta_workflow').map(([c]) => c);
  assert.deepEqual(salta.sort(), ['askai_da_completare', 'askai_non_chiusa', 'budget_exhausted', 'compiler_not_applicable', 'drift', 'execution_cycle_unsafe', 'ownership_unproved', 'protected', 'riaperto_senza_riscrittura', 'semantic_blocked']);
  assert.equal(PIANO_RISERVA.action, 'wait');
  assert.equal(azionePiano(PIANO_RISERVA), 'deliver_partial', 'askai_non_chiusa');
  assert.equal(azionePiano(PIANO_RISERVA_DA_COMPLETARE), 'deliver_partial', 'askai_da_completare');
  assert.equal(PIANO_RISERVA_IN_CORSO.action, 'wait');
  assert.equal(azionePiano(PIANO_RISERVA_IN_CORSO), 'wait', 'askai_in_corso');
  for (const codice of salta.filter((c) => !c.startsWith('askai_'))) {
    const bloccato = PIANI[codice].blocked[0];
    const plan = { ...PIANI[codice], action: 'wait', blocked: [bloccato], decisions: [{ ...riusato, name: '[R] altro' }, bloccato] };
    assert.equal(azionePiano(plan), 'deliver_partial', codice);
    assert.equal(ATTESE[codice].scadenzaMs, 0, `${codice}: esce al primo piano`);
  }
});

test('lane da riprendere: il piano riprende la lane invece di consegnare in parziale', () => {
  const voce = { n: 2, nome: '[R] R02 voce mai tentata', ritenta: false, causa: 'tempo-non-tentato' };
  assert.equal(azionePiano(pianoLane({ riprendi: true, motivo: 'tempo', voci: [voce] })), 'resume_askai');
  for (const motivo of ['quota', 'fermo-quota', 'fermo-rate-limit', 'fermo-eccezione', 'tetto-riprese', 'escluse-dal-server']) {
    assert.equal(azionePiano(pianoLane({ riprendi: false, motivo, voci: [] })), 'deliver_partial', motivo);
  }
  assert.equal(azionePiano(pianoLane(null)), 'deliver_partial', 'senza decisione resta D1');
});

test('B1: riaperto, il compilato da riscrivere aspetta la review e il resto si consegna', () => {
  const plan = planRecovery({ spec: { run: 'R', workflows: [{ name: 'A' }, { name: 'B' }] }, manifest: { ...manifest, expectedWorkflowNames: ['[R] A', '[R] B'] },
    applied: [ours], live: [draft], liveSnapshots: snapshot, riaperto: true });
  assert.deepEqual([plan.selected, plan.decisions.map(d => d.action)], [[], ['reuse', 'needs_human']]);
  assert.equal(azionePiano(plan), 'deliver_partial');
});
