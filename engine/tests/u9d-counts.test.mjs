import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { esitoNonTentato, fondiReferto } from '../src/run/askai-esito.mjs';
import { prepareReserve, persistInterruptedReserve } from '../src/run/askai-reserve.mjs';
import { writeArtifactJson } from '../src/run/manifest.mjs';

test('lane e fallback distinguono gli stessi prompt tentati da quelli fermati prima dell invio', t => {
  const root = mkdtempSync(join(tmpdir(), 'u9d-counts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactsDir = join(root, 'artifacts/customer');
  mkdirSync(artifactsDir, { recursive: true });
  const spec = { askai_reserve: ['First', 'Second'].map(name => ({ name, prompt: 'Trigger: inserimento manuale.', source_section: '1', reason: 'capability' })) };
  const specPath = join(root, 'spec.json');
  writeArtifactJson(specPath, spec);
  const options = { root, artifactsDir, client: 'customer', locationId: 'L', run: 'B', spec, specPath };
  const reserve = prepareReserve(options);
  const stop = { motivo: 'tempo', causa: 'tempo-esaurito' };
  const workflows = [
    { n: 1, nomeRichiesto: 'First', attempted: true, nonTentata: false, ok: true, esito: 'ok', steps: 1 },
    esitoNonTentato({ n: 2, nomeRichiesto: 'Second' }, stop),
  ];
  const normal = fondiReferto(null, { run: 'BR', client: 'customer', promptsFile: reserve.promptsPath, promptTotali: 2, workflows });
  for (const row of workflows) {
    const dir = join(artifactsDir, 'askai/BR', `${String(row.n).padStart(2, '0')}-checkpoint`);
    mkdirSync(dir, { recursive: true });
    writeArtifactJson(join(dir, 'esito.json'), row);
  }
  persistInterruptedReserve({ ...options, reserve });
  const fallback = JSON.parse(readFileSync(join(artifactsDir, 'applied.run-BR.json')));
  const counts = report => ({ eseguiti: report.eseguiti, falliti: report.falliti, riusciti: report.riusciti, promptTotali: report.promptTotali });
  assert.deepEqual(counts(normal), { eseguiti: 1, falliti: 0, riusciti: 1, promptTotali: 2 });
  assert.deepEqual(counts(normal), counts(fallback));
  assert.equal(normal.workflows.length, 2);
  assert.equal(normal.workflows[1].attempted, false);
});
