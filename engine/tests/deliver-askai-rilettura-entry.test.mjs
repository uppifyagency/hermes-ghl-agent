import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verificaAskaiCorrente, conservaGenerazione, registraGenerazione } from '../src/run/askai-current.mjs';
import { adattaReadbackAskai } from '../src/run/askai-readback.mjs';
import { CAUSA_SALVATAGGIO_UI_ASSENTE, causaFermo, causaVoce, totaliReferto } from '../src/run/askai-esito.mjs';
import * as rilettura from '../src/run/askai-rilettura.mjs';
import { destinatariVoceAskai } from '../src/run/askai-destinatari.mjs';

function entry(t, { rifiutata = false, normale = false, currentStatus = 'draft', changed = false, missing = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'delivery-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, 'artifacts', 'cliente');
  mkdirSync(artifacts, { recursive: true });
  const row = registraGenerazione({ n: 1, nomeRichiesto: 'V', nomeDalBuilder: 'V', id: 'wf', ok: true, attempted: true, steps: 1, triggers: [], stepTypes: ['sms'], nomeRispettato: true }, 'synthetic-protocol-assessment');
  const historical = { id: 'wf', locationId: 'loc', status: 'draft', name: 'V', parentId: null, listParentId: null,
    version: 1, templates: [{ id: 's1', type: 'sms', body: 'synthetic' }], triggers: [], settings: {} };
  const proofDir = join(artifacts, 'askai', 'RR', '01-synthetic');
  mkdirSync(proofDir, { recursive: true });
  writeFileSync(join(proofDir, 'readback.json'), JSON.stringify(historical));
  const report = { client: 'cliente', locationId: 'loc', run: 'RR', promptsFile: 'prompts.md', promptTotali: 1, riusciti: 1, eseguiti: 1, stepGenerati: 1, workflows: [row] };
  writeFileSync(join(root, 'prompts.md'), '```text\nCrea un workflow chiamato "V"\n```\n');
  writeFileSync(join(artifacts, 'applied.run-RR.json'), JSON.stringify(report));
  const calls = { cleanup: 0, rivaluta: [], phases: [] };
  const hooks = {
    cleanup: async () => {
      calls.cleanup++;
      assert.ok(normale, 'la rivalutazione ha chiamato la pulizia CRM');
      return [];
    },
    forbidMerge: normale ? null : async () => { throw new Error('la rivalutazione ha chiamato completaReferto'); },
  };
  const source = readFileSync(new URL('../src/run/deliver-askai.mjs', import.meta.url), 'utf8')
    .split('\nif (isMain(import.meta.url))')[0]
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace(/^export /gm, '');
  const forbidden = () => { throw new Error('API CRM inattesa'); };
  const sandbox = {
    ...rilettura, destinatariVoceAskai,
    conservaGenerazione, registraGenerazione, adattaReadbackAskai, totaliReferto, causaFermo, causaVoce,
    verificaAskaiCorrente, CAUSA_SALVATAGGIO_UI_ASSENTE, readFileSync, existsSync, readdirSync, join, ROOT: root, ARTIFACTS: artifacts, CLIENT: 'cliente', LOCATION: 'loc',
    JSON, Object, process: { env: {}, argv: [] }, console: { log() {} }, hooks,
    deleteEmptyDraftShellVerified: forbidden, readBack: forbidden,
    getWorkflow: async () => ({ ...historical, templates: changed ? [] : historical.templates }),
    getTriggers: async () => [],
    provaDa: (id, doc, triggers) => ({ id, steps: doc.templates.length, stepTypes: ['sms'], triggers, triggerIds: [] }),
    listWorkflows: async () => missing ? [] : [{ id: 'wf', status: currentStatus }],
    estraiPrompt: () => [{ n: 1, nomeRichiesto: 'V', testo: 'Crea un workflow chiamato "V"', richiedeTrigger: false }],
    rivalutaReferto: async (previous, options) => {
      calls.rivaluta.push(options.only);
      return rifiutata ? { ...previous, riusciti: 0, falliti: 1, workflows: [registraGenerazione({ ...previous.workflows[0], ok: false, esito: 'incompleto', causa: 'rivalutazione-rifiutata', errore: 'drift' }, 'synthetic-protocol-reassessment')] } : previous;
    },
    writeArtifactJson: (file, value) => writeFileSync(file, JSON.stringify(value)),
    writeArtifactText: (file, value) => writeFileSync(file, value),
    manifestFile: (dir, run) => join(dir, `manifest-${run}.json`),
    recordPhase: phase => calls.phases.push(phase),
  };
  const deliverAskai = vm.runInNewContext(`${source}\ncontenitoriVuotiStorici = hooks.cleanup;\nif (hooks.forbidMerge) completaReferto = hooks.forbidMerge;\ndeliverAskai;`, sandbox);
  return { deliverAskai, calls, artifacts, root };
}

for (const rifiutata of [false, true]) test(`entry reale deliverAskai con rivalutazione ${rifiutata ? 'rifiutata' : 'selettiva'} evita merge e pulizia`, async t => {
  const f = entry(t, { rifiutata });
  const result = await f.deliverAskai({ run: 'RR', rivalutaRilettura: true, only: '1,2' });
  assert.deepEqual(f.calls.rivaluta, ['1,2']);
  assert.equal(f.calls.cleanup, 0);
  assert.equal(result.completo, !rifiutata);
  const saved = JSON.parse(readFileSync(join(f.artifacts, 'applied.run-RR.json')));
  assert.equal(saved.workflows[0].ok, !rifiutata);
  assert.equal(f.calls.phases.length, 2);
  assert.equal(f.calls.phases[0].phase, 'apply');
  assert.equal(f.calls.phases[1].phase, 'delivery');
  assert.equal(f.calls.phases[1].status, rifiutata ? 'partial' : 'passed');
  assert.match(readFileSync(join(f.artifacts, 'delivery.run-RR.md'), 'utf8'), rifiutata ? /Stato: INCOMPLETO/ : /Stato: PRONTO/);
  assert.ok(existsSync(join(f.artifacts, 'slack.run-RR.txt')));
});

test('entry normale esegue completaReferto e rende osservabile la pulizia', async t => {
  const f = entry(t, { normale: true });
  const result = await f.deliverAskai({ run: 'RR' });
  assert.equal(result.completo, true);
  assert.equal(f.calls.cleanup, 1);
  assert.deepEqual(f.calls.rivaluta, []);
});

for (const options of [{ currentStatus: 'published' }, { changed: true }, { missing: true }]) {
  test(`entry consegna rilegge anche ok storico: ${JSON.stringify(options)}`, async t => {
    const f = entry(t, { normale: true, ...options });
    const result = await f.deliverAskai({ run: 'RR' });
    assert.equal(result.completo, false);
    assert.doesNotMatch(result.testo, /Stato: PRONTO/);
    const saved = JSON.parse(readFileSync(join(f.artifacts, 'applied.run-RR.json')));
    assert.equal(saved.workflows[0].currentProof.verified, false);
  });
}
