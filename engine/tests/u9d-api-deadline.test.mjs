import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

process.env.GHL_LOCATION_ID = 'fixture-location';
const { repairAskAiValidation } = await import('../src/run/askai-repair-live.mjs');
const classifiers = await import('../src/ghl/wf.mjs');
const { PROVA_BUILDER } = await import('../src/ghl/scrittura.mjs');
const ID = '11111111-1111-4111-8111-111111111111';

function actualFunction(file, name, globals) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const start = source.indexOf(`async function ${name}(`);
  const end = source.indexOf('\n}', start) + 2;
  return vm.runInNewContext(source.slice(start, end).replace(/^export /, '') + `\n${name};`, globals);
}

const payload = { name: 'Offline', workflowData: { templates: [{ id: ID, type: 'add_notes', attributes: { color: null } }] } };
const traffic = [
  { f: 'req', m: 'PUT', u: `https://offline/workflow/L/${ID}/auto-save`, b: JSON.stringify(payload) },
  { f: 'res', s: 422, u: `https://offline/workflow/L/${ID}/auto-save`, b: JSON.stringify({ errorMetadata: { errors: [{ stepId: ID, stepType: 'add_notes', message: 'Color: Expected string, received null' }] } }) },
];

for (const [expiredAt, expected] of [[2, []], [3, ['auto-save']], [4, ['auto-save', 'commit-auto-save']]]) {
  test(`R7 repair reale ferma gli invii dopo la lettura API ${expiredAt}`, async () => {
    let reads = 0, expired = false;
    const requests = [];
    const beforeWrite = () => { if (expired) { const error = new Error('scadenza raggiunta'); error.askaiCause = 'tempo-esaurito'; throw error; } };
    const globals = {
      ...classifiers, structuredClone, L: 'L', USER: 'U', uid: () => ID, PROVA_BUILDER,
      assertWorkflowId: id => id,
      getWorkflow: async () => { reads++; if (reads === expiredAt) expired = true; return { id: ID, name: 'Offline', version: reads }; },
      assertCurrentWorkflowDraft: async () => {}, getTriggers: async () => [], FRESH_DRAFT_WORKFLOWS: new Set(),
      readBack: async () => ({ steps: 1 }),
      muta: async (r) => {
        const oss = { doc: r.leggi?.doc ? await globals.getWorkflow() : undefined, trigger: r.leggi?.trigger ? [] : undefined };
        return { risposta: await globals.ghl(r.metodo, r.path, { body: r.corpo?.(oss), raw: r.raw, beforeWrite: r.beforeWrite }), oss };
      },
      ghl: async (_method, path, options) => {
        options.beforeWrite?.();
        requests.push(path.split('/').pop());
        return { ok: true, status: 200, data: { valid: true, msg: 'Workflow committed successfully' } };
      },
    };
    for (const nome of ['committa', 'commitDelBuilder', 'valida', 'validaDelBuilder']) globals[nome] = actualFunction('../src/ghl/wf.mjs', nome, globals);
    const save = actualFunction('../src/ghl/wf.mjs', 'saveBuilderPayload', globals);
    await assert.rejects(repairAskAiValidation(ID, traffic, { save, beforeWrite }), /scadenza raggiunta/);
    assert.deepEqual(requests, expected);
  });
}

test('R7 ghl reale verifica scadenza dopo la conferma identita e prima della rete', async () => {
  let expired = false, sent = 0;
  const globals = {
    ROOT: '.', LOCATION: 'L', COMPANY: 'C', USER: 'U', CLIENT: 'customer', ACTOR_EMAIL: '', ACTOR_ROLE: '', BASE_HEADERS: {},
    process: { env: {} }, assertWriteAllowed() {}, assertMutationIdentityConfig() {}, audit() {}, auditWriteResult() {}, auditPath: x => x,
    randomUUID: () => ID, urlBackend: (path) => path, classificaScrittura: () => null, spendiPermesso() {},
    session: async () => ({ 'token-id': 'offline' }), confirmMutationIdentity: async () => { expired = true; },
    fetchRetry: async () => { sent++; return { ok: true, status: 200, text: async () => '{}' }; },
  };
  const ghl = actualFunction('../src/ghl/client.mjs', 'ghl', globals);
  await assert.rejects(ghl('PUT', '/locations/L/tags', { beforeWrite: () => { if (expired) throw new Error('scadenza raggiunta'); } }), /scadenza raggiunta/);
  assert.equal(sent, 0);
});
