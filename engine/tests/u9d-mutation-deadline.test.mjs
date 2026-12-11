import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { leggiDocumento, leggiTrigger } from '../src/ghl/letture-workflow.mjs';

process.env.GHL_LOCATION_ID = 'fixture-location';
const classifiers = await import('../src/ghl/wf.mjs');
const ID = '11111111-1111-4111-8111-111111111111';

function actualFunction(name, globals) {
  const source = readFileSync(new URL('../src/ghl/wf.mjs', import.meta.url), 'utf8');
  const start = source.indexOf(`export async function ${name}(`);
  const end = source.indexOf('\n}', start) + 2;
  return vm.runInNewContext(source.slice(start, end).replace(/^export /, '') + `\n${name};`, globals);
}

const operations = [...[1, 2, 3, 4, 5].map(stopAt => ['allineaWorkflowCon', stopAt]), ['deleteWorkflowVerified', null], ['deleteEmptyDraftShellVerified', null]];
for (const [operation, stopAt] of operations) {
  test(`review A: ${operation} ferma le mutazioni dopo letture e guard lenti (${stopAt ?? 'draft'})`, async () => {
    let stopped = false, deleted = false;
    const writes = [];
    const beforeWrite = () => { if (stopped) throw new Error('lane fermata'); };
    const workflow = { id: ID, type: 'workflow', name: 'Requested', version: 1, workflowData: { templates: [] } };
    const chiama = async (method, path, options = {}) => {
      if (method !== 'GET') { if (stopAt === writes.length + 1) stopped = true; options.beforeWrite?.(); writes.push(method + ' ' + path); if (method === 'DELETE') deleted = true; }
      if (method === 'GET') return /trigger/.test(path) ? { ok: true, data: [] } : workflow;
      return { ok: true, status: 200, data: { valid: true, msg: 'Workflow committed successfully' } };
    };
    const globals = {
      ...classifiers, leggiDocumento, leggiTrigger, L: 'L', USER: 'U', uid: () => ID, assertWorkflowId: id => id,
      CAMPI_NON_RIMANDATI: [], CAMPI_CHE_CAMBIANO: new Set(), vuotoEquivalente: value => value,
      getWorkflow: async () => deleted ? { ...workflow, deleted: true } : workflow, getTriggers: async () => { if (stopAt === null) stopped = true; return []; },
      assertCurrentWorkflowDraft: async () => { if (stopAt === null) stopped = true; }, ghl: chiama,
      FRESH_DRAFT_WORKFLOWS: new Set(), attendiCancellazione: async (_id, risposta) => risposta,
      muta: async (r) => {
        const oss = { doc: r.leggi?.doc ? await globals.getWorkflow() : undefined, trigger: await globals.getTriggers() };
        r.verifica?.(oss);
        return { risposta: await chiama(r.metodo, r.path, { body: r.corpo?.(oss), raw: r.raw, beforeWrite: r.beforeWrite }), oss };
      },
    };
    const actual = actualFunction(operation, globals);
    const run = operation === 'allineaWorkflowCon'
      ? () => actual(chiama, ID, 'Requested', { location: 'L', user: 'U', assertDraft: async () => {}, beforeWrite })
      : () => actual(ID, { beforeWrite });
    await assert.rejects(run(), /lane fermata/);
    assert.equal(writes.length, stopAt ? stopAt - 1 : 0);
  });
}
