// Offline end to end: a fictional strategic brief goes from a local-folder queue to a delivery
// report and a review message, through the agent's adapters and the engine's public CLI.
//
//   local inbox -> intake (Location ID, markdown) -> engine author-packet -> author (stub: a
//   fixture spec) -> engine author-check (offline compile of the plan) -> delivery report in
//   the done stage -> review notifier on stdout.
//
// No GoHighLevel, Drive, Slack or model: the engine runs from a scratch copy whose only data is
// fixtures, with no session and no identity file, and the author is a file copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../src/config.mjs';
import { sourceAdapter } from '../src/adapters/source.mjs';
import { reviewNotifier } from '../src/adapters/notify.mjs';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';
import { resolveIntakeIdentity } from '../src/intake/client-intake.mjs';
import { ENGINE, stageEngine } from './helpers/workspace.mjs';

const FIXTURES = join(import.meta.dirname, 'fixtures', 'e2e');
const LOCATION = 'Ad7Kq2Mx9Pz4Lw8Rt3Vn';
const FOLDER = `Acme Dental - ${LOCATION}`;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('e2e offline: brief in the local inbox -> stub author -> engine offline plan -> delivery -> stdout notify', async (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'agent-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = parseConfig({ workspace: root, language: 'en', source: { kind: 'local', local: { path: join(root, 'queue') } },
    notify: { review: { kind: 'stdout' }, alerts: { kind: 'stdout' } } });
  const source = sourceAdapter(config);

  // 1. A consultant drops the brief in the inbox.
  source.run(['lsjson', 'fonte:01-da-implementare/']);
  mkdirSync(join(root, 'queue', 'inbox', FOLDER));
  copyFileSync(join(FIXTURES, 'acme-dental.brief.md'), join(root, 'queue', 'inbox', FOLDER, 'brief.md'));

  // 2. Intake: the folder is found, the brief read and converted, the identity resolved.
  const folders = JSON.parse(source.run(['lsjson', '--dirs-only', 'fonte:01-da-implementare/']));
  assert.deepEqual(folders.map(f => f.Name), [FOLDER]);
  const files = JSON.parse(source.run(['lsjson', '-R', '--files-only', 'fonte:01-da-implementare/']));
  assert.deepEqual(files.map(f => f.Path), [`${FOLDER}/brief.md`]);
  const bytes = source.run(['cat', `fonte:01-da-implementare/${FOLDER}/brief.md`], { encoding: 'buffer' });
  const { markdown } = convertToMarkdownSync(Buffer.from(bytes), 'brief.md');
  const identity = resolveIntakeIdentity({ folderName: FOLDER, fileName: 'brief.md', documentText: markdown });
  assert.equal(identity.locationId, LOCATION);
  assert.equal(identity.slug, 'acme-dental');
  source.run(['move', `fonte:01-da-implementare/${FOLDER}`, `fonte:02-in-corso/${FOLDER}`]);
  assert.ok(existsSync(join(root, 'queue', 'in-progress', FOLDER, 'brief.md')));

  // 3. The engine workspace: a scratch copy of the engine, the client env, the inventory fixture.
  stageEngine(root);
  // The author catalog of verified Ask AI shapes lives with the engine's fixtures; the packet cites it.
  cpSync(join(ENGINE, 'tests', 'fixtures', 'golden-askai', 'casi'), join(root, 'tests', 'fixtures', 'golden-askai', 'casi'), { recursive: true });
  const slug = identity.slug, run = 'AI1', dir = join(root, 'artifacts', slug);
  for (const path of [join(dir, 'discovery'), join(root, 'clients'), join(root, 'specs'), join(root, 'client-docs', slug)]) mkdirSync(path, { recursive: true });
  writeFileSync(join(root, 'clients', `${slug}.env`), `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=company-fixture\n`);
  const inventory = JSON.parse(readFileSync(join(ENGINE, 'tests', 'fixtures', 'inventory.json'), 'utf8'));
  inventory.location = { ...inventory.location, id: LOCATION, name: 'Acme Dental' };
  writeFileSync(join(dir, 'discovery', 'inventory.json'), JSON.stringify(inventory));
  writeFileSync(join(root, 'client-docs', slug, 'documento-operativo.md'), markdown);
  writeFileSync(join(dir, 'turno.json'), JSON.stringify({ slug, cliente: 'Acme Dental', run, intake: { locationId: LOCATION, markdownSha256: sha256(markdown) } }));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GHL|ENGINE|HERMES)_/.test(k))),
    AGENT_IDENTITY_FILE: join(root, 'no-identity.env') };
  const ghl = (...args) => spawnSync(process.execPath, [join(root, 'bin', 'ghl.mjs'), ...args, '--client', slug], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });

  // 4. The engine writes the author packet, offline.
  const packet = ghl('author-packet');
  assert.equal(packet.status, 0, packet.stdout + packet.stderr);
  const packetInfo = JSON.parse(/^AUTHOR_PACKET (.*)$/m.exec(packet.stdout)[1]);
  assert.match(readFileSync(packetInfo.path, 'utf8'), /Call back for the first visit/, 'the brief reaches the author through the packet');

  // 5. The author is a stub: the fixture spec takes the place of a model.
  copyFileSync(join(FIXTURES, 'acme-dental.spec.json'), join(root, 'specs', `${slug}.run-${run}.json`));

  // 6. The engine compiles the plan offline against the stored inventory: no session, no network.
  const check = ghl('author-check');
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const ok = JSON.parse(/^SPEC_OK (.*)$/m.exec(check.stdout)[1]);
  assert.equal(ok.workflows, 1);
  assert.equal(existsSync(join(root, '.ghl-session.json')), false, 'no session was created');
  const bound = JSON.parse(readFileSync(join(root, 'specs', `${slug}.run-${run}.json`), 'utf8'));

  // 7. Delivery: the report goes next to the brief and the folder moves to done.
  const report = [`# Acme Dental: run ${run} (dry run, nothing written to the CRM)`, '',
    ...bound.workflows.map(w => `- [${run}] ${w.name}: ${w.steps.length} step(s), trigger ${w.trigger.kind}`), ''].join('\n');
  const local = join(dir, `delivery.run-${run}.md`);
  writeFileSync(local, report);
  source.run(['copyto', local, `fonte:02-in-corso/${FOLDER}/delivery.run-${run}.md`]);
  source.run(['move', `fonte:02-in-corso/${FOLDER}`, `fonte:03-fatto/${FOLDER}`]);
  assert.equal(readFileSync(join(root, 'queue', 'done', FOLDER, `delivery.run-${run}.md`), 'utf8'), report);
  assert.deepEqual(JSON.parse(source.run(['lsjson', '--dirs-only', 'fonte:01-da-implementare/'])), [], 'the inbox is empty');

  // 8. The review message goes to stdout.
  const printed = [];
  const write = process.stdout.write;
  process.stdout.write = (chunk, ...rest) => { printed.push(String(chunk)); return true; };
  try {
    const notifier = reviewNotifier(config);
    await notifier.scrivi(notifier.channel, `Acme Dental: 1 workflow planned in draft. Report: ${join(source.describe('03-fatto'), FOLDER)}`);
  } finally { process.stdout.write = write; }
  assert.match(printed.join(''), /^\[notify:review\]\nAcme Dental: 1 workflow planned in draft\./m);
});
