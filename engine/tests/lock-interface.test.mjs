// acquireRunLock takes any object with the Lock shape (locks.mjs). These cases stop before
// the implement marker, so they need neither flock(1) nor /proc and run on every platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acquireRunLock } from '../src/run/run-lock.mjs';
import { BARRIERA, lockCliente } from '../src/run/locks.mjs';

function memoryLock({ takeCode = 0, barrier = null } = {}) {
  const calls = [];
  return {
    calls,
    run: (file, owner, args) => { calls.push([file, args[0]]); return { code: args[0] === 'take' ? takeCode : 0, out: takeCode ? 'LOCK_BUSY' : '' }; },
    read: (file) => (file === BARRIERA ? barrier : null),
    alive: (file) => file === BARRIERA && Boolean(barrier),
  };
}

test('a busy client lock refuses the run through the injected Lock', () => {
  const lock = memoryLock({ takeCode: 20 });
  assert.throws(() => acquireRunLock({ root: '/nonexistent', client: 'acme-dental', lock }), /run lock occupato o non acquisibile: LOCK_BUSY/);
  assert.deepEqual(lock.calls, [[lockCliente('acme-dental'), 'take']]);
});

test('a live maintenance barrier refuses writes and releases the client lock it just took', () => {
  const lock = memoryLock({ barrier: { file: BARRIERA, owner: 'ops', fase: 'manutenzione-deploy' } });
  assert.throws(() => acquireRunLock({ root: '/nonexistent', client: 'acme-dental', lock }), /manutenzione in corso/);
  assert.deepEqual(lock.calls, [[lockCliente('acme-dental'), 'take'], [lockCliente('acme-dental'), 'release']]);
  assert.equal(process.env.GHL_RUN_LOCK_OWNER, undefined);
});
