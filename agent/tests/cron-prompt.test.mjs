import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/cron-prompt-sync.mjs');
const SOURCE = readFileSync(join(ROOT, 'docs/cron-prompt.md'), 'utf8');

function check(job, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-gate-'));
  const jobs = join(dir, 'jobs.json');
  writeFileSync(jobs, JSON.stringify({ jobs: [job] }));
  try {
    return spawnSync(process.execPath, [SCRIPT, 'check', ...args], {
      cwd: ROOT,
      env: { ...process.env, GHL_CRON_JOB: job.id, GHL_CRON_JOBS: jobs },
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const base = { id: 'fixture-job', prompt: SOURCE, enabled: true, state: 'scheduled', schedule: { expr: '*/5 * * * *' } };

test('prompt gate: contenuto e stato completi passano', () => {
  assert.equal(check(base).status, 0);
});

/*
 * Il gancio pre-commit chiede una cosa sola: che il file e il job vivo dicano la
 * stessa cosa. Un prompt divergente committato e' una bugia nel repo, e questo
 * resta bloccante.
 */
test('prompt gate: un prompt divergente blocca sempre', () => {
  assert.notEqual(check({ ...base, prompt: SOURCE + '\nriga in piu\'\n' }).status, 0);
  assert.notEqual(check({ ...base, prompt: 'tutt\'altro' }).status, 0);
});

/*
 * La pausa invece e' uno stato scelto, non un guasto: `push` la rimette apposta
 * dopo `cron edit`, che la toglierebbe. Finche' `check` la trattava come un
 * errore, il prompt non era committabile mentre il job era fermo — e le due meta'
 * dello stesso strumento si contraddicevano.
 */
test('prompt gate: job fermo ma allineato passa, e lo dice', () => {
  for (const job of [
    { ...base, enabled: false },
    { ...base, state: 'paused' },
    { ...base, schedule: { expr: '0 * * * *' } },
  ]) {
    const esito = check(job);
    assert.equal(esito.status, 0);
    assert.match(esito.stdout, /NON sta girando/);
  }
});

/** Chi vuole davvero il cancello pieno lo chiede: e' il caso di un preflight operativo. */
test('prompt gate: --require-running blocca il job fermo', () => {
  assert.notEqual(check({ ...base, enabled: false }, ['--require-running']).status, 0);
  assert.notEqual(check({ ...base, state: 'paused' }, ['--require-running']).status, 0);
  assert.notEqual(check({ ...base, schedule: { expr: '0 * * * *' } }, ['--require-running']).status, 0);
  assert.equal(check(base, ['--require-running']).status, 0);
});

/*
 * Un job no_agent non ha un modello che legga il prompt: Hermes esegue solo lo script.
 * Il testo incorporato e quello del file possono divergere senza che il cron cambi, e
 * il controllo lo dice invece di fermare il commit o il health check.
 */
test("prompt gate: job no_agent con il prompt incorporato diverso passa, e lo dice", () => {
  const esito = check({ ...base, no_agent: true, script: "ghl-implementation-tick.sh", prompt: "testo vecchio" });
  assert.equal(esito.status, 0);
  assert.match(esito.stdout, /no_agent/);
  assert.notEqual(check({ ...base, no_agent: false, prompt: "testo vecchio" }).status, 0);
});
