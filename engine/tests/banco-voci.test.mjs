// Banco di prova golden: per ogni caso in tests/fixtures/golden-askai/casi/, il
// compilatore produce un JSON strutturalmente equivalente al golden Ask AI (stessa
// topologia, stesse chiavi, stessi valori dove il golden ne porta uno vero), a meno
// delle differenze che il caso dichiara col loro motivo.
//
// Aggiungere un caso: un file JSON in casi/ (forma in src/compile/casi-voce.mjs).
// Il test fallisce anche su una deviazione dichiarata che non serve piu': quando la
// voce raggiunge il golden, la dichiarazione va tolta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
// Il fixture condiviso non elenca moduli: il banco ne aggiunge uno, senza toccare il file.
inventario.forms ??= [{ id: 'FormFixture0000000001', name: 'Modulo fixture' }];
if (!(inventario.customValues || []).length) inventario.customValues = [{ id: 'CustomValueFixture001', name: 'Valore fixture', value: 'x' }];
if (!inventario.customFields.some((f) => f.dataType === 'SINGLE_OPTIONS' && f.model === 'contact' && f.options?.length)) {
  inventario.customFields.push({ id: 'SceltaFixture0000001', name: 'Scelta fixture', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['Alfa', 'Beta'] });
}
if (!inventario.customFields.some((f) => f.dataType === 'SINGLE_OPTIONS' && f.model === 'opportunity' && f.options?.length)) {
  inventario.customFields.push({ id: 'SceltaOppFixture0001', name: 'Scelta opportunita fixture', dataType: 'SINGLE_OPTIONS', model: 'opportunity', options: ['Uno', 'Due'] });
}
if (!inventario.customFields.some((f) => f.dataType === 'CHECKBOX' && f.model === 'contact' && f.options?.length)) {
  inventario.customFields.push({ id: 'CaselleFixture000001', name: 'Caselle fixture', dataType: 'CHECKBOX', model: 'contact', options: ['Uno', 'Due'] });
}
if (!(inventario.workflowsPublic || []).length) inventario.workflowsPublic = [{ id: '00000000-0000-4000-8000-000000000001', name: 'Workflow fixture', status: 'draft' }];
process.env.GHL_LOCATION_ID = inventario.location.id;
const { elencaCasi, caricaCaso, caricaGolden, compilaCaso, DIR_GOLDEN } = await import(join(ROOT, 'src/compile/casi-voce.mjs'));
const { bilancio, confrontaTemplates, confrontaTrigger } = await import(join(ROOT, 'src/compile/forma.mjs'));
const { voceAzione, voceTrigger } = await import(join(ROOT, 'src/compile/registro.mjs'));

const casi = elencaCasi().map(caricaCaso);

test('banco golden: ci sono casi, e ognuno nomina una voce registrata e un golden esistente', () => {
  assert.ok(casi.length > 0);
  for (const caso of casi) {
    const voce = caso.tipo === 'trigger' ? voceTrigger(caso.voce) : voceAzione(caso.voce);
    assert.ok(voce, `${caso.file}: la voce "${caso.voce}" non e' nel registro`);
    if (caso.golden) assert.ok(existsSync(join(DIR_GOLDEN, caso.golden)), `${caso.file}: golden ${caso.golden} assente`);
    for (const d of caso.deviazioni || []) {
      assert.ok(d.differenza && d.motivo, `${caso.file}: ogni deviazione vuole "differenza" e "motivo"`);
    }
  }
});

for (const caso of casi) {
  test(`banco golden: ${caso.file} (${caso.tipo} ${caso.voce})`, () => {
    const { esito, pezzo } = compilaCaso(caso, inventario);
    assert.deepEqual(esito.errors, [], `${caso.file}: il caso non compila`);
    assert.ok(pezzo, `${caso.file}: il compilato non contiene la voce ${caso.voce}`);
    if (!caso.golden) return;
    const golden = caricaGolden(caso.golden);
    const differenze = caso.tipo === 'trigger'
      ? confrontaTrigger(pezzo, golden.trigger)
      : confrontaTemplates(pezzo, golden.templates);
    const { nonDichiarate, superflue } = bilancio(differenze, caso.deviazioni);
    assert.deepEqual(nonDichiarate, [], `${caso.file}: differenze dal golden non dichiarate`);
    assert.deepEqual(superflue.map((d) => d.differenza), [], `${caso.file}: deviazioni dichiarate che non si presentano piu', vanno tolte`);
  });
}

/*
 * Regola 7 per voce: `degeneri` nel caso toglie dei campi al passo (o al trigger) della
 * voce e pretende un errore bloccante che contenga `errore`. Un campo che manca deve
 * fermare la compilazione, non diventare un warning.
 */
for (const caso of casi) {
  for (const [i, d] of (caso.degeneri || []).entries()) {
    test(`banco golden: ${caso.file} degenere ${i} (senza ${d.togli.join(', ')})`, () => {
      const rotto = structuredClone(caso);
      const bersaglio = caso.tipo === 'trigger' ? rotto.trigger : rotto.passi.find((p) => p.type === caso.voce);
      assert.ok(bersaglio, `${caso.file}: nessun passo ${caso.voce} da rompere`);
      for (const campo of d.togli) delete bersaglio[campo];
      const { esito } = compilaCaso(rotto, inventario);
      assert.ok(esito.errors.some((e) => e.includes(d.errore)),
        `${caso.file}: nessun errore contiene "${d.errore}"\nerrori: ${JSON.stringify(esito.errors, null, 2)}`);
      assert.ok(!esito.warnings.some((w) => w.includes(d.errore)), `${caso.file}: il difetto e' finito fra i warning`);
    });
  }
}

test('confronto: un golden contro se stesso non ha differenze', () => {
  const g = caricaGolden('era-find_opportunity.json');
  assert.deepEqual(confrontaTemplates(g.templates, g.templates), []);
  const t = caricaGolden('era-trigger-appointment.json').trigger;
  // il golden porta un nome dove va l'id: il confronto lo segnala anche contro se stesso
  assert.deepEqual(confrontaTrigger(t, t).filter((d) => !d.includes('nome al posto dell\'id')), []);
});

test('confronto: vede un attributo sparito, un valore diverso e un ramo in meno', () => {
  const g = caricaGolden('era-find_opportunity.json').templates;
  const senzaSorting = structuredClone(g);
  delete senzaSorting[0].attributes.sorting;
  assert.ok(confrontaTemplates(senzaSorting, g).some((d) => d.includes('attributes.sorting: manca')));
  const altroValore = structuredClone(g);
  altroValore[0].attributes.sorting = 'oldest';
  assert.ok(confrontaTemplates(altroValore, g).some((d) => d.includes('attributes.sorting: compilato "oldest"')));
  const unRamo = structuredClone(g).filter((t) => t.id !== '<step:4>');
  unRamo[0].next = ['<step:2>'];
  assert.ok(confrontaTemplates(unRamo, g).some((d) => d.startsWith('topologia:')));
});

test('bilancio: una deviazione copre solo le differenze che contiene, e una superflua si vede', () => {
  const { nonDichiarate, superflue } = bilancio(['a: manca', 'b: in piu\''], [
    { differenza: 'a: manca', motivo: 'x' },
    { differenza: 'c', motivo: 'non serve piu\'' },
  ]);
  assert.deepEqual(nonDichiarate, ['b: in piu\'']);
  assert.deepEqual(superflue.map((d) => d.differenza), ['c']);
});
