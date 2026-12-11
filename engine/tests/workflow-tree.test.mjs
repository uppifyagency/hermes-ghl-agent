import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leggiListaWorkflow } from '../src/ghl/letture-workflow.mjs';

test('lista completa visita cartelle manuali annidate e pagina ogni parent', async () => {
  const tree = {
    root: [{ id: 'd1', name: 'Manuale', type: 'directory' }],
    d1: [{ id: 'd2', name: 'Annidata', type: 'directory' }],
    d2: [
      { id: 'w1', name: '[A] Uno', status: 'draft' },
      { id: 'w2', name: '[A] Due', status: 'draft' },
    ],
  };
  const read = async (_, path) => {
    if (!path.includes('parentId=')) return {};
    const u = new URL(path, 'https://fixture.invalid');
    const all = tree[u.searchParams.get('parentId')];
    const offset = Number(u.searchParams.get('offset'));
    return { rows: all.slice(offset, offset + 1), count: all.length };
  };
  assert.deepEqual(
    (await leggiListaWorkflow(read, 'loc', { pageSize: 1 })).map((w) => w.id),
    ['w1', 'w2'],
  );
});

test('albero sovrapposto non certifica ownership', async () => {
  const read = async (_, path) => (!path.includes('parentId=') ? {} : {
    rows: path.includes('parentId=root')
      ? [{ id: 'd1', name: 'Cartella', type: 'directory' }]
      : [{ id: 'd1', name: 'Cartella', type: 'directory' }],
    count: 1,
  });
  await assert.rejects(leggiListaWorkflow(read, 'loc'), /duplicat|cicl/);
});

test('directory dopo una pagina di soli workflow viene visitata anche con count esclusivo', async () => {
  const workflows = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, name: `A${i}`, type: 'workflow' }));
  const tree = {
    root: [...workflows, { id: 'directory-z', name: 'Z', type: 'directory' }],
    'directory-z': [{ id: 'child-z', name: 'Z child', type: 'workflow' }],
  };
  const read = async (_, path) => {
    if (!path.includes('parentId=')) return {};
    const query = new URL(path, 'https://fixture.invalid').searchParams;
    const parent = query.get('parentId'),
      offset = Number(query.get('offset'));
    return { rows: tree[parent].slice(offset, offset + 5), count: parent === 'root' ? 5 : 1 };
  };
  assert.deepEqual(
    (await leggiListaWorkflow(read, 'loc')).map((w) => w.id),
    ['w0', 'w1', 'w2', 'w3', 'w4', 'child-z'],
  );
});
