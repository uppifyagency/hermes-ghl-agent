import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensureWorkflowFolder, assertWorkflowFolder } from '../src/ghl/workflow-folders.mjs';

test('cartella creata una volta e riusata con nome esatto dopo rilettura', async () => {
  const directories = [];
  let posts = 0;
  const options = {
    location: 'loc',
    read: async (_, path) => {
      const query = new URL(path, 'https://fixture.invalid').searchParams;
      const parent = query.get('parentId') ?? 'root';
      const offset = Number(query.get('offset'));
      return {
        rows: parent === 'root' ? directories.slice(offset) : [],
        count: parent === 'root' ? directories.length : 0,
      };
    },
    mutate: async (request) => {
      posts++;
      assert.equal(request.metodo, 'POST');
      assert.equal(request.path, '/workflow/loc');
      assert.deepEqual(request.corpo(), { type: 'directory', parentId: null, name: 'Pipeline' });
      directories.push({ id: 'folder-1', ...request.corpo() });
      return { risposta: { id: 'folder-1' } };
    },
  };
  assert.equal(await ensureWorkflowFolder('Pipeline', options), 'folder-1');
  assert.equal(await ensureWorkflowFolder('Pipeline', options), 'folder-1');
  assert.equal(posts, 1);
});

test('directory omonime impediscono nuova creazione', async () => {
  const read = async (_, path) => ({
    rows:
      (path.includes('parentId=root') || !path.includes('parentId=')) && path.includes('offset=0&')
        ? [
            { id: 'd1', type: 'directory', name: 'P' },
            { id: 'd2', type: 'directory', name: 'P' },
          ]
        : [],
    count: path.includes('parentId=root') || !path.includes('parentId=') ? 2 : 0,
  });
  await assert.rejects(
    ensureWorkflowFolder('P', {
      location: 'loc',
      read,
      mutate: async () => {
        throw new Error('POST proibito');
      },
    }),
    /ambigua/,
  );
});

test('verifica cartella esistente rifiuta workflow nella radice usando soltanto GET', async () => {
  const calls = [];
  const read = async (method, path) => {
    calls.push(method);
    const query = new URL(path, 'https://fixture.invalid').searchParams;
    const root = (query.get('parentId') ?? 'root') === 'root';
    const rows = root
      ? [
          { id: 'folder-p', type: 'directory', name: 'P', parentId: null },
          { id: 'existing', type: 'workflow', name: 'Workflow', parentId: null },
        ]
      : [];
    return { rows: Number(query.get('offset')) === 0 ? rows : [], count: root ? 1 : 0 };
  };
  await assert.rejects(
    assertWorkflowFolder('P', 'existing', null, { read, location: 'loc' }),
    /cartella diversa/,
  );
  assert.ok(calls.length > 0);
  assert.ok(calls.every((method) => method === 'GET'));
});
