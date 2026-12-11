import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPublishAllowed } from '../src/ghl/guard.mjs';

process.env.GHL_LOCATION_ID = 'TESTLOC0000000000001';
process.env.GHL_COMPANY_ID = 'LOC00000000000000004';
process.env.GHL_USER_ID = 'LOC00000000000000003';
process.env.GHL_EXPECTED_USER_EMAIL = 'agent@example.com';
process.env.GHL_CLIENT = 'test-location';

const { publishWorkflow, setTriggers } = await import('../src/ghl/wf.mjs');

test('publishWorkflow e il writer basso livello restano draft-only', async () => {
  await assert.rejects(
    () => publishWorkflow('workflow-fixture'),
    /PUBBLICAZIONE BLOCCATA|locations\.allow\.json/,
  );
  await assert.rejects(
    () => setTriggers('workflow-fixture', [], { publish: true }),
    /PUBBLICAZIONE BLOCCATA|locations\.allow\.json/,
  );
});

test('a location ratified for writes is still refused publication without allowPublish', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'publish-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ LOCWRITEONLY0000001: { client: 'acme-dental', allowWrite: true } }));
  assert.throws(() => assertPublishAllowed(root, 'LOCWRITEONLY0000001'), /PUBBLICAZIONE BLOCCATA.*allowWrite=true e allowPublish=true/);
  assert.throws(() => assertPublishAllowed(root, 'LOCNOTLISTED0000001'), /non e' in locations.allow.json/);
});
