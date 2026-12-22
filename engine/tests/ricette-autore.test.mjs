// Le ricette dell'autore (tests/fixtures/golden-askai/casi/ricetta-*.json): spec pronti per i
// requisiti ricorrenti, che l'autore copia dal catalogo. Qui: ogni ricetta compila senza errori
// ne' avvisi, la tabella di knowledge/spec-workflow.md nomina tutte e sole le ricette, e dopo
// ogni attesa su un'opportunita' il passo successivo sta solo nel ramo che la trova aperta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
inventario.forms ??= [{ id: 'FormFixture0000000001', name: 'Modulo fixture' }];
const sceltaOpp = inventario.customFields.find((f) => f.model === 'opportunity' && f.dataType === 'SINGLE_OPTIONS');
if (!(sceltaOpp.options || []).length) sceltaOpp.options = ['Carta', 'Bonifico'];
if (!inventario.customFields.some((f) => f.model === 'contact' && f.dataType === 'SINGLE_OPTIONS')) {
  inventario.customFields.push({ id: 'CampoRepartoFixture01', name: 'Reparto prenotazione', fieldKey: 'contact.reparto_prenotazione', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['Ortodonzia', 'Implantologia'] });
}
process.env.GHL_LOCATION_ID = inventario.location.id;
const { elencaCasi, caricaCaso, compilaCaso } = await import(join(ROOT, 'src/compile/casi-voce.mjs'));

const ricette = elencaCasi().map(caricaCaso).filter((caso) => caso.ricetta);

test('ricette: sono sette, ognuna col file ricetta-*.json e il testo che dice quando usarla', () => {
  assert.deepEqual(ricette.map((caso) => caso.file), elencaCasi().filter((file) => file.startsWith('ricetta-')));
  assert.equal(ricette.length, 7);
  for (const caso of ricette) assert.match(caso.ricetta, /Usala quando la fonte/, caso.file);
});

const passiDi = (passi) => (passi || []).flatMap((passo) => [passo, ...(passo.branches || []).flatMap((ramo) => passiDi(ramo.steps))]);

test('ricette: le attese non scelgono ifPassed, vale il default skip finche la fonte non chiede altro', () => {
  for (const caso of ricette) {
    const conIfPassed = passiDi(caso.passi).filter((passo) => passo.type === 'wait' && passo.ifPassed !== undefined);
    assert.deepEqual(conIfPassed.map((passo) => passo.name), [], caso.file);
  }
});

test('ricette: crea-se-non-aperta filtra lo stato nel find, senza un if_else che lo ricontrolli', () => {
  const caso = ricette.find((c) => c.file === 'ricetta-crea-se-non-aperta.json');
  const [find] = caso.passi;
  assert.equal(find.status, 'open');
  assert.deepEqual(passiDi(caso.passi).filter((passo) => passo.type === 'if_else'), []);
  const { workflow } = compilaCaso(caso, inventario);
  assert.deepEqual(workflow.steps[0].attributes.__customInputFields__.map((c) => c.filterField), ['pipeline_id', 'status']);
});

test('ricette: il filtro sullo stato di crea-se-non-aperta va in checklist come non verificato in esecuzione', () => {
  const caso = ricette.find((c) => c.file === 'ricetta-crea-se-non-aperta.json');
  const { esito } = compilaCaso(caso, inventario);
  assert.equal(esito.manual.filter((riga) => /NON VERIFICATO, .* cerca l'opportunita' con stato open/.test(riga)).length, 1, esito.manual.join('\n'));
  const senzaStato = structuredClone(caso);
  delete senzaStato.passi[0].status;
  assert.doesNotMatch(compilaCaso(senzaStato, inventario).esito.manual.join('\n'), /cerca l'opportunita' con stato/);
});

test('ricette: il catalogo per l autore porta titolo e avvertenze di cio che non e provato', async () => {
  const { regolaRiservaAskAI } = await import(join(ROOT, 'src/author/authoring.mjs'));
  const catalogo = regolaRiservaAskAI();
  assert.match(catalogo, /- ricetta-crea-se-non-aperta: [^\n]*non provato in esecuzione/);
  assert.match(catalogo, /- ricetta-fuori-orario: Fuori orario, una volta finche il contatto non scrive in orario\./);
  assert.doesNotMatch(catalogo, /una volta per periodo/);
});

test('ricette: la tabella di spec-workflow.md nomina tutte e sole le ricette', () => {
  const sezione = readFileSync(join(ROOT, 'knowledge/spec-workflow.md'), 'utf8').split('## Ricette\n')[1].split('\n## ')[0];
  const nominate = [...sezione.matchAll(/\| `(ricetta-[a-z-]+)` \|/g)].map((m) => `${m[1]}.json`).sort();
  assert.deepEqual(nominate, ricette.map((caso) => caso.file));
});

for (const caso of ricette) {
  test(`ricette: ${caso.file} compila senza errori ne' avvisi`, () => {
    const { esito, workflow } = compilaCaso(caso, inventario);
    assert.deepEqual(esito.errors, []);
    // La ricetta non da' la scadenza dei task: la mette il compilatore, e lo dichiara.
    assert.deepEqual(esito.warnings.filter((w) => !/^\d+ task senza scadenza nello spec/.test(w)), []);
    assert.ok(workflow.steps.length > 0);
  });
}

const apertaSoltanto = (ramo) => (ramo.conditions || []).some((c) => c.opportunityStatus === 'open' && (c.operator ?? '==') === '==');
const dopoOgniAttesa = (passi, problemi, dove) => {
  for (const [i, passo] of passi.entries()) {
    const seguente = passi[i + 1];
    if (passo.type === 'wait' && seguente) {
      const controllo = seguente.type === 'if_else' && seguente.branches.some((ramo) => apertaSoltanto(ramo) && ramo.steps.length)
        && seguente.branches.every((ramo) => apertaSoltanto(ramo) || ramo.steps.length === 0);
      if (!controllo) problemi.push(`${dove}[${i}] "${passo.name}": il passo dopo l'attesa non e' un controllo "ancora aperta"`);
    }
    for (const [r, ramo] of (passo.branches || []).entries()) dopoOgniAttesa(ramo.steps || [], problemi, `${dove}[${i}].branches[${r}]`);
  }
  return problemi;
};

for (const file of ['ricetta-ancora-aperta-dopo-attesa.json', 'ricetta-promemoria-data-opportunita.json']) {
  test(`ricette: ${file} controlla che l'opportunita' sia aperta dopo ogni attesa`, () => {
    const caso = ricette.find((c) => c.file === file);
    assert.deepEqual(dopoOgniAttesa(caso.passi, [], 'passi'), []);
    const rotto = structuredClone(caso);
    rotto.passi[1].branches.find((ramo) => !apertaSoltanto(ramo)).steps = [{ type: 'add_notes', name: 'x', body: 'x' }];
    assert.equal(dopoOgniAttesa(rotto.passi, [], 'passi').length, 1, 'il controllo vede un ramo chiuso che agisce');
  });
}

const ricetta = (file) => ricette.find((c) => c.file === file);

test('ricette: nuova-prenotazione azzera il tag come primo passo e controlla lo stesso tag dopo l attesa', () => {
  const { passi } = ricetta('ricetta-nuova-prenotazione.json');
  const [reset] = passi;
  assert.equal(reset.type, 'remove_contact_tag', 'il tag di una prenotazione vecchia va tolto prima del messaggio');
  const controllo = passi.at(-1);
  assert.equal(controllo.type, 'if_else');
  assert.equal(passi.at(-2).type, 'wait');
  const nonPrenotato = controllo.branches.find((ramo) => ramo.conditions.some((c) => c.notTag));
  assert.deepEqual(nonPrenotato.conditions.map((c) => c.notTag), reset.tags, 'notTag e reset guardano lo stesso tag');
  assert.ok(nonPrenotato.steps.length > 0);
  assert.deepEqual(controllo.branches.filter((ramo) => ramo !== nonPrenotato).flatMap((ramo) => ramo.steps), []);
  assert.doesNotMatch(JSON.stringify(passi), /lastAppointment/);
});

test('ricette: referente-per-reparto sceglie il destinatario dal campo della pratica, mai contact_owner', () => {
  const { passi } = ricetta('ricetta-referente-per-reparto.json');
  assert.doesNotMatch(JSON.stringify(passi), /contact_owner|opportunity_owner/);
  const [scelta] = passi;
  assert.equal(passi.length, 1);
  assert.equal(scelta.type, 'if_else');
  for (const ramo of scelta.branches) {
    assert.ok(ramo.conditions.every((c) => c.opportunityField), `${ramo.name}: il ramo guarda un campo dell'opportunita'`);
    assert.ok(ramo.steps.length && ramo.steps.every((s) => s.assignTo), `${ramo.name}: ogni avviso ha il suo referente`);
  }
});

test('ricette: calendario-condiviso sposta la pratica solo per il reparto della prenotazione, nel ramo trovato e sotto il controllo di fase', () => {
  const caso = ricetta('ricetta-calendario-condiviso.json');
  const [reparto] = caso.passi;
  assert.equal(caso.passi.length, 1);
  assert.equal(reparto.type, 'if_else');
  const [questo, ...altri] = reparto.branches;
  assert.ok(questo.conditions.length === 1 && questo.conditions[0].contactField && questo.conditions[0].operator === 'selected',
    'il reparto viene dal campo contatto che il modulo del calendario compila a ogni prenotazione');
  assert.ok(altri.every((ramo) => !passiDi(ramo.steps).length), 'un altro reparto non tocca pratiche');
  const [find] = questo.steps;
  assert.equal(questo.steps.length, 1);
  assert.equal(find.type, 'find_opportunity');
  assert.equal(find.status, 'open');
  const percorsi = [];
  const visita = (passi, sopra) => {
    for (const passo of passi || []) {
      if (passo.type === 'update_opportunity') percorsi.push(sopra);
      for (const ramo of passo.branches || []) visita(ramo.steps, [...sopra, { passo, ramo }]);
    }
  };
  visita(caso.passi, []);
  assert.equal(percorsi.length, 1, 'un solo spostamento');
  const [[dalReparto, dalFind, dallaFase]] = percorsi;
  assert.equal(dalReparto.ramo, questo);
  assert.equal(dalFind.passo, find);
  assert.equal(dalFind.ramo.when, 'found');
  assert.equal(dallaFase.passo.type, 'if_else');
  assert.ok(dallaFase.ramo.conditions.length && dallaFase.ramo.conditions.every((c) => c.stage && (c.operator ?? '==') === '=='),
    'lo spostamento parte solo dalle fasi di partenza');
  const [sposta] = dallaFase.ramo.steps.filter((s) => s.type === 'update_opportunity');
  assert.ok(!dallaFase.ramo.conditions.some((c) => c.stage === sposta.stage), 'la fase d arrivo non e una fase di partenza');
});
