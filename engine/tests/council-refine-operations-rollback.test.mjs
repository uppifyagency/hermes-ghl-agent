import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { acquireRunLock } from '../src/run/run-lock.mjs';
import { BARRIERA, cronLock, leggiLock, lockCliente } from '../src/run/locks.mjs';
// The client lock (scripts/lock.sh) needs flock(1) and /proc: Linux only, like the hosts the engine runs on.
const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) and /proc: the client lock runs on Linux only';

const repo = fileURLToPath(new URL('../', import.meta.url));
const client = 'synthetic';
const lockFile = lockCliente(client);
const envKeys = ['GHL_RUN_LOCK_OWNER', 'GHL_RUN_LOCK_MARKER_PID', 'GHL_RUN_LOCK_MARKER_TOKEN'];
function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'refine-operations-'));
  fs.mkdirSync(join(root, 'scripts'));
  fs.copyFileSync(join(repo, 'scripts/lock.sh'), join(root, 'scripts/lock.sh'));
  const saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  t.after(() => {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const failureScript = join(root, 'fail-rm.sh');
  fs.writeFileSync(failureScript, 'rm() { printf "%s\\n" "actual rm failure" >&2; return 1; }\n');
  return { root, failureScript };
}
function injectSpawn(t, intercept) {
  const original = cp.spawnSync;
  cp.spawnSync = (cmd, args, options) => intercept(cmd, args, options, () => original(cmd, args, options));
  syncBuiltinESMExports();
  t.after(() => { cp.spawnSync = original; syncBuiltinESMExports(); });
  return original;
}
function caught(fn) {
  let error;
  try { fn(); } catch (failure) { error = failure; }
  assert.ok(error, 'acquisition must fail before returning cleanup');
  return error;
}
function hooks() { return ['exit', 'SIGINT', 'SIGTERM'].map(event => process.listenerCount(event)); }
function primaryFailure(error, branch) {
  assert.equal(error instanceof AggregateError, false);
  if (branch === 'maintenance') assert.match(error.message, /manutenzione in corso/);
  else if (branch === 'marker-mutex') {
    assert.equal(error.code, 'EISDIR', 'retain the original filesystem exception properties');
    assert.match(error.path, /implement\.mutex$/);
  } else assert.match(error.message, /marcatore non acquisibile \(take\).*EISDIR/s);
}
function recoveryFailure(error, root, owner) {
  assert.equal(error instanceof AggregateError, true, 'primary AND failed rollback must reach caller');
  assert.equal(error.code, 'RUN_LOCK_ROLLBACK_FAILED');
  assert.equal(error.errors.length, 2);
  assert.equal(error.cause, error.errors[0]);
  assert.equal(error.recovery.root, root);
  assert.equal(error.recovery.lockFile, lockFile);
  assert.equal(error.recovery.owner, owner);
  assert.equal(error.recovery.clientLockHeld, 'unknown', 'failed acknowledgment must not claim release');
  assert.match(error.recovery.instructions, /owner/i);
  for (const evidence of [root, lockFile, owner, ...error.errors.map(item => item.message)]) {
    assert.equal(error.message.includes(evidence), true, `printable diagnostic must retain ${evidence}`);
  }
}

for (const branch of ['maintenance', 'marker-mutex', 'marker-helper']) {
  for (const rollbackFails of [false, true]) {
    test(`review #4 ${branch}: primary${rollbackFails ? ' plus actual shell rollback failure' : '-only, checked rollback succeeds'}`, { skip: SOLO_LINUX }, t => {
      const { root, failureScript } = fixture(t);
      let armed = true, owner, attempts = 0, releaseResult;
      const beforeHooks = hooks();
      const original = injectSpawn(t, (cmd, args, options, execute) => {
        const ours = cmd === 'bash' && args[0] === join(root, 'scripts/lock.sh') && options.env.GHL_CRON_LOCK_FILE === lockFile;
        if (ours && args[1] === 'take' && armed) {
          const result = execute();
          assert.equal(result.status, 0, 'real client acquisition precedes failure injection');
          owner = options.env.GHL_CRON_OWNER;
          assert.equal(leggiLock(root, lockFile).owner, owner);
          armed = false;
          if (branch === 'maintenance') {
            assert.equal(cronLock(root, BARRIERA, 'maintenance-parent', ['take', '-', 'manutenzione']).code, 0);
          } else {
            fs.mkdirSync(join(root, `${lockFile}.d`, branch === 'marker-mutex' ? 'implement.mutex' : 'implement.pid'));
          }
          return result;
        }
        if (ours && args[1] === 'release') {
          attempts++;
          assert.equal(options.env.GHL_CRON_OWNER, owner, 'rollback uses the acquired nonce');
          releaseResult = rollbackFails
            ? original(cmd, args, { ...options, env: { ...options.env, BASH_ENV: failureScript } })
            : execute();
          return releaseResult;
        }
        return execute();
      });
      const error = caught(() => acquireRunLock({ root, client }));
      assert.equal(attempts, 1, 'one bounded checked rollback, no silent loop');
      assert.deepEqual(hooks(), beforeHooks, 'no exit hooks existed during acquisition failure');
      for (const key of envKeys) assert.equal(process.env[key], undefined, 'failure must not create inherited ownership');
      if (branch === 'maintenance') assert.equal(leggiLock(root, BARRIERA).owner, 'maintenance-parent');
      if (rollbackFails) {
        assert.equal(releaseResult.status, 1);
        assert.match(releaseResult.stdout, /LOCK_RELEASE_FAILED/);
        assert.match(releaseResult.stderr, /actual rm failure/);
        assert.equal(leggiLock(root, lockFile).owner, owner, 'real failed removal retains client lock');
        recoveryFailure(error, root, owner);
        primaryFailure(error.errors[0], branch);
        assert.match(error.errors[1].message, /LOCK_RELEASE_FAILED/);
        // Recovery uses only diagnostic identity through the canonical owner-checked operation.
        const recovery = error.recovery;
        const released = original('bash', [join(recovery.root, 'scripts/lock.sh'), 'release'], {
          cwd: recovery.root, encoding: 'utf8', env: { ...process.env, GHL_CRON_OWNER: recovery.owner, GHL_CRON_LOCK_FILE: recovery.lockFile },
        });
        assert.equal(released.status, 0);
      } else {
        assert.equal(releaseResult.status, 0);
        primaryFailure(error, branch);
        assert.equal(error.recovery, undefined, 'successful rollback retains the original primary error');
      }
      assert.equal(leggiLock(root, lockFile), null);
      if (branch === 'maintenance') {
        assert.equal(leggiLock(root, BARRIERA).owner, 'maintenance-parent', 'client rollback never releases maintenance');
        assert.equal(cronLock(root, BARRIERA, 'maintenance-parent', ['release']).code, 0);
      }
      // A new real marker/client acquisition works after recovery, without pretending failure was success.
      const release = acquireRunLock({ root, client });
      const newOwner = process.env.GHL_RUN_LOCK_OWNER;
      // Stop the acquisition-failure release interceptor for this new acquisition.
      owner = newOwner;
      if (rollbackFails) fs.writeFileSync(failureScript, '');
      assert.equal(fs.existsSync(join(root, `${lockFile}.d/implement.pid`)), true);
      release();
      release();
      assert.equal(leggiLock(root, lockFile), null);
      assert.deepEqual(hooks(), beforeHooks);
      for (const key of envKeys) assert.equal(process.env[key], undefined);
    });
  }
}

for (const failure of ['null-status', 'throw']) {
  test(`review #4 release ${failure} retains primary plus cleanup failure and recovery identity`, { skip: SOLO_LINUX }, t => {
    const { root } = fixture(t);
    assert.equal(cronLock(root, BARRIERA, 'maintenance-parent', ['take', '-', 'manutenzione']).code, 0);
    const spawnError = Error('injected spawn failure');
    let attempts = 0;
    injectSpawn(t, (cmd, args, options, execute) => {
      if (cmd === 'bash' && args[1] === 'release') {
        attempts++;
        if (failure === 'throw') throw spawnError;
        return { status: null, stdout: '', stderr: 'injected terminated release', signal: 'SIGTERM' };
      }
      return execute();
    });
    const error = caught(() => acquireRunLock({ root, client }));
    assert.equal(attempts, 1);
    recoveryFailure(error, root, leggiLock(root, lockFile).owner);
    primaryFailure(error.errors[0], 'maintenance');
    if (failure === 'throw') assert.equal(error.errors[1], spawnError);
    else assert.match(error.errors[1].message, /injected terminated release/);
    assert.equal(leggiLock(root, BARRIERA).owner, 'maintenance-parent');
  });
}

for (const branch of ['marker-mutex', 'marker-helper']) {
  test(`review #4 inherited parent ${branch} acquisition failure never attempts client release`, { skip: SOLO_LINUX }, t => {
    const { root } = fixture(t);
    assert.equal(cronLock(root, lockFile, 'parent-owner', ['take', client, 'worker']).code, 0);
    process.env.GHL_RUN_LOCK_OWNER = 'parent-owner';
    fs.mkdirSync(join(root, `${lockFile}.d`, branch === 'marker-mutex' ? 'implement.mutex' : 'implement.pid'));
    let attempts = 0;
    const beforeHooks = hooks();
    injectSpawn(t, (cmd, args, options, execute) => {
      if (cmd === 'bash' && args[1] === 'release') attempts++;
      return execute();
    });
    primaryFailure(caught(() => acquireRunLock({ root, client })), branch);
    assert.equal(attempts, 0);
    assert.equal(leggiLock(root, lockFile).owner, 'parent-owner');
    assert.equal(process.env.GHL_RUN_LOCK_OWNER, 'parent-owner');
    assert.deepEqual(hooks(), beforeHooks);
  });
}

test('review #4 diagnostic retry cannot release a replacement owner, and blocked reacquisition does not adopt failed ownership', { skip: SOLO_LINUX }, t => {
  const { root, failureScript } = fixture(t);
  assert.equal(cronLock(root, BARRIERA, 'maintenance-parent', ['take', '-', 'manutenzione']).code, 0);
  let fail = true, attempts = 0;
  const original = injectSpawn(t, (cmd, args, options, execute) => {
    if (cmd === 'bash' && args[1] === 'release') {
      attempts++;
      if (fail) return original(cmd, args, { ...options, env: { ...options.env, BASH_ENV: failureScript } });
    }
    return execute();
  });
  const error = caught(() => acquireRunLock({ root, client }));
  recoveryFailure(error, root, leggiLock(root, lockFile).owner);
  assert.equal(process.env.GHL_RUN_LOCK_OWNER, undefined);
  assert.throws(() => acquireRunLock({ root, client }), /occupato o non acquisibile/);
  assert.equal(attempts, 1, 'a failed take must not release any lock');
  fail = false;
  const { owner } = error.recovery;
  assert.equal(cronLock(root, lockFile, owner, ['release']).code, 0);
  assert.equal(cronLock(root, lockFile, 'replacement-parent', ['take', client, 'worker']).code, 0);
  const retry = cronLock(error.recovery.root, error.recovery.lockFile, error.recovery.owner, ['release']);
  assert.equal(retry.code, 1);
  assert.match(retry.out, /LOCK_NOT_MINE/);
  assert.equal(leggiLock(root, lockFile).owner, 'replacement-parent');
  assert.equal(leggiLock(root, BARRIERA).owner, 'maintenance-parent');
});
