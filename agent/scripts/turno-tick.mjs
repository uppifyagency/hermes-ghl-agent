#!/usr/bin/env node
import { AGENT_DIR, config } from '../src/config.mjs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BARRIERA, SLOTS, lockVivo, slotVivi } from '../src/turno/locks.mjs';
import { assertNodeRuntime } from '@hermes-ghl-agent/engine';

export { FASE_MANUTENZIONE } from '../src/turno/locks.mjs';

/** La barriera e' viva: una selezione in corso, o una manutenzione, che non scade mai. */
export const activeTurnoLock = (root, opzioni = {}) => lockVivo(root, BARRIERA, opzioni);

/** Il cron non parte se la barriera e' viva o se due worker vivi tengono i due slot. */
export const cronOccupato = (root, opzioni = {}) => activeTurnoLock(root, opzioni) || slotVivi(root, opzioni) >= SLOTS;

export function runTurnoTick({ root = config().workspace, env = process.env,
  locked = () => cronOccupato(root), runtimeCheck = assertNodeRuntime,
  launch = spawn, now = Date.now, nonce = randomUUID } = {}) {
  try { runtimeCheck(); } catch (error) {
    return { status: 'blocked', block: 'node-runtime', code: 1, error: error.message };
  }
  if (locked()) return { status: 'busy', code: 0 };
  const owner = `tick-${now()}-${nonce()}`;
  const dir = join(root, 'artifacts', 'turni');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${owner}.log`);
  const fd = openSync(log, 'a', 0o600);
  let child;
  try {
    child = launch(process.execPath, [join(AGENT_DIR, 'scripts/turno-worker.mjs'), '--owner', owner], {
      cwd: root, detached: true, stdio: ['ignore', fd, fd], env: { ...env, GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner },
    });
    child.on('error', () => { process.exitCode = 1; });
    child.unref();
  } finally { closeSync(fd); }
  return { status: 'started', owner, pid: child.pid, log, code: 0 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const result = runTurnoTick();
  console.log(JSON.stringify(result));
  process.exitCode = result.code;
}
