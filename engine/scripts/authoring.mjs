// Offline author tools: `packet` writes the local packet an author (human or LLM) needs to
// write a spec; `check` validates and binds the written spec. Neither calls the CRM.
// Building the spec with an LLM (`build`) belongs to the agent, not the engine.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { assertClientSlug, assertExistingPathInside } from '../src/paths.mjs';
import { writeAuthoringPacket, validateAuthoredSpec, authorStatePath } from '../src/author/authoring.mjs';
import { writeJsonAtomic } from '../src/runtime/state.mjs';

const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
const slug = assertClientSlug(process.env.GHL_CLIENT);
const { values } = parseArgs({ args: process.argv.slice(3), options: { state: { type: 'string' } } });

try {
  const turno = JSON.parse(readFileSync(authorStatePath(root, slug, values.state), 'utf8'));
  if (turno.slug !== slug) throw new Error('author state is bound to a different client');
  if (process.argv[2] === 'packet') {
    const inventory = JSON.parse(readFileSync(join(root, 'artifacts', slug, 'discovery', 'inventory.json'), 'utf8'));
    const packet = await writeAuthoringPacket({ root, turno, inventory });
    console.log(`AUTHOR_PACKET ${JSON.stringify(packet)}`);
  } else if (process.argv[2] === 'check') {
    const specFile = assertExistingPathInside(root, join(root, 'specs', `${slug}.run-${turno.run}.json`), 'spec');
    const spec = JSON.parse(readFileSync(specFile, 'utf8'));
    const result = await validateAuthoredSpec({ root, turno, spec });
    const avvisi = (result.warnings ?? []).map((warning) => `\nAVVISO ${warning}`).join('');
    if (result.unavailable) {
      console.log(`CONTROLLO_NON_ESEGUIBILE\n${result.errors.join('\n')}`);
      process.exitCode = 2;
    } else if (!result.ok) {
      console.log(`SPEC_ERRATO\n${result.errors.join('\n')}${avvisi}\nREQUISITI ${JSON.stringify(result.requirementIds ?? null)}`);
      process.exitCode = 1;
    } else {
      writeJsonAtomic(specFile, result.boundSpec);
      console.log(`SPEC_OK ${JSON.stringify({ file: specFile, workflows: result.boundSpec.workflows.length })}${avvisi}`);
    }
  } else throw new Error('authoring: command must be packet or check');
} catch (error) {
  console.log(`SPEC_ERRATO ${error.message}`);
  process.exitCode = 1;
}
