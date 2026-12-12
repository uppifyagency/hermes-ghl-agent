import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readIntakeSource, IntakeSourceReadError } from '../src/intake/source-transport.mjs';

const readFailure = (extra = {}) => Object.assign(new Error('private backend detail'), extra);
function failure(error, { maxBytes = 1024 } = {}) {
  const diagnostics = [];
  let tick = 100;
  let caught;
  try { readIntakeSource({ read: () => { throw error; }, maxBytes, now: () => tick += 20, record: row => diagnostics.push(row) }); }
  catch (e) { caught = e; }
  assert.ok(caught instanceof IntakeSourceReadError);
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(caught.diagnostics, diagnostics[0]);
  assert.equal(caught.diagnostics.elapsedMs, 20);
  return caught;
}

test('source transport returns exact bytes and reports counts without content', () => {
  const bytes = Buffer.from('private document');
  const diagnostics = [];
  const result = readIntakeSource({ read: () => bytes, maxBytes: bytes.length, record: row => diagnostics.push(row) });
  assert.equal(result, bytes);
  assert.equal(diagnostics[0].stdoutBytes, bytes.length);
  assert.equal(diagnostics[0].kind, 'success');
  assert.ok(!JSON.stringify(diagnostics).includes('private'));
});

for (const code of ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN']) test(`source transport ${code} is transient and discards partial bytes`, () => {
  const error = failure(readFailure({ code, pid: 1234, signal: 'SIGKILL', stdout: Buffer.from('private document'), stderr: Buffer.from('private backend detail') }));
  assert.equal(error.kind, 'transient');
  assert.equal(error.diagnostics.pid, 1234);
  assert.equal(error.diagnostics.errorCode, code);
  assert.equal(error.diagnostics.stdoutBytes, 16);
  assert.ok(!JSON.stringify(error).includes('private'));
  assert.ok(!error.message.includes('private'));
});

for (const stderr of ['backend: i/o timeout', 'googleapi: Error 503: Service Unavailable', 'googleapi: Error 403: Quota exceeded, rateLimitExceeded']) test(`source transport recognized retryable backend response: ${stderr}`, () => {
  assert.equal(failure(readFailure({ status: 1, stderr: Buffer.from(stderr) })).kind, 'transient');
});

for (const extra of [
  { code: 'EACCES' },
  { stderr: Buffer.from('googleapi: Error 401: Unauthorized; rateLimitExceeded') },
  { stderr: Buffer.from('googleapi: Error 403: Forbidden') },
  { signal: 'SIGKILL' },
  { status: 1, stderr: Buffer.from('unclassified backend problem') },
]) test(`source transport unknown or denied failures stay closed: ${extra.code ?? extra.signal ?? extra.stderr}`, () => {
  assert.equal(failure(readFailure(extra)).kind, 'permanent');
});

test('source transport ENOBUFS and real byte overflow are limits, not retryable network errors', () => {
  assert.equal(failure(readFailure({ code: 'ENOBUFS' })).kind, 'limit');
  assert.throws(() => readIntakeSource({ read: () => Buffer.alloc(11), maxBytes: 10 }), e => e instanceof IntakeSourceReadError && e.kind === 'limit');
});

for (const [name, stderr, kind] of [
  ['documento.txt', 'backend: unexpected failure', 'permanent'],
  ['HTTP 503.txt', 'backend: unexpected failure', 'permanent'],
  ['documento.txt', 'backend: i/o timeout', 'transient'],
  ['Forbidden.txt', 'backend: i/o timeout', 'transient'],
]) test(`source transport ignores command filename ${name} for ${stderr}`, () => {
  let error;
  try {
    execFileSync(process.execPath, ['-e', 'process.stderr.write(process.argv[1]); process.exit(1);', stderr, name], { encoding: 'buffer', timeout: 1000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (cause) { error = cause; }
  assert.ok(error);
  assert.ok(error.message.includes(name), 'il processo reale include il nome nel messaggio del comando');
  assert.equal(failure(error).kind, kind);
});

test('source transport validates byte budget before reading and diagnostic failures never repeat a read', () => {
  let calls = 0;
  assert.throws(() => readIntakeSource({ read: () => { calls++; }, maxBytes: -1 }));
  assert.equal(calls, 0);
  const bytes = Buffer.from('valid');
  assert.equal(readIntakeSource({ read: () => { calls++; return bytes; }, maxBytes: 100, record: () => { throw new Error('log unavailable'); } }), bytes);
  assert.equal(calls, 1);
});
