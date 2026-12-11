import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { executeReserve, prepareReserve } from '../src/run/askai-reserve.mjs';

function fixture(t, count = 2) {
  const root = mkdtempSync(join(tmpdir(), 'askai-u9b-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactsDir = join(root, 'artifacts', 'customer');
  mkdirSync(artifactsDir, { recursive: true });
  const askaiReserve = Array.from({ length: count }, (_, index) => ({
    name: `Rinnovo ${index + 1}`,
    source_section: `${12 + index}-${18 + index}`,
    reason: 'capability non governata',
    prompt: 'Trigger: inserimento manuale. Usa il dato contrattuale richiesto nella fonte.',
  }));
  const spec = { run: 'B', askai_reserve: askaiReserve };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ L: { allowWrite: true, laneAskAi: true } }));
  return { root, artifactsDir, client: 'customer', locationId: 'L', run: 'B', spec, specPath };
}

test('scadenza vicina non avvia un tentativo e persiste la riserva parziale', async t => {
  const f = fixture(t);
  let avviati = 0;
  const now = 1_000_000;
  const deadlineMs = now + 50;
  const result = await executeReserve({
    ...f,
    deadlineAt: new Date(deadlineMs).toISOString(),
    now: () => now,
  }, async () => {
    avviati++;
    throw new Error('writer non doveva partire');
  });

  assert.equal(avviati, 0, 'un tentativo che non può finire prima della scadenza non parte');
  assert.equal(result.status, 'partial');
  assert.ok(result.finishedAt);
  const saved = JSON.parse(readFileSync(result.file));
  assert.equal(saved.status, 'partial');
  assert.ok(saved.finishedAt);
  const report = JSON.parse(readFileSync(join(f.artifactsDir, 'applied.run-BR.json')));
  assert.deepEqual(report.workflows.map(row => [row.nonTentata, row.causa]), [
    [true, 'tempo-non-tentato'],
    [true, 'tempo-non-tentato'],
  ]);
});

test('SIGTERM durante la lane chiude la riserva e distingue tentate da non tentate', async t => {
  const f = fixture(t);
  const prepared = prepareReserve(f);
  const out = join(f.artifactsDir, 'askai', 'BR', '01-rinnovo-1');
  mkdirSync(join(out, 'tentativo-1'), { recursive: true });
  writeFileSync(join(out, 'esito.json'), JSON.stringify({
    n: 1, attempted: true, ok: false, esito: 'vuoto', causa: 'timeout', tentativi: 3,
  }));

  const options = JSON.stringify({
    root: f.root,
    artifactsDir: f.artifactsDir,
    client: f.client,
    locationId: f.locationId,
    run: f.run,
    reserveRun: prepared.reserveRun,
    reserveFile: prepared.file,
  });
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const reserve = await import('./src/run/askai-reserve.mjs');
    reserve.installReserveSignalHandler(JSON.parse(process.env.U9_OPTIONS));
    process.send({ ready: true });
    setInterval(() => {}, 1000);
  `], { cwd: process.cwd(), env: { ...process.env, U9_OPTIONS: options }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await once(child, 'message');
  const exited = once(child, 'close');
  child.kill('SIGTERM');
  const [code] = await exited;
  assert.equal(code, 143);

  const saved = JSON.parse(readFileSync(prepared.file));
  assert.equal(saved.status, 'partial');
  assert.ok(saved.finishedAt);
  assert.equal(saved.interrupted.signal, 'SIGTERM');
  const report = JSON.parse(readFileSync(join(f.artifactsDir, 'applied.run-BR.json')));
  assert.equal(report.workflows[0].attempted, true);
  assert.equal(report.workflows[0].nonTentata, false);
  assert.equal(report.workflows[0].tentativi, 3);
  assert.equal(report.workflows[1].nonTentata, true);
});
