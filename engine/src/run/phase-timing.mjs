import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export function startPhase() {
  return { startedAt: new Date().toISOString(), started: performance.now() };
}
export function recordPhaseTiming({ artifactsDir, client, run, phase, start, code, manifestId = null }) {
  const row = { schemaVersion: 1, client, run, phase, manifestId, pid: process.pid,
    startedAt: start.startedAt, finishedAt: new Date().toISOString(),
    elapsedMs: performance.now() - start.started, code };
  mkdirSync(artifactsDir, { recursive: true });
  appendFileSync(join(artifactsDir, `phase-timings.run-${run}.jsonl`), JSON.stringify(row) + '\n', { mode: 0o600 });
  return row;
}
