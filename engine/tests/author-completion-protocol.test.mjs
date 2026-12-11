import test from 'node:test';
import assert from 'node:assert/strict';
import { authorProgressErrors } from '../src/author/author-progress.mjs';
import { AUTHOR_REFERENCE_FILES, writeAuthoringPacket, validateAuthoredSpec } from '../src/author/authoring.mjs';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = '# Strategia\nInvia un messaggio\nServe correlazione';
const policy = 'source-ledger-v1';
function fixture() {
  return { setup: {}, workflows: [{ name: 'Invio', steps: [{ type: 'sms', message: 'Test' }] }],
    manual_checklist: ['Correlazione non implementata'], open_questions: ['Serve adapter correlazione'],
    authoring_progress: { complete: true, version: 1, items: [
      { id: 'context', source_lines: [1, 1], kind: 'context', text: 'Titolo', state: 'accounted', refs: [] },
      { id: 'send', source_lines: [2, 2], kind: 'requirement', text: 'Invio', state: 'accounted', disposition: 'executable', refs: ['/workflows/0/steps/0'] },
      { id: 'correlation', source_lines: [3, 3], kind: 'requirement', text: 'Correlazione', state: 'accounted', disposition: 'engineering-gap', reason: 'Adapter assente', refs: ['/manual_checklist/0', '/open_questions/0'] },
    ] } };
}
const errors = spec => authorProgressErrors({ spec, source, policy });
test('legacy without ledger remains compatible; new policy requires ledger', () => {
  assert.deepEqual(authorProgressErrors({ spec: {}, source }), []);
  assert.match(errors({ authoring_progress: { complete: true } }).join('\n'), /ledger/);
});
test('full comparison can finish with an explicit engineering gap, not execution', () => {
  const spec = fixture();
  assert.deepEqual(errors(spec), []);
  assert.equal(spec.authoring_progress.items[2].disposition, 'engineering-gap');
});
for (const [name, change, expected] of [
  ['pending', s => { s.authoring_progress.items[1].state = 'pending'; }, /pending/],
  ['duplicate id', s => { s.authoring_progress.items[1].id = 'context'; }, /duplicat/],
  ['missing ref', s => { s.authoring_progress.items[1].refs = ['/workflows/9']; }, /riferimento/],
  ['out of source', s => { s.authoring_progress.items[1].source_lines = [2, 4]; }, /intervallo/],
  ['unaccounted source', s => { s.authoring_progress.items.pop(); }, /riga 3/],
  ['no residual explanation', s => { delete s.authoring_progress.items[2].reason; }, /reason/],
  ['gap masquerading as workflow', s => { s.authoring_progress.items[2].refs = ['/workflows/0']; }, /manual_checklist/],
  ['checklist masquerading as executable', s => { s.authoring_progress.items[1].refs = ['/manual_checklist/0']; }, /executable/],
  ['unknown disposition', s => { s.authoring_progress.items[1].disposition = 'implemented'; }, /disposition/],
  ['prototype pointer', s => { s.authoring_progress.items[1].refs = ['/setup/__proto__']; }, /riferimento/],
  ['noncanonical array pointer', s => { s.authoring_progress.items[1].refs = ['/workflows/00']; }, /riferimento/],
  ['uncited workflow', s => { s.workflows.push({ name: 'Orfano', steps: [] }); }, /nessun requirement cita \/workflows\/1 \("Orfano"\)/],
  ['workflow cited only by context', s => { s.authoring_progress.items[0].refs = ['/workflows/0']; s.authoring_progress.items[1].refs = ['/setup/x']; s.setup.x = 'asset'; }, /nessun requirement cita \/workflows\/0/],
  ['unknown policy', () => {}, /policy/],
]) test(name, () => {
  const spec = fixture(); change(spec);
  const result = name === 'unknown policy' ? authorProgressErrors({ spec, source, policy: 'unknown' }) : errors(spec);
  assert.match(result.join('\n'), expected);
});
test('closing an obligation needs no extra workflow; formatting or reason changes do not close pending', () => {
  const spec = fixture(); spec.authoring_progress.complete = false; spec.authoring_progress.items[1].state = 'pending';
  assert.deepEqual(errors(spec), []);
  spec.authoring_progress.complete = true;
  spec.authoring_progress.reason = 'finito';
  assert.match(errors(JSON.parse(JSON.stringify(spec, null, 2))).join('\n'), /pending/);
  spec.authoring_progress.items[1].state = 'accounted';
  assert.deepEqual(errors(spec), []); assert.equal(spec.workflows.length, 1);
});
test('JSON pointer escapes resolve own properties', () => {
  const spec = fixture(); spec.setup['a/b~c'] = 'asset';
  spec.authoring_progress.items[1].refs = ['/setup/a~1b~0c', '/workflows/0'];
  assert.deepEqual(errors(spec), []);
});

test('new packet policy survives serialization and canonical author-check enforces it', async t => {
  const project = fileURLToPath(new URL('../', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'author-ledger-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const inventory = JSON.parse(readFileSync(join(project, 'tests/fixtures/inventory.json'), 'utf8'));
  process.env.GHL_CLIENT = 'fixture'; process.env.GHL_LOCATION_ID = inventory.location.id;
  for (const path of ['client-docs/fixture', 'specs', 'artifacts/fixture/discovery']) mkdirSync(join(root, path), { recursive: true });
  for (const path of [...AUTHOR_REFERENCE_FILES.map(r => r.path), 'knowledge/spec-setup.md', 'knowledge/spec-workflow.md']) {
    mkdirSync(dirname(join(root, path)), { recursive: true }); cpSync(join(project, path), join(root, path));
  }
  mkdirSync(join(root, 'tests/fixtures/golden-askai'), { recursive: true });
  cpSync(join(project, 'tests/fixtures/golden-askai/casi'), join(root, 'tests/fixtures/golden-askai/casi'), { recursive: true });
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  writeFileSync(join(root, 'artifacts/fixture/discovery/inventory.json'), JSON.stringify(inventory));
  const turno = { slug: 'fixture', cliente: 'Fixture', run: 'AI1', intake: {
    locationId: inventory.location.id, markdownSha256: createHash('sha256').update(source).digest('hex') } };
  const packet = await writeAuthoringPacket({ root, turno, inventory });
  assert.equal(packet.completionPolicy, policy);
  assert.match(readFileSync(packet.path, 'utf8'), /engineering-gap/);
  const spec = { setup: {}, workflows: [{ name: 'Nota', trigger: { kind: 'manual' }, steps: [{ type: 'add_notes', body: 'Nota' }] }] };
  assert.deepEqual((await validateAuthoredSpec({ root, turno, spec })).errors, []);
  turno.authoringPacket = JSON.parse(JSON.stringify(packet));
  assert.match((await validateAuthoredSpec({ root, turno, spec })).errors.join('\n'), /ledger/);
  spec.authoring_progress = { version: 1, complete: true, items: [{ id: 'all', kind: 'requirement', text: 'Fonte', source_lines: [1, 3], state: 'accounted', disposition: 'executable', refs: ['/workflows/0'] }] };
  assert.deepEqual((await validateAuthoredSpec({ root, turno, spec })).errors, []);
  spec.authoring_progress.items[0].state = 'pending';
  assert.match((await validateAuthoredSpec({ root, turno, spec })).errors.join('\n'), /pending/);
});
