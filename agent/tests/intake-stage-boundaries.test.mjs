import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'intake-stage-boundary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const bytes = Buffer.from('hello');
test('staging refuses ancestor symlinks before any destination write', t => {
  const root = fixture(t), real = join(root, 'real'), alias = join(root, 'alias');
  mkdirSync(join(real, 'stage'), { recursive: true }); symlinkSync(real, alias);
  assert.throws(() => stageIntakeSources({ stage: join(alias, 'stage'), folderName: 'Cliente',
    entries: [{ rel: 'source', size: bytes.length }], read: () => bytes }), /symlink/i);
  assert.equal(existsSync(join(real, 'stage', 'source')), false, 'refusal must precede writing through an ancestor symlink');
});
test('staging validates a late NOTE destination before writing the source', t => {
  const root = fixture(t), stage = join(root, 'stage'); mkdirSync(stage);
  const noteTarget = join(root, 'outside-note'); symlinkSync(noteTarget, join(stage, 'NOTE.md'));
  assert.throws(() => stageIntakeSources({ stage, folderName: 'Cliente',
    entries: [{ rel: 'source', size: bytes.length }, { rel: 'NOTE.md', size: 4 }],
    read: name => name === 'NOTE.md' ? Buffer.from('note') : bytes }), /symlink/i);
  assert.equal(existsSync(join(stage, 'source')), false, 'invalid later destination must not leave earlier writes');
  assert.equal(existsSync(noteTarget), false);
});
test('staging positive control persists clean regular source and note', t => {
  const root = fixture(t), stage = join(root, 'stage'); mkdirSync(stage);
  const result = stageIntakeSources({ stage, folderName: 'Cliente',
    entries: [{ rel: 'source', size: bytes.length }, { rel: 'NOTE.md', size: 4 }],
    read: name => name === 'NOTE.md' ? Buffer.from('note') : bytes });
  assert.equal(result.originalFile, 'source');
  assert.deepEqual(readFileSync(result.sourceFile), bytes);
  assert.equal(readFileSync(join(stage, 'NOTE.md'), 'utf8'), 'note');
});
