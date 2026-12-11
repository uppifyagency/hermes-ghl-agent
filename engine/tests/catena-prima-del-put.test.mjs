// Un grafo rotto da chain() si ferma in compilazione, prima del PUT, e non torna all'autore.
// Il grafo di prova e' quello che chain() scriveva prima di 112e66c: un goto dentro un Router
// V1, che solo validate-workflows rifiutava dal vivo (Transitco, 31/10/2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = (path) => JSON.stringify(new URL(path, import.meta.url).href);
const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url), 'utf8'));
const [tag] = inventory.tags;
const spec = { client: 'fixture', run: 'U5', workflows: [{ name: 'Attesa data', trigger: { kind: 'manual' }, steps: [
  { type: 'wait', name: 'Pausa', value: 1, unit: 'days' },
  { type: 'if_else', name: 'Ha il tag', branches: [
    { name: 'Si', conditions: [{ tag }], steps: [{
      type: 'wait_condition', name: 'Aspetta il tag', tag, timeout: { value: 1, unit: 'days' },
      branches: [{ when: 'met', steps: [{ type: 'add_notes', name: 'Nota', body: 'Arrivato' }] },
        { when: 'timeout', steps: [{ type: 'goto', name: 'Riprova', to: 'Pausa' }] }],
    }] },
    { name: 'No', conditions: [{ notTag: tag }], steps: [{ type: 'add_notes', name: 'Altro', body: 'Senza tag' }] },
  ] },
] }] };

const harness = `
  import { mock } from 'node:test';
  import assert from 'node:assert/strict';
  process.env.GHL_CLIENT = 'fixture';
  process.env.GHL_LOCATION_ID = ${JSON.stringify(inventory.location.id)};
  const vero = await import(${url('../src/ghl/wf-router-control-flow.mjs')} + '?vero');
  mock.module(${url('../src/ghl/wf-router-control-flow.mjs')}, { namedExports: { ...vero, lowerRouterControlFlow: (graph) => graph } });
  const { compile } = await import(${url('../src/compile/compile.mjs')});
  const { inventoryErrors } = await import(${url('../src/author/authoring.mjs')});
  const { DIFETTO_CATENA } = await import(${url('../src/ghl/wf-schema.mjs')});
  const inventory = ${JSON.stringify(inventory)};
  const spec = ${JSON.stringify(spec)};
`;

function primaDi112e66c(body) {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', harness + body],
    { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('il compilatore di oggi scrive il goto dentro un Router senza errori', async () => {
  process.env.GHL_LOCATION_ID = inventory.location.id;
  const { compile } = await import('../src/compile/compile.mjs');
  const [result] = compile(spec, inventory).workflowResults;
  assert.deepEqual(result.errors, []);
  assert.equal(result.applicable, true);
});

test('il grafo di prima di 112e66c si ferma in compilazione con la marca del compilatore', () => {
  primaDi112e66c(`
    const compiled = compile(spec, inventory);
    const [result] = compiled.workflowResults;
    assert.equal(result.applicable, false);
    assert.deepEqual(compiled.plan, []);
    assert.ok(result.errors.some((e) => e.includes(DIFETTO_CATENA) && /Riprova \\(goto\\) is not allowed inside a Router branch/.test(e)),
      result.errors.join('\\n'));
  `);
});

test('un difetto di catena non torna all autore, un tag mancante si', (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-catena-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts/fixture/discovery'), { recursive: true });
  writeFileSync(join(root, 'artifacts/fixture/discovery/inventory.json'), JSON.stringify(inventory));
  primaDi112e66c(`
    const turno = { slug: 'fixture', intake: { locationId: inventory.location.id } };
    assert.ok(compile(spec, inventory).errors.some((e) => e.includes(DIFETTO_CATENA)));
    assert.deepEqual(await inventoryErrors({ root: ${JSON.stringify(root)}, turno, spec }), []);
    const conTagMancante = structuredClone(spec);
    conTagMancante.workflows[0].steps[1].branches[1].steps[0] = { type: 'add_contact_tag', name: 'Tag', tags: ['tag-inesistente'] };
    const errors = await inventoryErrors({ root: ${JSON.stringify(root)}, turno, spec: conTagMancante });
    const messages = errors.map((e) => e.message);
    assert.ok(messages.some((m) => m.includes('tag "tag-inesistente"')), messages.join('\\n'));
    assert.ok(!messages.some((m) => m.includes(DIFETTO_CATENA)), messages.join('\\n'));
  `);
});
