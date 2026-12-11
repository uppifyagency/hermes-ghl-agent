// snapshot contro un GHL finto: solo un draft con workflowData {} e' un workflow vuoto.
// Le altre forme lasciano la fotografia incompleta, e decidiRiscrittura non riscrive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { decidiRiscrittura } from '../src/run/rirun.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'ghl-snapshot-'));
cpSync(join(project, 'src'), join(root, 'src'), { recursive: true });
writeFileSync(join(root, 'src/ghl/client.mjs'), `
export const ROOT = ${JSON.stringify(root)}, CLIENT = 'fixture', ARTIFACTS = ROOT + '/artifacts/fixture', SESSION_FILE = ROOT + '/.ghl-session.json';
export const LOCATION = 'loc', COMPANY = 'co', USER = undefined, PIT = undefined, ACTOR_EMAIL = undefined, ACTOR_ROLE = undefined;
export const hasSession = () => true, isMain = () => false;
export async function ghl(method, path) {
  if (method === 'GET' && path.includes('/trigger?workflowId=')) return { ok: true, status: 200, data: { triggers: [] } };
  if (method === 'GET') return structuredClone(globalThis.FAKE_WORKFLOW);
  throw new Error('fake GHL: ' + method + ' ' + path);
}
export async function muta(r) { throw new Error('fake GHL: ' + r.metodo + ' ' + r.path); }
export const pit = ghl;
`);
const { snapshot } = await import(join(root, 'src/ghl/wf.mjs'));
test.after(() => rmSync(root, { recursive: true, force: true }));

const id = 'a1b389c5-58e2-4f74-992f-5dc99489feb0';
const photo = async (workflowData, status = 'draft', extra = {}) => {
  globalThis.FAKE_WORKFLOW = { _id: id, name: '[AI1] Shell', version: 2, ...(workflowData === undefined ? {} : { workflowData }), ...extra };
  return snapshot(id, status);
};

// maple-academy AI1, 04/10: GHL rilegge a1b389c5 con workflowData {} e il file salvato e' {}.
test('a draft read back with an empty workflowData is an empty workflow, rewritable by rule 2', async () => {
  const foto = await photo({});
  assert.equal(foto.steps, 0);
  assert.equal(decidiRiscrittura('[AI1] Shell', foto, null).via, 'scrivi');
});

for (const [name, args] of [
  ['the workflow is published', [{}, 'published']],
  ['workflowData carries other keys', [{ meta: {} }]],
  ['workflowData is missing', [undefined]],
  ['workflowData is null', [null]],
  ['templates is not an array', [{ templates: {} }]],
]) test(`an unreadable step list is not empty when ${name}`, async () => {
  const foto = await photo(...args);
  assert.equal(foto.steps, undefined);
  assert.notEqual(decidiRiscrittura('[AI1] Shell', foto, null, { adopt: true }).via, 'scrivi');
});
