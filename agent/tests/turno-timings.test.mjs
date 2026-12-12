import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendTiming, MAX_TIMING_BYTES } from '../src/turno/timings.mjs';

const records = file => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ghl-timings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'timings.jsonl');
}

test('limite di default 1 MiB; seconda rotazione sostituisce il solo archivio', t => {
  assert.equal(MAX_TIMING_BYTES, 1024 * 1024);
  const file = fixture(t);
  for (let id = 0; id < 3; id++) appendTiming(file, { id, text: 'è'.repeat(40) }, { maxBytes: 160 });
  assert.deepEqual(records(file).map(r => r.id), [2]);
  assert.deepEqual(records(`${file}.1`).map(r => r.id), [1]);
  assert.ok(statSync(file).size <= 160);
  assert.ok(statSync(`${file}.1`).size <= 160);
  assert.deepEqual(readdirSync(join(file, '..')).sort(), ['timings.jsonl', 'timings.jsonl.1', 'timings.jsonl.lock']);
});

test('vecchio log enorme viene limitato a righe JSON UTF8 complete nella coda', t => {
  const file = fixture(t);
  const old = Array.from({ length: 2000 }, (_, id) => JSON.stringify({ id, text: '雪è'.repeat(30) }) + '\n').join('');
  writeFileSync(file, old);
  appendTiming(file, { id: 'nuovo' }, { maxBytes: 1024 });
  const archived = records(`${file}.1`);
  assert.ok(archived.length > 0);
  assert.equal(archived.at(-1).id, 1999);
  assert.ok(archived.every(r => r.text === '雪è'.repeat(30)));
  assert.ok(statSync(`${file}.1`).size <= 1024);
  assert.deepEqual(records(file), [{ id: 'nuovo' }]);
});

test('una singola riga vecchia oltre il limite non finisce nell archivio', t => {
  const file = fixture(t);
  writeFileSync(file, JSON.stringify({ text: 'x'.repeat(10000) }) + '\n');
  appendTiming(file, { id: 1 }, { maxBytes: 1024 });
  assert.equal(statSync(`${file}.1`).size, 0);
  assert.deepEqual(records(file), [{ id: 1 }]);
});

test('due processi reali serializzano misura rotazione e append vicino alla soglia', async t => {
  const file = fixture(t);
  const seed = Array.from({ length: 30 }, (_, id) => JSON.stringify({ id: `seed-${id}`, text: 'x'.repeat(100) }) + '\n').join('');
  writeFileSync(file, seed);
  const module = new URL('../src/turno/timings.mjs', import.meta.url).href;
  const worker = name => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', `import { appendTiming } from ${JSON.stringify(module)};
      for (let i = 0; i < 8; i++) appendTiming(process.argv[1], {id: process.argv[2] + i, text: '雪'.repeat(30)}, {maxBytes: 4096});`, file, name]);
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr)));
  });
  await Promise.all([worker('a'), worker('b')]);
  for (const path of [file, `${file}.1`]) assert.ok(statSync(path).size <= 4096);
  const all = [...records(`${file}.1`), ...records(file)].map(r => r.id);
  assert.equal(new Set(all).size, all.length);
  for (const name of ['a', 'b']) for (let i = 0; i < 8; i++) assert.ok(all.includes(name + i), name + i);
  for (let i = 0; i < 30; i++) assert.ok(all.includes(`seed-${i}`));
});

test('coda esattamente un byte oltre soglia rispetta il limite anche nell archivio preesistente', t => {
  const file = fixture(t);
  const line = JSON.stringify({ text: 'x'.repeat(1013) }) + '\n';
  assert.equal(Buffer.byteLength(line), 1025);
  writeFileSync(file, line);
  appendTiming(file, { id: 1 }, { maxBytes: 1024 });
  assert.ok(statSync(`${file}.1`).size <= 1024);
  writeFileSync(`${file}.1`, line);
  appendTiming(file, { id: 2 }, { maxBytes: 1024 });
  assert.ok(statSync(`${file}.1`).size <= 1024);
  assert.deepEqual(records(file), [{ id: 1 }, { id: 2 }]);
});

test('una riga completa esattamente della soglia resta nell archivio dopo il prefisso', t => {
  const file = fixture(t);
  const last = JSON.stringify({ text: 'x'.repeat(1012) }) + '\n';
  assert.equal(Buffer.byteLength(last), 1024);
  writeFileSync(file, JSON.stringify({ id: 'prefix' }) + '\n' + last);
  appendTiming(file, { id: 'nuovo' }, { maxBytes: 1024 });
  assert.equal(readFileSync(`${file}.1`, 'utf8'), last);
  assert.deepEqual(records(file), [{ id: 'nuovo' }]);
});
