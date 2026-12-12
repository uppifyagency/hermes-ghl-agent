import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { authorAndReview } from '../src/turno/runtime.mjs';
import { AUTHOR_REFERENCE_FILES, regolaRiservaAskAI } from '../../engine/src/author/authoring.mjs';

const repo = join(import.meta.dirname, '..');
const fixtureEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const hash = text => createHash('sha256').update(text).digest('hex');
const workspace = t => {
  const root = mkdtempSync(join(tmpdir(), 'b-experiment-safety-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

for (const busyCode of [10, 20]) {
  test(`B runner rejects lease exit ${busyCode} without releasing the live owner or saving an experiment`, t => {
    const root = workspace(t);
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'src/turno'), { recursive: true });
    cpSync(join(repo, 'scripts/run-b-experiment.mjs'), join(root, 'scripts/run-b-experiment.mjs'));
    symlinkSync(join(repo, 'src/paths.mjs'), join(root, 'src/paths.mjs'));
    for (const module of ['runtime', 'state']) symlinkSync(join(repo, `src/turno/${module}.mjs`), join(root, `src/turno/${module}.mjs`));
    writeFileSync(join(root, 'live-lease'), 'existing-live-owner');
    writeFileSync(join(root, 'scripts/cron-lock.sh'), `#!/bin/bash\nprintf '%s\\n' "$1" >> calls.log\nif [ "$1" = take ]; then echo LOCK_BUSY; exit ${busyCode}; fi\nif [ "$1" = release ]; then rm live-lease; fi\nexit 0\n`);
    const result = spawnSync(process.execPath, ['scripts/run-b-experiment.mjs', '--owner', 'same-owner'], { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(readFileSync(join(root, 'live-lease'), 'utf8'), 'existing-live-owner');
    assert.equal(readFileSync(join(root, 'calls.log'), 'utf8'), 'take\n');
    assert.equal(existsSync(join(root, 'artifacts/run-b-2026-10-02/experiment.json')), false);
  });
}

test('B author uses separate logs prompt and timing records while preserving AI1 history', async t => {
  const root = workspace(t);
  const dir = join(root, 'artifacts/fixture');
  for (const path of [dir, join(root, 'specs'), join(root, 'client-docs/fixture')]) mkdirSync(path, { recursive: true });
  for (const reference of AUTHOR_REFERENCE_FILES) {
    const path = join(root, reference.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'Technical reference.\n');
  }
  const oldNames = ['turno.json', 'author.log', 'semantic-review.log', 'semantic-review-prompt.md', 'timings.jsonl'];
  for (const name of oldNames) writeFileSync(join(dir, name), `AI1 original ${name}\n`);
  const statePath = join(dir, 'turno.run-B.json');
  const turno = { slug: 'fixture', run: 'B', intake: { markdownSha256: hash('Source document.\n') } };
  writeFileSync(statePath, JSON.stringify(turno));
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), 'Source document.\n');
  const packet = { path: join(dir, 'authoring.run-B.md') };
  writeFileSync(packet.path, 'Bound B author packet.\n');
  const specPath = join(root, 'specs/fixture.run-B.json');
  const text = JSON.stringify({ run: 'B', workflows: [{ name: 'From source' }] });
  const execute = async (command, args, options) => {
    if (options.log) appendFileSync(options.log, 'B actual process output\n');
    if (args.includes('--access-log')) {
      writeFileSync(specPath, text);
      const auditPath = args[args.indexOf('--access-log') + 1];
      writeFileSync(auditPath, AUTHOR_REFERENCE_FILES.filter(row => row.required).map(reference => {
        const path = join(root, reference.path);
        const value = readFileSync(path, 'utf8');
        return JSON.stringify({ path, sha256: hash(value), offset: 1, lines: 1, total_lines: 1 });
      }).join('\n'));
    } else if (args.includes('author-check')) {
      assert.deepEqual(args, ['bin/ghl.mjs', 'author-check', '--client', 'fixture', '--state', statePath]);
    } else {
      const queryPath = args[args.indexOf('--query-file') + 1];
      assert.equal(queryPath, join(dir, 'semantic-review-prompt.run-B.md'));
      const prompt = readFileSync(queryPath, 'utf8');
      assert.ok(prompt.includes(regolaRiservaAskAI()), 'il revisore legge la stessa regola della riserva dell autore');
      const reviewPath = prompt.match(/Scrivi esclusivamente (.*?) come JSON/)[1];
      writeFileSync(reviewPath, JSON.stringify({ approved: true, specSha256: hash(text), issues: [] }));
    }
    return { code: 0, timedOut: false, elapsedMs: 10, output: '' };
  };
  const result = await authorAndReview({ root, turno, packet, statePath, execute });
  assert.equal(result.specSha256, hash(text));
  for (const name of oldNames) assert.equal(readFileSync(join(dir, name), 'utf8'), `AI1 original ${name}\n`);
  assert.equal(readFileSync(join(dir, 'author.run-B.log'), 'utf8'), 'B actual process output\n');
  assert.equal(readFileSync(join(dir, 'semantic-review.run-B.log'), 'utf8'), 'B actual process output\n');
  const metrics = readFileSync(join(dir, 'author-timings.run-B.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(metrics.map(row => row.phase), ['author', 'offline-preflight', 'semantic-review']);
  assert.ok(metrics.every(row => row.client === 'fixture' && row.run === 'B' && row.elapsedMs === 10));
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).author.status, 'approved');
});

function runnerFixture(t) {
  const root = workspace(t);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'src/turno'), { recursive: true });
  cpSync(join(repo, 'scripts/run-b-experiment.mjs'), join(root, 'scripts/run-b-experiment.mjs'));
  symlinkSync(join(repo, 'src/paths.mjs'), join(root, 'src/paths.mjs'));
  for (const module of ['runtime', 'state']) symlinkSync(join(repo, `src/turno/${module}.mjs`), join(root, `src/turno/${module}.mjs`));
  writeFileSync(join(root, 'scripts/cron-lock.sh'), '#!/bin/bash\nprintf "%s\\n" "$1" >> calls.log\nexit 0\n');
  return root;
}
const replayArgs = ['scripts/run-b-experiment.mjs', '--owner', 'fixture', '--run', 'B2', '--experiment-dir', 'artifacts/run-b2-fixture', '--clients', 'acme-sailing-crm'];

test('configurable B2 runner writes only its own experiment and requested clients', t => {
  const root = runnerFixture(t);
  const oldDir = join(root, 'artifacts/run-b-2026-10-02');
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(join(oldDir, 'experiment.json'), 'Original B failure evidence.\n');
  const result = spawnSync(process.execPath, replayArgs, { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(oldDir, 'experiment.json'), 'utf8'), 'Original B failure evidence.\n');
  const state = JSON.parse(readFileSync(join(root, 'artifacts/run-b2-fixture/experiment.json')));
  assert.equal(state.run, 'B2');
  assert.equal(state.baselineRun, 'C01');
  assert.deepEqual(state.requestedClients, ['acme-sailing-crm']);
  assert.deepEqual(state.clients.map(row => row.client), ['acme-sailing-crm']);
  assert.equal(state.clients[0].status, 'blocked');
  assert.equal(state.clients[0].writes, 0);
  assert.deepEqual(readFileSync(join(root, 'calls.log'), 'utf8').trim().split('\n'), ['take', 'worker', 'phase', 'release']);
});

test('new runs refuse existing target spec or state before taking the lease', t => {
  for (const path of ['specs/acme-plumbing.run-B2.json', 'artifacts/acme-plumbing/turno.run-B2.json']) {
    const root = runnerFixture(t);
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'Previous B2 artifact.\n');
    const args = [...replayArgs];
    args[args.indexOf('--clients') + 1] = 'acme-plumbing';
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /run state or spec already exists/);
    assert.equal(readFileSync(file, 'utf8'), 'Previous B2 artifact.\n');
    assert.equal(existsSync(join(root, 'calls.log')), false);
    assert.equal(existsSync(join(root, 'artifacts/run-b2-fixture/experiment.json')), false);
  }
});

test('historical replay requires a different run and correction evidence before taking a lease', t => {
  const root = runnerFixture(t);
  let result = spawnSync(process.execPath, [...replayArgs, '--replay-from-run', 'B2'], { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new run label/);
  result = spawnSync(process.execPath, [...replayArgs, '--replay-from-run', 'B'], { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bound correction evidence/);
  assert.equal(existsSync(join(root, 'calls.log')), false);
});

test('B2 author preserves each rejected attempt without overwriting the B state', t => {
  const root = workspace(t);
  for (const path of ['scripts', 'src/turno', 'artifacts/fixture']) mkdirSync(join(root, path), { recursive: true });
  cpSync(join(repo, 'scripts/run-b-client-author.mjs'), join(root, 'scripts/run-b-client-author.mjs'));
  symlinkSync(join(repo, 'src/turno/state.mjs'), join(root, 'src/turno/state.mjs'));
  symlinkSync(join(repo, 'src/turno/author-recovery.mjs'), join(root, 'src/turno/author-recovery.mjs'));
  writeFileSync(join(root, 'src/turno/runtime.mjs'), `export { AUTHOR_ATTEMPT_LIMIT, authorBudget } from './author-recovery.mjs';\nexport async function authorAndReview({turno,packet,statePath}) {
    if(turno.run!=='B2'||!statePath.endsWith('turno.run-B2.json')||packet.run!=='B2')throw Error('wrong-run');
    const attempts=(turno.author?.attempts??0)+1;
    turno.author={attempts,status:'writing'};
    throw Error('semantic rejection '+attempts);
  }`);
  const dir = join(root, 'artifacts/fixture');
  writeFileSync(join(dir, 'turno.run-B.json'), 'Original B attempts remain recorded.\n');
  writeFileSync(join(dir, 'turno.run-B2.json'), JSON.stringify({ slug: 'fixture', run: 'B2' }));
  writeFileSync(join(dir, 'packet.run-B2.json'), JSON.stringify({ run: 'B2' }));
  const result = spawnSync(process.execPath, ['scripts/run-b-client-author.mjs', '--client', 'fixture', '--run', 'B2'], { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 1);
  const state = JSON.parse(readFileSync(join(dir, 'turno.run-B2.json')));
  assert.equal(state.author.attempts, 4);
  assert.equal(state.author.status, 'failed');
  assert.deepEqual(state.authorFailures.map(row => [row.attempt, row.error]), [1, 2, 3, 4].map(n => [n, 'semantic rejection ' + n]));
  assert.equal(readFileSync(join(dir, 'turno.run-B.json'), 'utf8'), 'Original B attempts remain recorded.\n');
});

test('recovery evidence binds a new tested commit and rejects altered test output before lease', t => {
  const root = runnerFixture(t);
  const git = (...args) => {
    const gitEnv = fixtureEnv();
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: gitEnv });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '--quiet');
  writeFileSync(join(root, 'correction.txt'), 'Old author behavior.\n');
  git('add', 'correction.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Original behavior');
  const previousCommit = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'correction.txt'), 'Corrected author behavior.\n');
  git('add', 'correction.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'Author correction');
  const fixCommit = git('rev-parse', 'HEAD');
  const proofPath = join(root, 'artifacts/recovery.json');
  mkdirSync(dirname(proofPath), { recursive: true });
  const testText = '# tests 7\n# pass 7\n# fail 0\n';
  writeFileSync(join(root, 'artifacts/tests.log'), testText);
  writeFileSync(proofPath, JSON.stringify({ sourceRun: 'B', targetRun: 'B2', previousCommit, fixCommit, validatedOffline: true, testEvidence: { path: 'artifacts/tests.log', sha256: hash(testText) } }));
  const args = [...replayArgs, '--replay-from-run', 'B', '--recovery-evidence', 'artifacts/recovery.json'];
  writeFileSync(join(root, 'artifacts/tests.log'), 'altered');
  let result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /test evidence hash changed/);
  assert.equal(existsSync(join(root, 'calls.log')), false);
  writeFileSync(join(root, 'artifacts/tests.log'), testText);
  result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 5000, env: fixtureEnv() });
  assert.equal(result.status, 0, result.stderr);
  const state = JSON.parse(readFileSync(join(root, 'artifacts/run-b2-fixture/experiment.json')));
  assert.equal(state.sourceRun, 'B');
  assert.equal(state.codeRevision, fixCommit);
  assert.equal(state.recovery.previousCommit, previousCommit);
  assert.equal(state.recovery.sha256, hash(readFileSync(proofPath)));
});


test('hostile Git variables cannot alter sentinel or actual outer repository config', t => {
  const outer = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: repo, env: fixtureEnv(), encoding: 'utf8' });
  assert.equal(outer.status, 0, outer.stderr);
  const outerConfig = resolve(repo, outer.stdout.trim(), 'config');
  const outerBefore = readFileSync(outerConfig);
  const sentinel = workspace(t);
  const initialized = spawnSync('git', ['init', '--quiet', sentinel], { env: fixtureEnv(), encoding: 'utf8' });
  assert.equal(initialized.status, 0, initialized.stderr);
  const sentinelConfig = join(sentinel, '.git/config');
  const sentinelBefore = readFileSync(sentinelConfig);
  const hostileEnv = { ...process.env,
    GIT_DIR: join(sentinel, '.git'), GIT_WORK_TREE: sentinel,
    GIT_INDEX_FILE: join(sentinel, '.git/index'), GIT_PREFIX: 'hostile-prefix/',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' };
  delete hostileEnv.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^recovery evidence binds', 'tests/b-experiment-safety.test.mjs'], {
    cwd: repo, env: hostileEnv, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /# pass 1\b/);
  assert.match(child.stdout, /ok 1 - recovery evidence binds/);
  assert.deepEqual(readFileSync(sentinelConfig), sentinelBefore);
  assert.deepEqual(readFileSync(outerConfig), outerBefore);
});
