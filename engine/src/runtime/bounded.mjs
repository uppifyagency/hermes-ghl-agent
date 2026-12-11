// Runs a child process with a hard timeout, killing its whole process group on expiry.
// Moved here from the agent runtime so the engine does not import agent code.
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';

export const BOUNDED_TIMEOUT_MS = 240_000;

export async function runBounded(command, args, { cwd, env = process.env, log, timeoutMs = BOUNDED_TIMEOUT_MS } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('timeout positivo obbligatorio');
  const started = Date.now();
  const fd = log ? openSync(log, 'a', 0o600) : null;
  const child = spawn(command, args, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', fd ?? 'pipe', fd ?? 'pipe'] });
  let output = '';
  if (!log) {
    child.stdout.on('data', data => { output = (output + data).slice(-200000); });
    child.stderr.on('data', data => { output = (output + data).slice(-200000); });
  }
  let timedOut = false;
  let finished = false;
  let grace;
  const signal = value => {
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, value); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    signal('SIGTERM');
    grace = setTimeout(() => signal('SIGKILL'), 2000);
  }, timeoutMs);
  return await new Promise(resolve => {
    const finish = result => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!timedOut) clearTimeout(grace);
      if (fd !== null) closeSync(fd);
      resolve({ ...result, timedOut, elapsedMs: Date.now() - started, pid: child.pid, output });
    };
    child.once('error', error => finish({ code: null, error: error.message }));
    child.once('close', (code, signal) => finish({ code, signal }));
  });
}
