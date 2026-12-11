import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ricordoDiCreazione, decidiRiscrittura, trigCancellabili } from '../src/run/rirun.mjs';
import { planRecovery } from '../src/run/recovery.mjs';

// D2 sul caso reale: maple-academy AI1, "[AI1] In trattativa (Corsi finanziati)", ledger del
// 03/10 prima del secondo apply. La create ha risposta con l'id live, il trigger_create e' partito
// e il 503 non dice se il trigger e' nato.
const NAME = '[AI1] In trattativa (Corsi finanziati)';
const ID = 'a1b389c5-58e2-4f74-992f-5dc99489feb0';
const journal = {
  name: NAME, id: ID, state: 'write_uncertain', triggerIds: [],
  operations: [
    { opId: '3e7d6a7a-3920-483c-b95d-ff33bcfc40af', kind: 'create', state: 'response', id: ID },
    { kind: 'apply', state: 'intent', id: ID, at: '2026-10-02T23:23:37.032Z' },
    { opId: '953a9a3a-eee8-4c61-bd4c-bf598ff39555', stage: 'trigger_create', state: 'intent' },
  ],
  desired: { triggers: [{ type: 'pipeline_stage_updated', name: 'Entra in fase "In trattativa"' }] },
};
const foto = { id: ID, status: 'draft', steps: 6, triggerIds: [], impronta: '006734105b3a55571381875fc72e3607', version: 2 };
const nato503 = { id: 'FkcwGFyWXLxeAAvCqUDV', type: 'pipeline_stage_updated', active: false };
const desired = { name: NAME, triggers: [{ type: 'pipeline_stage_updated' }] };

journal.observedVersion = foto.version;
journal.observedFingerprint = foto.impronta;

test('D2: create provata recuperabile, trigger senza ricevuta resta intatto', () => {
  for (const [triggers, cancellabili] of [[[], []]]) {
    const ricordo = ricordoDiCreazione({ journal, foto: { ...foto, triggerIds: triggers.map(t => t.id) }, triggers, desired });
    assert.ok(ricordo, `trigger live: ${triggers.length}`);
    assert.equal(ricordo.prova, 'creazione');
    assert.deepEqual(trigCancellabili({ esiste: true, ricordo, foto }), cancellabili);
    assert.equal(decidiRiscrittura(NAME, { ...foto, triggerIds: triggers.map(t => t.id) }, ricordo).via, 'scrivi');
  }
});

test('D2: un trigger in piu\' di quelli incerti, di un altro tipo o attivo non e\' nostro, e niente si riscrive', () => {
  const altro = { id: 'manual-1', type: 'contact_tag', active: false };
  assert.equal(ricordoDiCreazione({ journal, foto, triggers: [nato503], desired }), null);
  for (const triggers of [[nato503, { ...nato503, id: 'second' }], [altro], [{ ...nato503, active: true }]]) {
    assert.equal(ricordoDiCreazione({ journal, foto, triggers, desired }), null, JSON.stringify(triggers));
  }
  const verificato = { ...journal, operations: [...journal.operations, { kind: 'apply_result', state: 'verified' }] };
  assert.equal(ricordoDiCreazione({ journal: verificato, foto, triggers: [nato503], desired }), null,
    'dopo un apply verificato il 503 non ha lasciato trigger: uno sconosciuto e\' di qualcun altro');
});

test('D2: senza ricevuta di creazione, con un altro id, pubblicato o ritoccato dopo un apply verificato, non si riscrive', () => {
  const casi = {
    'nessuna create con risposta': { journal: { ...journal, operations: journal.operations.filter(op => op.kind !== 'create') } },
    'create senza risposta': { journal: { ...journal, operations: [{ kind: 'create', state: 'intent' }, ...journal.operations.slice(1)] } },
    'id live diverso': { foto: { ...foto, id: 'other-id' } },
    'pubblicato': { foto: { ...foto, status: 'published' } },
    'stato sconosciuto': { foto: { ...foto, status: undefined } },
    'guscio riservato con contenuto': { journal: { ...journal, state: 'reserved' } },
    'applied e poi toccato a mano': { journal: { ...journal, state: 'applied', observedFingerprint: 'nostra-impronta' } },
    'nessun giornale': { journal: undefined },
  };
  for (const [caso, change] of Object.entries(casi)) {
    assert.equal(ricordoDiCreazione({ journal, foto, triggers: [], desired, ...change }), null, caso);
  }
  assert.ok(ricordoDiCreazione({ journal: { ...journal, state: 'applied', observedFingerprint: foto.impronta }, foto, triggers: [], desired }),
    'applied e uguale all\'osservazione: e\' cambiato solo il piano');
});

// La catena intera, dal piano al cancello: si scrive in una sola combinazione.
const spec = { run: 'AI1', workflows: [{ name: 'In trattativa (Corsi finanziati)' }] };
const manifest = { manifestId: 'm', client: 'maple-academy', run: 'AI1', specSha256: 's', expectedWorkflowNames: [NAME] };
function catena({ status = 'draft', receipt = true, sameId = true, rows = 1, prefix = true }) {
  const liveName = prefix ? NAME : 'In trattativa (Corsi finanziati)';
  // null: la lista non ha detto lo stato (un default del parametro coprirebbe undefined).
  const listed = status ?? undefined;
  const live = Array.from({ length: rows }, (_, i) => ({ name: liveName, id: i === 0 && sameId ? ID : `other-${i}`, status: listed }));
  const observed = { ...foto, id: live[0].id, status: listed };
  const ricordo = ricordoDiCreazione({ journal: receipt ? journal : { ...journal, operations: journal.operations.slice(1) },
    foto: observed, triggers: [], desired });
  const plan = planRecovery({ spec, manifest, applied: [{ name: NAME, ok: false }], live, liveSnapshots: { [live[0].id]: observed },
    createdWriteNames: ricordo && rows === 1 && prefix ? new Set([NAME]) : new Set() });
  // Sovrascrivere vuol dire scrivere su una riga live esistente: un nome senza prefisso non e' mai
  // la riga del piano, e il piano allora crea un workflow nuovo accanto.
  const bersaglio = plan.selected.includes(NAME) && plan.decisions[0].id === live[0].id;
  const gate = decidiRiscrittura(NAME, observed, ricordo ?? undefined).via;
  return { scrive: bersaglio && gate === 'scrivi', decision: plan.decisions[0] };
}

test('D2: un workflow non nostro o pubblicato non viene mai sovrascritto, in nessuna combinazione', () => {
  const scritture = [];
  for (const status of ['draft', 'published', null]) for (const receipt of [true, false])
    for (const sameId of [true, false]) for (const rows of [1, 2]) for (const prefix of [true, false]) {
      const r = catena({ status, receipt, sameId, rows, prefix });
      if (r.scrive) scritture.push({ status, receipt, sameId, rows, prefix });
      if (status !== 'draft' && prefix) assert.equal(r.decision.attesa, 'protected', `${status} resta protetto`);
    }
  assert.deepEqual(scritture, [{ status: 'draft', receipt: true, sameId: true, rows: 1, prefix: true }]);
  const nostro = catena({});
  assert.equal(nostro.decision.errorCode, 'owned_divergent');
  assert.equal(nostro.decision.attesa, null);
  const altrui = catena({ receipt: false });
  assert.equal(altrui.decision.attesa, 'ownership_unproved', 'senza ricevuta il draft si salta, non si riscrive');
});

test('la sola scrittura in volo non attribuisce a noi una modifica del draft', () => {
  const put = { stage: 'workflow_put', state: 'intent', putSha256: 'e'.repeat(64), putVersion: foto.version };
  const atteso = { ...foto, improntaPut: put.putSha256 };
  const crea = (op, extra = {}) => ricordoDiCreazione({
    journal: { ...journal, observedVersion: 1, observedFingerprint: 'a'.repeat(32), operations: [...journal.operations, op] },
    foto: { ...atteso, ...extra }, triggers: [], desired,
  });
  assert.ok(crea(put));
  assert.ok(crea({ ...put, state: 'response' }));
  assert.equal(crea(put, { version: foto.version + 1 }), null);
  assert.equal(crea(put, { improntaPut: 'f'.repeat(64) }), null);
  assert.equal(crea({ stage: 'workflow_put', state: 'intent' }), null);
  assert.equal(crea({ ...put, osservato: true }), null);
  assert.equal(crea({ ...put, state: 'annullato' }), null);
});
