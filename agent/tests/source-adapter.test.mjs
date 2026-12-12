// Source adapter (src/adapters/source.mjs): the local folder speaks the same rclone subset the
// worker uses, and the Drive kind maps logical stages to the configured folder names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLogical, sourceAdapter } from '../src/adapters/source.mjs';
import { parseConfig } from '../src/config.mjs';

function local(t) {
  const root = mkdtempSync(join(tmpdir(), 'source-local-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = parseConfig({ workspace: root, source: { kind: 'local', local: { path: join(root, 'queue') } } });
  return { root, queue: join(root, 'queue'), src: sourceAdapter(config) };
}

test('local: inbox, in-progress and done are the default stage folders', t => {
  const { queue, src } = local(t);
  assert.deepEqual(JSON.parse(src.run(['lsjson', '--dirs-only', 'fonte:01-da-implementare/'])), []);
  for (const name of ['inbox', 'in-progress', 'done']) assert.ok(isDir(join(queue, name)), name);
});
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

test('local: lsjson lists folders and files with stable ids, sizes and md5', t => {
  const { queue, src } = local(t);
  src.run(['lsjson', 'fonte:01-da-implementare/']);
  mkdirSync(join(queue, 'inbox', 'Acme Dental - LOC1'));
  writeFileSync(join(queue, 'inbox', 'Acme Dental - LOC1', 'brief.md'), '# Brief\n');
  writeFileSync(join(queue, 'inbox', 'Acme Dental - LOC1', '.DS_Store'), 'x');
  const dirs = JSON.parse(src.run(['lsjson', '--dirs-only', 'fonte:01-da-implementare/']));
  assert.deepEqual(dirs.map(d => [d.Name, d.IsDir]), [['Acme Dental - LOC1', true]]);
  const files = JSON.parse(src.run(['lsjson', '-R', '--files-only', '--hash', '--hash-type', 'md5', 'fonte:01-da-implementare/']));
  assert.deepEqual(files.map(f => [f.Path, f.Size, f.Hashes.md5]), [['Acme Dental - LOC1/brief.md', 8, createHash('md5').update('# Brief\n').digest('hex')]], 'dot files are skipped');
  assert.match(files[0].ID, /^local-/);
});

test('local: move keeps the folder id, like a Drive move; a homonym at the destination is refused', t => {
  const { queue, src } = local(t);
  src.run(['lsjson', 'fonte:01-da-implementare/']);
  mkdirSync(join(queue, 'inbox', 'Client'));
  writeFileSync(join(queue, 'inbox', 'Client', 'brief.md'), 'x');
  const before = JSON.parse(src.run(['lsjson', '--dirs-only', 'fonte:01-da-implementare/']))[0].ID;
  src.run(['move', 'fonte:01-da-implementare/Client', 'fonte:02-in-corso/Client [AI1]', '--delete-empty-src-dirs']);
  const after = JSON.parse(src.run(['lsjson', '--dirs-only', 'fonte:02-in-corso/']));
  assert.deepEqual(after.map(d => [d.Name, d.ID]), [['Client [AI1]', before]]);
  mkdirSync(join(queue, 'done', 'Client [AI1]'));
  assert.throws(() => src.run(['move', 'fonte:02-in-corso/Client [AI1]', 'fonte:03-fatto/Client [AI1]']), /never merges/);
});

test('local: cat returns bytes, copyto overwrites in place (same id) and honours --ignore-existing, deletefile removes', t => {
  const { root, queue, src } = local(t);
  src.run(['lsjson', 'fonte:01-da-implementare/']);
  const file = join(root, 'review.md'); writeFileSync(file, 'v1');
  src.run(['copyto', file, 'fonte:03-fatto/Client/review.md']);
  const id = JSON.parse(src.run(['lsjson', 'fonte:03-fatto/Client/']))[0].ID;
  writeFileSync(file, 'v2');
  src.run(['copyto', file, 'fonte:03-fatto/Client/review.md', '--ignore-existing']);
  assert.equal(src.run(['cat', 'fonte:03-fatto/Client/review.md']).toString(), 'v1');
  src.run(['copyto', file, 'fonte:03-fatto/Client/review.md']);
  assert.deepEqual(src.run(['cat', 'fonte:03-fatto/Client/review.md'], { encoding: 'utf8' }), 'v2');
  assert.equal(JSON.parse(src.run(['lsjson', 'fonte:03-fatto/Client/']))[0].ID, id);
  src.run(['deletefile', 'fonte:03-fatto/Client/review.md']);
  assert.deepEqual(JSON.parse(src.run(['lsjson', 'fonte:03-fatto/Client/'])), []);
  assert.ok(isDir(join(queue, 'done', 'Client')));
});

test('local: missing paths fail like rclone, and a path cannot leave its stage', t => {
  const { src } = local(t);
  assert.throws(() => src.run(['lsjson', 'fonte:02-in-corso/absent/']), e => /directory not found/.test(e.stderr.toString()));
  assert.throws(() => src.run(['cat', 'fonte:02-in-corso/x/absent.md']), /object not found/);
  assert.throws(() => src.run(['cat', 'fonte:02-in-corso/../../etc/passwd']), /escapes the stage/);
  assert.throws(() => src.run(['lsf', 'fonte:02-in-corso/']), /not supported/);
});

test('drive: logical stages become the configured remote, root and folder names', () => {
  const seen = [];
  const config = parseConfig({ source: { kind: 'drive', drive: { remote: 'gdrive', root: 'Agency/GHL' }, stages: { todo: 'To do', doing: 'Doing', done: 'Done' } } });
  const src = sourceAdapter(config, { exec: (cmd, args) => { seen.push([cmd, ...args]); return '[]'; } });
  src.run(['move', 'fonte:01-da-implementare/Client', 'fonte:02-in-corso/Client', '--delete-empty-src-dirs']);
  src.run(['copyto', '/tmp/x.md', 'fonte:03-fatto/Client/review.md']);
  assert.deepEqual(seen, [
    ['rclone', 'move', 'gdrive:Agency/GHL/To do/Client', 'gdrive:Agency/GHL/Doing/Client', '--delete-empty-src-dirs'],
    ['rclone', 'copyto', '/tmp/x.md', 'gdrive:Agency/GHL/Done/Client/review.md'],
  ]);
  assert.equal(src.folderLink('abc'), 'https://drive.google.com/drive/folders/abc');
});

test('logical paths: only the three stage ids exist', () => {
  assert.deepEqual(parseLogical('fonte:02-in-corso/A/b.md'), { stage: '02-in-corso', rest: 'A/b.md' });
  assert.equal(parseLogical('/tmp/file'), null);
  assert.throws(() => parseLogical('fonte:04-altro/x'), /unknown queue stage/);
});
