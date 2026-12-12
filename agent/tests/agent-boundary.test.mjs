// The agent uses the engine only through its public surface (engine/index.mjs, the `ghl` CLI),
// and the engine's recovery action agrees with the agent's queue table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { AGENT_DIR } from '../src/config.mjs';
import { SALTA_WORKFLOW, azionePiano as azioneEngine } from '@hermes-ghl-agent/engine';
import { ATTESE } from '../src/turno/attese.mjs';

const walk = dir => readdirSync(dir).flatMap(name => {
  const p = join(dir, name);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.mjs') ? [p] : [];
});

test('agent code imports the engine only as @hermes-ghl-agent/engine', () => {
  const offenders = [];
  for (const file of [...walk(join(AGENT_DIR, 'src')), ...walk(join(AGENT_DIR, 'scripts'))]) {
    const text = readFileSync(file, 'utf8');
    for (const [, spec] of text.matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      if (spec.startsWith('@hermes-ghl-agent/engine/') || /(^|\/)engine\//.test(spec)) offenders.push(`${relative(AGENT_DIR, file)}: ${spec}`);
      if (spec.startsWith('.') && !resolve(file, '..', spec).startsWith(AGENT_DIR + '/')) offenders.push(`${relative(AGENT_DIR, file)}: ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('proof: a deep engine import would be caught', () => {
  const text = "import { x } from '../../engine/src/run/manifest.mjs';";
  assert.ok([...text.matchAll(/(?:from\s*|import\s*\(\s*)['"]([^'"]+)['"]/g)].some(([, s]) => /(^|\/)engine\//.test(s)));
});

test('the engine skips exactly the workflows the agent queue says to skip', () => {
  const agent = Object.entries(ATTESE).filter(([, r]) => r.uscita === 'salta_workflow').map(([k]) => k).sort();
  assert.deepEqual([...SALTA_WORKFLOW].sort(), agent);
  const plan = { action: 'wait', blocked: [{ attesa: 'drift' }], decisions: [{ action: 'reuse' }] };
  assert.equal(azioneEngine(plan), 'deliver_partial');
  assert.equal(azioneEngine({ ...plan, blocked: [{ attesa: 'corrective_cooldown' }] }), 'wait');
});
