import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
process.env.GHL_LOCATION_ID = 'synthetic-offline-location';
globalThis.fetch = () => { throw new Error('Network forbidden in offline test'); };
const { risolviSegreti } = await import('../../engine/src/compile/azioni/famiglia3-strumenti.mjs');
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
const marker = name => `[REDACTED:env:${name}]`;
const env = { GHL_PIT: 'synthetic-pipeline-sentinel', CLIENT_KEY: 'synthetic-action-sentinel' };
for (const type of ['email', 'sms', 'chatgpt', 'google_analytics']) {
  for (const field of ['body', 'html', 'subject', 'promptText']) {
  test(`#1 rejects noncredential placeholder on ${type}.${field}`, () => {
    assert.throws(() => risolviSegreti([{ type, attributes: { [field]: marker('CLIENT_KEY') } }], env), /segreto|segnaposto/i);
  });
  }
}
for (const [type, key] of [['chatgpt', 'apiKey'], ['google_analytics', 'api_secret']]) {
  test(`#1 rejects pipeline env in authorized ${type} credential`, () => {
    assert.throws(() => risolviSegreti([{ type, attributes: { [key]: marker('GHL_PIT') } }], env), /GHL_/);
  });
  test(`#1 preserves legitimate ${type} resolution and immutable plan`, () => {
    const templates = [{ type, attributes: { [key]: marker('CLIENT_KEY'), promptText: 'ordinary {{contact.name}}' } }];
    assert.equal(risolviSegreti(templates, env)[0].attributes[key], env.CLIENT_KEY);
    assert.equal(templates[0].attributes[key], marker('CLIENT_KEY'));
    assert.throws(() => risolviSegreti(templates, {}), /CLIENT_KEY assenti/);
  });
}
test('#1 rejects forged nested action credentials', () => {
  assert.throws(() => risolviSegreti([{ type: 'email', attributes: { nested: { type: 'chatgpt', attributes: { apiKey: marker('CLIENT_KEY') } } } }], env), /segreto|segnaposto/i);
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'council-intake-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage'); mkdirSync(stage);
  const sourceFile = join(stage, 'source.docx'), documentFile = join(stage, 'document.md');
  writeFileSync(sourceFile, 'synthetic source'); writeFileSync(documentFile, 'synthetic source');
  const digest = createHash('sha256').update('synthetic source').digest('hex');
  return { root, sourceFile, documentFile, receipt: { slug: 'synthetic', locationId: 'synthetic',
    remoteFolder: 'Synthetic', originalFile: 'source.docx', sourceSha256: digest, markdownSha256: digest } };
}
for (const kind of ['external', 'internal', 'dangling', 'directory']) {
  test(`#14 rejects ${kind} NOTE before destination writes`, t => {
    const args = fixture(t), stage = join(args.root, 'stage'), note = join(stage, 'NOTE.md');
    const target = join(kind === 'internal' ? stage : args.root, 'sentinel');
    if (kind === 'directory') mkdirSync(note);
    else { if (kind !== 'dangling') writeFileSync(target, 'synthetic-local-sentinel'); symlinkSync(target, note); }
    assert.throws(() => prepareIntakeFiles(args), /symlink|regolare/i);
    assert.equal(existsSync(join(args.root, 'client-docs')), false);
    assert.equal(existsSync(join(args.root, 'artifacts')), false);
  });
}
test('#14 preserves regular optional NOTE', t => {
  const args = fixture(t); writeFileSync(join(args.root, 'stage', 'NOTE.md'), 'synthetic note');
  prepareIntakeFiles(args);
  assert.equal(readFileSync(join(args.root, 'client-docs', 'synthetic', 'NOTE.md'), 'utf8'), 'synthetic note');
});
