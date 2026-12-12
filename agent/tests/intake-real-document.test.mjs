import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cartelle } from '../src/turno/cartelle.mjs';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { readInboxAuthorization } from '../src/intake/authorize-location.mjs';
import { assertSameDocument } from '../src/intake/document-identity.mjs';
import { resolveIntakeIdentity } from '../src/intake/client-intake.mjs';

test('unchanged optional real source: discovery, staging, CLI, receipt, local and remote reread', {
  skip: !process.env.INTAKE_REAL_DOCUMENT && 'supply INTAKE_REAL_DOCUMENT for a read-only local reproduction',
}, t => {
  const source = process.env.INTAKE_REAL_DOCUMENT;
  const originalFile = basename(source);
  const bytes = readFileSync(source), sha = value => createHash('sha256').update(value).digest('hex');
  const root = mkdtempSync(join(tmpdir(), 'intake-real-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage'); mkdirSync(stage);
  const locationId = process.env.INTAKE_REAL_LOCATION_ID || 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
  const remoteFolder = process.env.INTAKE_REAL_FOLDER || `Fixture - ${locationId}`;
  const [c] = cartelle([{ Path: `${remoteFolder}/${originalFile}`, Size: bytes.length, ModTime: '2026-01-01T00:00:00Z' }]);
  assert.equal(c.stato, 'pronta');
  const selected = stageIntakeSources({ stage, folderName: remoteFolder, entries: c.entries, read: () => bytes });
  const documentFile = join(root, 'converted.md');
  const command = spawnSync(process.execPath, ['scripts/docx2md.mjs', selected.sourceFile, documentFile], { encoding: 'utf8' });
  assert.equal(command.status, 0, command.stderr);
  assert.equal(readFileSync(documentFile, 'utf8'), selected.conversion.markdown);
  // The fixture folder supplies an explicit test identity; no live authorization.
  const identity = resolveIntakeIdentity({ folderName: remoteFolder, fileName: originalFile, documentText: selected.conversion.markdown });
  assert.equal(identity.locationId, locationId);
  const receipt = { ...identity, slug: 'fixture', sourceStage: '01-da-implementare', sourceSha256: sha(bytes), markdownSha256: sha(selected.conversion.markdown) };
  const prepared = prepareIntakeFiles({ root, receipt, sourceFile: selected.sourceFile, documentFile });
  assert.deepEqual(readFileSync(prepared.sourceFile), bytes);
  const saved = readInboxAuthorization(root, 'fixture', identity.locationId);
  assert.equal(saved.originalFile, originalFile);
  assert.equal(assertSameDocument({ bytes, fileName: originalFile, intake: saved }), saved.markdownSha256);
  assert.deepEqual(readFileSync(source), bytes);
});
