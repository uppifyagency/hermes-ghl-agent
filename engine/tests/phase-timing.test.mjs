import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startPhase, recordPhaseTiming } from '../src/run/phase-timing.mjs';
test('timing conserva esito, run e intervallo senza comando o credenziali',t=>{
  const artifactsDir=mkdtempSync(join(tmpdir(),'phase-timing-'));
  t.after(()=>rmSync(artifactsDir,{recursive:true,force:true}));
  recordPhaseTiming({artifactsDir,client:'customer',run:'B',phase:'review',start:startPhase(),code:3,manifestId:'m'});
  const row=JSON.parse(readFileSync(join(artifactsDir,'phase-timings.run-B.jsonl'),'utf8'));
  assert.equal(row.code,3);assert.equal(row.client,'customer');assert.equal(row.run,'B');assert.equal(row.manifestId,'m');
  assert.ok(row.elapsedMs>=0);assert.ok(Date.parse(row.finishedAt)>=Date.parse(row.startedAt));
  assert.equal(row.command,undefined);
});
