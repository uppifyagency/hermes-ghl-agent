import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowCreationBody, verifyAskAiFolder } from '../src/run/askai-folder-route.mjs';
test('Ask AI impone parentId solo al POST workflow della location autorizzata', () => {
  const options = { location: 'loc', parentId: 'folder' };
  assert.deepEqual(
    workflowCreationBody(
      'https://backend.leadconnectorhq.com/workflow/loc',
      'POST',
      { type: 'workflow', parentId: null },
      options,
    ),
    { type: 'workflow', parentId: 'folder' },
  );
  assert.equal(
    workflowCreationBody(
      'https://backend.leadconnectorhq.com/workflow/other',
      'POST',
      { type: 'workflow' },
      options,
    ),
    null,
  );
  assert.equal(
    workflowCreationBody('https://other.invalid/workflow/loc', 'POST', { type: 'workflow' }, options),
    null,
  );
  assert.throws(
    () =>
      workflowCreationBody(
        'https://backend.leadconnectorhq.com/workflow/loc',
        'POST',
        { type: 'directory' },
        options,
      ),
    /solo la creazione di un workflow/,
  );
});
// Il corpo vero che la UI di GHL manda per creare il workflow di Ask AI non porta `type`
// (catturato il 14/10/2026 su test-location, run NFA10141743R): pretenderlo bloccava ogni creazione.
test('Ask AI impone parentId anche al POST della UI senza type', () => {
  const ui = { name: 'New Workflow : 1791992744824', status: 'draft', parentId: null, workflowData: { templates: [] } };
  assert.deepEqual(
    workflowCreationBody('https://backend.leadconnectorhq.com/workflow/loc', 'POST', ui, { location: 'loc', parentId: 'folder' }),
    { ...ui, parentId: 'folder' },
  );
});
test('parentId sbagliato rende fallito anche un risultato prima valido', () => {
  const result = { ok: true };
  assert.throws(
    () => verifyAskAiFolder(result, { row: { parentId: null }, parentId: 'folder', intercepted: 1 }),
    /cartella/,
  );
  assert.equal(result.ok, false);
});
