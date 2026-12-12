#!/usr/bin/env node
// Build mode of the spec author, outside the worker: the same author and the same independent
// review the worker runs, without apply. `packet` and `check` are engine commands
// (`ghl author-packet`, `ghl author-check`); the LLM author is the agent's job.
//
//   node agent/scripts/authoring.mjs build --client <slug> [--state <turno.json>]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { acquireRunLock, assertClientSlug, authorStatePath, writeAuthoringPacket, writeJsonAtomic } from '@hermes-ghl-agent/engine';
import { config } from '../src/config.mjs';
import { buildAndReview } from '../src/turno/runtime.mjs';

const root = config().workspace;
const { values, positionals } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: { client: { type: 'string' }, state: { type: 'string' } } });
if (positionals[0] !== 'build' || !values.client) {
  console.error('usage: node agent/scripts/authoring.mjs build --client <slug> [--state <turno.json>]');
  process.exit(64);
}
const slug = assertClientSlug(values.client);
// The engine's author functions read the client binding from the environment, as `ghl` sets it.
const clientEnv = join(root, 'clients', `${slug}.env`);
if (!existsSync(clientEnv)) throw new Error(`clients/${slug}.env missing in the workspace`);
process.env.GHL_CLIENT = slug;
process.env.GHL_LOCATION_ID = parseEnv(readFileSync(clientEnv, 'utf8')).GHL_LOCATION_ID;

let turno, buildStarted = false;
const releaseBuild = acquireRunLock({ root, client: slug, phase: 'authoring' });
try {
  const statePath = authorStatePath(root, slug, values.state);
  turno = JSON.parse(readFileSync(statePath, 'utf8'));
  if (turno.slug !== slug) throw new Error('turno non legato al cliente esplicito');
  const manifestPath = join(root, 'artifacts', slug, `run-manifest.run-${turno.run}.json`);
  const applied = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).phases?.apply : null;
  if (turno.fasi?.apply || turno.worker?.implementationRequested || applied?.evidence?.present) throw new Error('run gia applicata: usare una revisione esplicita');
  buildStarted = true;
  const inventory = JSON.parse(readFileSync(join(root, 'artifacts', slug, 'discovery', 'inventory.json'), 'utf8'));
  turno.authoringPacket = await writeAuthoringPacket({ root, turno, inventory });
  writeJsonAtomic(statePath, turno);
  turno = await buildAndReview({ root, turno, packet: turno.authoringPacket, statePath: values.state ?? null });
  console.log('AUTHOR_APPROVED ' + JSON.stringify({ specPath: join(root, 'specs', `${slug}.run-${turno.run}.json`), reviewPath: turno.author.reviewPath,
    specSha256: turno.author.specSha256, partial: turno.author.semanticExecution?.partial ?? false, approvedWorkflows: turno.author.semanticExecution?.approved?.length ?? null }));
} catch (error) {
  if (turno && buildStarted) {
    const statePath = authorStatePath(root, slug, values.state);
    turno = JSON.parse(readFileSync(statePath, 'utf8'));
    turno.author ??= {}; turno.author.status = 'failed'; turno.author.error = error.message;
    writeJsonAtomic(statePath, turno);
  }
  console.log(`SPEC_ERRATO ${error.message}`);
  process.exitCode = 1;
} finally { releaseBuild?.(); }
