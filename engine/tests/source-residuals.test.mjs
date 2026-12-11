import test from 'node:test';
import assert from 'node:assert/strict';
process.env.GHL_LOCATION_ID = 'synthetic-location';
const { calcolaStatoConsegna } = await import('../src/run/deliver.mjs');
import { sourceResiduals, sourceResidualText } from '../src/run/source-residuals.mjs';
import { planRecovery } from '../src/run/recovery.mjs';

const spec = { run: 'S', workflows: [{ name: 'Draft', steps: [] }], source_doc: 'source.md', source_sha256: 'a'.repeat(64), authoring_progress: { complete: true, items: [{ id: 'gap', kind: 'requirement', state: 'accounted', disposition: 'engineering-gap', text: 'Callback automatico', source_lines: [4, 6], reason: 'Da costruire', resolved: true }] } };
const manifest = { manifestId: 'm', run: 'S', expectedWorkflowNames: ['[S] Draft'], sourceSha256: spec.source_sha256, specSha256: 'b'.repeat(64) };
test('legacy engineering declarations retain requirement, source, evidence and acceptance despite serialized resolved', () => {
 const legacy = { ...spec, authoring_progress: { complete: true }, engineering_gaps: [{ id: 'legacy-gap', name: 'Callback', required: 'Invio callback automatico', source_section: 'righe 10-12', status: 'resolved', ok: true, evidence: 'Solo task', acceptance: 'Adapter e test correlazione' }], manual_checklist: ['Invio callback automatico'], open_questions: ['Quale adapter?'] };
 const rows = sourceResiduals(legacy);
 assert.equal(rows.length, 1);
 assert.equal(rows[0].text, 'Invio callback automatico');
 assert.match(sourceResidualText(rows[0]), /righe 10-12/);
 assert.match(sourceResidualText(rows[0]), /Adapter e test correlazione/);
 const persisted = JSON.parse(JSON.stringify({ sourceResiduals: rows }));
 assert.deepEqual(sourceResiduals({ ...legacy, engineering_gaps: [] }, persisted), rows);
});
test('legacy workflow locator survives without invented source lines', () => {
 const legacy={run:'S',source_doc:'source.md',workflows:[{name:'Draft'}],engineering_gaps:[{index:0,workflow:'Draft',missing_mechanism:'Callback mancante'}]};
 const [row]=sourceResiduals(legacy);
 assert.equal(row.index,0); assert.equal(row.workflow,'Draft');
 assert.equal(row.text,'Callback mancante'); assert.equal(row.source_lines,null);
 assert.match(sourceResidualText(row),/source\.md/);
 assert.match(sourceResidualText(row),/Draft.*indice 0/);
});
test('client data, postdraft configuration and source-deferred are not engineering failures', () => {
 const configured = { ...spec, authoring_progress: { complete: true, items: ['postdraft-config', 'source-deferred'].map(disposition => ({ disposition, text: 'Dato cliente' })) }, manual_checklist: ['Mittente da configurare'] };
 assert.deepEqual(sourceResiduals(configured), []);
 assert.equal(calcolaStatoConsegna({ righe: [{ simbolo: '✓' }], applied: [], review: {}, manifest }).stato, 'completa');
});
test('tutti draft verdi non assorbono residui sorgente', () => {
 const result = calcolaStatoConsegna({ righe: [{ simbolo: '✓' }], applied: [], review: {}, manifest, sourceResiduals: spec.authoring_progress.items });
 assert.equal(result.partialRun, true);
 assert.equal(result.stato, 'consegna-parziale');
 assert.equal(result.rotti.length, 0);
});
test('recovery riusa draft e consegna parziale senza scritture correttive', () => {
 const plan = planRecovery({ spec, manifest, applied: [{ name: '[S] Draft', id: 'w', ok: true, nostro: true, impronta: 'p', version: 1 }], live: [{ name: '[S] Draft', id: 'w', status: 'draft' }], liveSnapshots: { w: { impronta: 'p', version: 1 } } });
 assert.equal(plan.action, 'deliver_partial');
 assert.deepEqual(plan.selected, []);
 assert.equal(plan.decisions[0].action, 'reuse');
 assert.equal(plan.sourceResiduals[0].text, 'Callback automatico');
});
