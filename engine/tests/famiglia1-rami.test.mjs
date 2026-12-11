// Famiglia 1: le voci con rami (if_else, find_opportunity, find_contact,
// workflow_split) e le voci semplici aggiunte il 23/09 (internal_create_opportunity,
// remove_opportunity, add_to_workflow, drip, create_update_contact,
// remove_assigned_user). Il confronto col golden e i degeneri stanno nel banco
// (tests/banco-voci.test.mjs, casi in tests/fixtures/golden-askai/casi/); qui il grafo
// che chain() scrive, i quattro posti che uno split deve far combaciare, e i requisiti
// che il banco non raggiunge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { chain } = await import(join(ROOT, 'src/ghl/wf.mjs'));
const { controllaRilettura, voceAzione } = await import(join(ROOT, 'src/compile/registro.mjs'));
const { verificaCopia } = await import(join(ROOT, 'src/compile/azioni/contatto.mjs'));

const inv = {
  ...inventario,
  workflowsPublic: [{ id: '3f1c2b9e-0000-4000-8000-00000000abcd', name: 'Nurturing', status: 'draft' }],
};
const pipeline = inventario.pipelines[1];
const tag = inventario.tags[0];

const compila = (steps, nome = 'w') => compile({
  client: 'fixture',
  run: 'R',
  workflows: [{ name: nome, steps, message_exit: { mode: 'none', reason: 'test' } }],
}, inv, { fromName: 'F', fromEmail: 'f@example.invalid' });

const sms = (body) => ({ type: 'sms', name: body, body });

/** Il grafo che la review controlla: legami nei due versi, una radice, order posizionale. */
function controllaGrafo(templates) {
  const perId = new Map(templates.map((t) => [t.id, t]));
  assert.equal(perId.size, templates.length, 'id duplicati');
  templates.forEach((t, i) => {
    assert.equal(t.order, i, `order di "${t.name}"`);
    for (const f of [].concat(t.next ?? [])) {
      assert.ok(perId.has(f), `"${t.name}" punta a un id assente`);
      assert.equal(perId.get(f).parentKey, t.id, `legame rotto fra "${t.name}" e "${perId.get(f).name}"`);
    }
  });
  assert.equal(templates.filter((t) => !t.parentKey).length, 1, 'una sola radice');
}

test('find_opportunity: next a array, due transition figlie, i passi sotto la loro uscita', () => {
  const c = compila([{
    type: 'find_opportunity',
    name: 'Cerca',
    branches: [{ when: 'found', steps: [sms('trovata'), sms('ancora')] }, { when: 'not_found', steps: [sms('no')] }],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  assert.deepEqual(t.map((x) => x.type), ['find_opportunity', 'transition', 'sms', 'sms', 'transition', 'sms']);
  const [radice, found, , , notFound] = t;
  assert.deepEqual(radice.next, [found.id, notFound.id]);
  assert.deepEqual(radice.attributes.transitions.map((x) => x.id), radice.next);
  assert.equal(radice.workflowsActionType, 'INTERNAL');
  assert.equal(radice.percorsi, undefined, 'percorsi non va scritto sul server');
  assert.equal(found.parent, radice.id);
  assert.equal(found.name, 'Opportunity Found');
  assert.equal(found.meta.__branchKey__, 'predefined_Opportunity Found');
  assert.equal(t[3].parentKey, t[2].id);
  assert.equal(notFound.next, t[5].id);
});

test('find_opportunity: un\'uscita non nominata resta un transition senza passi', () => {
  const c = compila([{ type: 'find_opportunity', branches: [{ when: 'found', steps: [sms('si')] }] }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  assert.equal(t.at(-1).type, 'transition');
  assert.equal(t.at(-1).next, undefined);
});

/*
 * Ramo vuoto (23/09/2026): "altrimenti termina senza fare niente" si scrive con
 * `"steps": []`, non piu' togliendo il ramo o falsificando un passo. Vale per
 * if_else e per le uscite dei multi-path (find_opportunity, find_contact,
 * workflow_split): compilaPassi/compilaUscite gia' sapevano produrre un nodo senza
 * `next` (e' la stessa forma dell'uscita omessa, sopra); il blocco era solo nella
 * pretesa `.length > 0` dei `requisiti` di ogni voce, tolta qui. `steps` assente sul
 * ramo, o di un tipo che non e' una lista, resta un errore — ma lo ferma gia'
 * `checkSpec()` (src/compile/compile.mjs, non mio da toccare): un ramo dichiarato
 * senza un `steps` che sia un array non arriva nemmeno ai `requisiti` della voce.
 *
 * ATTENZIONE (per il lead, non mia da toccare): questo vale per compile() — banco
 * di prova, prova-voce. La pipeline vera (`implement`/`plan`/`apply`, via
 * `preflightSpec` in src/compile/compile.mjs) ha un SECONDO cancello, generico e
 * indipendente da queste voci, che ancora pretende "la catena deve contenere almeno
 * un passo" su ogni ramo — verificato dal vivo qui sotto con preflightSpec importata
 * direttamente. Finche' quel cancello non si allenta anche lui, un ramo vuoto
 * compila e si prova con prova-voce ma "implement --apply" lo respinge lo stesso.
 */
test('ramo vuoto: "steps": [] non e\' un errore per if_else, i multi-path e workflow_split', () => {
  const ifElse = compila([{
    type: 'if_else',
    name: 'Ferma?',
    branches: [
      { name: 'Si', hasTag: tag, steps: [sms('si')] },
      { name: 'No', notHasTag: tag, steps: [] },
    ],
  }]);
  assert.deepEqual(ifElse.errors, []);
  const tIfElse = chain(ifElse.plan[0].steps);
  controllaGrafo(tIfElse);
  const ramoNo = tIfElse.find((x) => x.nodeType === 'branch-yes' && x.name === 'No');
  assert.equal(ramoNo.next, undefined, 'il ramo vuoto non ha next: stessa forma di un\'uscita omessa');

  const findOpp = compila([{
    type: 'find_opportunity',
    branches: [{ when: 'found', steps: [sms('si')] }, { when: 'not_found', steps: [] }],
  }]);
  assert.deepEqual(findOpp.errors, []);
  const tFindOpp = chain(findOpp.plan[0].steps);
  controllaGrafo(tFindOpp);
  assert.equal(tFindOpp.at(-1).type, 'transition');
  assert.equal(tFindOpp.at(-1).next, undefined, 'la stessa forma di un\'uscita non nominata, ora dichiarata di proposito');

  const findContact = compila([{
    type: 'find_contact',
    fields: [{ field: 'email', value: '{{contact.email}}' }],
    branches: [{ when: 'found', steps: [] }, { when: 'not_found', steps: [sms('no')] }],
  }]);
  assert.deepEqual(findContact.errors, []);
  const tFindContact = chain(findContact.plan[0].steps);
  controllaGrafo(tFindContact);
  const found = tFindContact.find((x) => x.type === 'transition' && x.condition === 'contact_found');
  assert.equal(found.next, undefined);

  const split = compila([{
    type: 'workflow_split',
    branches: [{ name: 'A', percent: 50, steps: [sms('a')] }, { name: 'B, non fa niente', percent: 50, steps: [] }],
  }]);
  assert.deepEqual(split.errors, []);
  const tSplit = chain(split.plan[0].steps);
  controllaGrafo(tSplit);
  const percorsoB = tSplit.find((x) => x.type === 'transition' && x.name === 'B, non fa niente');
  assert.equal(percorsoB.next, undefined);
});

/*
 * `steps` assente sul ramo, o di un tipo che non e' una lista, resta un errore: lo
 * ferma `checkSpec()` (src/compile/compile.mjs, del lead), non i `requisiti` di
 * questo modulo — per questo il messaggio e' quello generico ("... deve essere un
 * array"), uguale per tutte le voci con `rami: true`, e non quello per voce che c'era
 * prima di questa modifica.
 */
test('ramo vuoto: "steps" assente o di un tipo che non e\' una lista resta un errore (checkSpec, non le voci)', () => {
  const ifElseSenzaChiave = compila([{ type: 'if_else', branches: [{ name: 'a', hasTag: tag, steps: [sms('a')] }, { name: 'b', notHasTag: tag }] }]);
  assert.ok(ifElseSenzaChiave.errors.some((e) => e.includes('.steps deve essere un array')));

  const ifElseTipoSbagliato = compila([{ type: 'if_else', branches: [{ name: 'a', hasTag: tag, steps: [sms('a')] }, { name: 'b', notHasTag: tag, steps: 'niente' }] }]);
  assert.ok(ifElseTipoSbagliato.errors.some((e) => e.includes('.steps deve essere un array')));

  const findOpp = compila([{ type: 'find_opportunity', branches: [{ when: 'found', steps: [sms('a')] }, { when: 'not_found', steps: 'niente' }] }]);
  assert.ok(findOpp.errors.some((e) => e.includes('.steps deve essere un array')));

  const split = compila([{ type: 'workflow_split', branches: [{ name: 'A', percent: 50, steps: [sms('a')] }, { name: 'B', percent: 50 }] }]);
  assert.ok(split.errors.some((e) => e.includes('.steps deve essere un array')));
});

test('ramo vuoto: preflightSpec lo accetta nei rami, non nella catena principale', async () => {
  const { preflightSpec } = await import(join(ROOT, 'src/compile/compile.mjs'));
  const spec = {
    client: 'fixture',
    run: 'R',
    workflows: [{
      name: 'w',
      message_exit: { mode: 'none', reason: 'test' },
      steps: [{
        type: 'if_else',
        branches: [{ name: 'a', hasTag: tag, steps: [sms('a')] }, { name: 'b', notHasTag: tag, steps: [] }],
      }],
    }],
  };
  assert.ok(!preflightSpec(spec, {}).some((e) => e.includes('la catena deve contenere almeno un passo')));
  const vuoto = { ...spec, workflows: [{ ...spec.workflows[0], steps: [] }] };
  assert.ok(preflightSpec(vuoto, {}).some((e) => e.includes('la catena deve contenere almeno un passo')));
});

test('find_opportunity: la pipeline si risolve in id, un nome ignoto e un sorting non visto si fermano', () => {
  const ok = compila([{ type: 'find_opportunity', pipeline: pipeline.name, branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.equal(ok.plan[0].steps[0].attributes.pipeline_id, pipeline.id);
  const no = compila([{ type: 'find_opportunity', pipeline: 'Nessuna', branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.ok(no.errors.some((e) => e.includes('pipeline "Nessuna" non esiste')));
  const ord = compila([{ type: 'find_opportunity', sorting: 'oldest', branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.ok(ord.errors.some((e) => e.includes('"latest"')));
  const dup = compila([{ type: 'find_opportunity', branches: [{ when: 'found', steps: [sms('x')] }, { when: 'found', steps: [sms('y')] }] }]);
  assert.ok(dup.errors.some((e) => e.includes('dichiarata due volte')));
});

test('find_opportunity con status: cerca solo una pratica aperta, nella forma tenuta da Ask AI v3', () => {
  const trova = (extra) => compila([{ type: 'find_opportunity', pipeline: pipeline.name, ...extra, branches: [{ when: 'found', steps: [sms('x')] }] }]);
  const aperta = trova({ status: 'open' }).plan[0].steps[0].attributes;
  assert.deepEqual(aperta.__customInputFields__, [
    { filterField: 'pipeline_id', secondValue: pipeline.id, value: 'eq' },
    { filterField: 'status', secondValue: 'open', value: 'eq' },
  ]);
  assert.equal(aperta.sorting, undefined, 'con il filtro di stato niente sorting: una chiusa piu recente non conta');
  assert.equal(aperta.pipeline_id, undefined);
  assert.ok(trova({ status: 'won' }).errors.some((e) => e.includes('l\'unico filtro provato e\' "open"')));
  assert.ok(trova({ status: 'open', sorting: 'latest' }).errors.some((e) => e.includes('non porta sorting')));
  const senzaPipeline = compila([{ type: 'find_opportunity', status: 'open', branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.ok(senzaPipeline.errors.some((e) => e.includes('provato solo insieme alla pipeline')));
});

test('multi-path: un passo dopo il multi-path non si scrive (chain() si ferma, come per il router)', () => {
  const c = compila([{ type: 'find_contact', fields: [{ field: 'email', value: '{{contact.email}}' }], branches: [{ when: 'found', steps: [sms('x')] }] }, sms('dopo')]);
  assert.throws(() => chain(c.plan[0].steps), /biforca e non e' l'ultimo/);
});

test('find_contact: transition user-defined, campi con title, primaria solo Found', () => {
  const c = compila([{
    type: 'find_contact',
    fields: [{ field: 'email', value: '{{contact.email}}' }],
    branches: [{ when: 'not_found', steps: [{ type: 'add_contact_tag', tags: [tag] }] }],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  const [radice, found, notFound] = t;
  assert.deepEqual(radice.attributes.fields, [{ field: 'email', value: '{{contact.email}}', title: 'Email', type: 'string', date: '' }]);
  assert.equal(radice.workflowsActionType, undefined);
  assert.equal(found.isPrimaryBranch, true);
  assert.equal(found.condition, 'contact_found');
  assert.equal(notFound.condition, 'contact_not_found');
  assert.equal(notFound.next, t[3].id);
  const vuoto = compila([{ type: 'find_contact', fields: [{ field: 'email', value: '' }], branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.ok(vuoto.errors.some((e) => e.includes('manca "value"')));
  const ignoto = compila([{ type: 'find_contact', fields: [{ field: 'codice_fiscale', value: 'x' }], branches: [{ when: 'found', steps: [sms('x')] }] }]);
  assert.ok(ignoto.errors.some((e) => e.includes('non governato')));
});

test('workflow_split: gli stessi id in transitions, paths, weightDistribution e next', () => {
  const c = compila([{
    type: 'workflow_split',
    name: 'A/B',
    branches: [{ name: 'A', percent: 30, steps: [sms('a')] }, { name: 'B', percent: 70, steps: [sms('b')] }],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  const a = t[0].attributes;
  const ids = a.transitions.map((x) => x.id);
  assert.deepEqual(a.paths.map((p) => p.id), ids);
  assert.deepEqual(t[0].next, ids);
  assert.deepEqual(a.extras.weightDistribution, { [ids[0]]: 30, [ids[1]]: 70 });
  assert.equal(a.condition, 'random-split');
  assert.deepEqual(controllaRilettura(t[0], structuredClone(t[0])), []);
  const rotto = structuredClone(t[0]);
  rotto.attributes.paths[0].id = 'altro';
  assert.ok(controllaRilettura(t[0], rotto).some((p) => p.includes('paths e transitions')));
});

test('workflow_split: percentuali che non fanno 100, un percorso solo, un nome doppio', () => {
  const split = (branches) => compila([{ type: 'workflow_split', branches }]);
  assert.ok(split([{ name: 'A', percent: 50, steps: [sms('a')] }, { name: 'B', percent: 40, steps: [sms('b')] }]).errors.some((e) => e.includes('sommano a 90')));
  assert.ok(split([{ name: 'A', percent: 100, steps: [sms('a')] }]).errors.some((e) => e.includes('almeno due')));
  assert.ok(split([{ name: 'A', percent: 50, steps: [sms('a')] }, { name: 'A', percent: 50, steps: [sms('b')] }]).errors.some((e) => e.includes('due volte')));
  assert.ok(split([{ name: 'A', percent: 50.5, steps: [sms('a')] }, { name: 'B', percent: 49.5, steps: [sms('b')] }]).errors.some((e) => e.includes('intero positivo')));
});

test('if_else: condizioni multiple su opportunita\', con gli id di pipeline e fase', () => {
  const c = compila([{
    type: 'if_else',
    name: 'Ferma?',
    branches: [
      { name: 'In fase e aperta', conditions: [{ pipeline: pipeline.name, stage: pipeline.stages[1].name }, { opportunityStatus: 'open' }, { tag }], steps: [sms('si')] },
      { name: 'Altrimenti', conditions: [{ opportunityStatus: 'open', operator: '!=' }], steps: [sms('no')] },
    ],
  }]);
  assert.deepEqual(c.errors, []);
  const [radice] = chain(c.plan[0].steps);
  const [c0, c1, c2] = radice.attributes.branches[0].segments[0].conditions;
  assert.deepEqual([c0.conditionType, c0.conditionSubType, c0.conditionOperator, c0.conditionValue], ['opportunities', 'pipelineStageId', '==', pipeline.stages[1].id]);
  assert.deepEqual([c1.conditionSubType, c1.conditionOperator, c1.conditionValue], ['status', '==', 'open']);
  assert.deepEqual([c2.conditionSubType, c2.conditionOperator, c2.conditionValue], ['tags', 'index-of-true', [tag]]);
  assert.equal(radice.attributes.branches[1].segments[0].conditions[0].conditionOperator, '!=');
});

test('if_else: fase diversa dentro una pipeline tiene anche la pipeline', () => {
  // Sample Demo AI1: { pipeline, stage, operator: "!=" } diventava solo
  // pipelineStageId != e un'opportunita' di un'altra pipeline entrava nel ramo.
  const ramo = (conditions, match) => compila([{
    type: 'if_else',
    name: 'Esito',
    branches: [
      { name: 'Fuori fase', conditions, ...(match ? { match } : {}), steps: [sms('si')] },
      { name: 'Altrimenti', hasTag: tag, steps: [sms('no')] },
    ],
  }]);
  const condizioniDi = (c) => chain(c.plan[0].steps)[0].attributes.branches[0].segments[0].conditions
    .map((x) => [x.conditionSubType, x.conditionOperator, x.conditionValue]);

  const diversa = ramo([{ pipeline: pipeline.name, stage: pipeline.stages[1].name, operator: '!=' }, { opportunityStatus: 'open' }]);
  assert.deepEqual(diversa.errors, []);
  assert.deepEqual(condizioniDi(diversa), [
    ['pipelineId', '==', pipeline.id],
    ['pipelineStageId', '!=', pipeline.stages[1].id],
    ['status', '==', 'open'],
  ]);

  // Su == l'id della fase appartiene a una pipeline sola: la condizione resta una.
  assert.deepEqual(condizioniDi(ramo([{ pipeline: pipeline.name, stage: pipeline.stages[1].name, operator: '==' }])), [
    ['pipelineStageId', '==', pipeline.stages[1].id],
  ]);

  // In OR la coppia non sta in un segmento solo: il compilatore si ferma invece di allargare il ramo.
  const inOr = ramo([{ pipeline: pipeline.name, stage: pipeline.stages[1].name, operator: '!=' }, { opportunityStatus: 'open' }], 'any');
  assert.ok(inOr.errors.some((e) => e.includes('"match": "any"') && e.includes('pipeline')), inOr.errors.join('\n'));
});

test('if_else: condizioni fuori dagli insiemi chiusi si fermano', () => {
  const ramo = (conditions) => compila([{ type: 'if_else', branches: [{ name: 'a', conditions, steps: [sms('a')] }, { name: 'b', hasTag: tag, steps: [sms('b')] }] }]);
  assert.ok(ramo([{ opportunityStatus: 'abandoned' }]).errors.some((e) => e.includes('non confermato')));
  assert.ok(ramo([{ opportunityStatus: 'open', operator: 'contains' }]).errors.some((e) => e.includes('non ammesso')));
  assert.ok(ramo([{ tag, opportunityStatus: 'open' }]).errors.some((e) => e.includes('esattamente una')));
  assert.ok(ramo([]).errors.some((e) => e.includes('lista non vuota')));
  assert.ok(ramo([{ stage: 'x' }]).errors.some((e) => e.includes('esattamente una')));
  assert.ok(ramo([{ pipeline: pipeline.name, stage: 'Inesistente' }]).errors.some((e) => e.includes('non esiste nella pipeline')));
  const due = compila([{ type: 'if_else', branches: [{ name: 'a', hasTag: tag, conditions: [{ tag }], steps: [sms('a')] }, { name: 'b', hasTag: tag, steps: [sms('b')] }] }]);
  assert.ok(due.errors.some((e) => e.includes('alternativi')));
});

test('if_else annidato con un multi-path in un ramo: un grafo solo', () => {
  const c = compila([{
    type: 'if_else',
    name: 'Esterno',
    branches: [
      { name: 'Tag', hasTag: tag, steps: [{ type: 'find_opportunity', branches: [{ when: 'found', steps: [sms('f')] }] }] },
      { name: 'No tag', notHasTag: tag, steps: [{ type: 'if_else', name: 'Interno', branches: [
        { name: 'Aperta', conditions: [{ opportunityStatus: 'open' }], steps: [sms('a')] },
        { name: 'Non aperta', conditions: [{ opportunityStatus: 'open', operator: '!=' }], steps: [sms('b')] },
      ] }] },
    ],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  assert.equal(t.filter((x) => x.nodeType === 'condition-node').length, 2);
  assert.equal(t.filter((x) => x.type === 'transition').length, 2);
});

test('if_else: un passo tolto di proposito esce dal ramo, non diventa uno step', () => {
  const c = compile({
    client: 'fixture',
    run: 'R',
    workflows: [{ name: 'w', message_exit: { mode: 'none', reason: 'test' }, steps: [{
      type: 'if_else',
      branches: [
        { name: 'a', hasTag: tag, steps: [sms('a'), { type: 'assign_opportunity', user: 'Persona Che Non Esiste' }] },
        { name: 'b', notHasTag: tag, steps: [sms('b')] },
      ],
    }] }],
  }, inv, { fromName: 'F', fromEmail: 'f@example.invalid', recipientPolicy: { allowUniqueFuzzy: false, serviceAssigneeUserId: inventario.users[0].id } });
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  assert.ok(t.every((x) => x.type), 'uno step senza type e\' il sentinella scritto come step');
  assert.deepEqual(t.map((x) => x.type), ['router', 'router', 'sms', 'router', 'sms']);
});

test('remove_opportunity: scope obbligatorio, pipeline con "all", id al posto del nome', () => {
  const ok = compila([{ type: 'remove_opportunity', scope: 'all', pipeline: pipeline.name }]);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.plan[0].steps[0].attributes, { type: 'remove_opportunity', opportunity_to_be_found: 'all', pipeline_id: pipeline.id });
  assert.ok(ok.manual.some((m) => m.includes('azione distruttiva')), 'riga manuale sempre');
  const fuori = compila([{ type: 'remove_opportunity', scope: 'previous' }]);
  assert.ok(fuori.errors.some((e) => e.includes('fuori dall\'uscita "found"')));
  const inNotFound = compila([{ type: 'find_opportunity', branches: [{ when: 'not_found', steps: [{ type: 'remove_opportunity', scope: 'previous' }] }] }]);
  assert.ok(inNotFound.errors.some((e) => e.includes('fuori dall\'uscita "found"')));
  const dentro = compila([{ type: 'find_opportunity', branches: [{ when: 'found', steps: [
    { type: 'if_else', branches: [
      { name: 'a', hasTag: tag, steps: [{ type: 'remove_opportunity', scope: 'previous' }] },
      { name: 'b', notHasTag: tag, steps: [sms('b')] },
    ] },
  ] }] }]);
  assert.deepEqual(dentro.errors, []);
  assert.deepEqual(chain(dentro.plan[0].steps).find((x) => x.type === 'remove_opportunity').attributes, { type: 'remove_opportunity', opportunity_to_be_found: 'previous' });
  assert.ok(compila([{ type: 'remove_opportunity', pipeline: pipeline.name }]).errors.some((e) => e.includes('distruttiva')));
  assert.ok(compila([{ type: 'remove_opportunity', scope: 'all' }]).errors.some((e) => e.includes('senza "pipeline"')));
});

test('internal_create_opportunity: id di pipeline e fase, INTERNAL, stato open di default', () => {
  const c = compila([{ type: 'internal_create_opportunity', pipeline: pipeline.name, stage: pipeline.stages[0].name }]);
  assert.deepEqual(c.errors, []);
  const s = c.plan[0].steps[0];
  assert.equal(s.workflowsActionType, 'INTERNAL');
  assert.deepEqual(s.attributes, {
    pipelineId: pipeline.id,
    __customInputFields__: [
      { __customInputs__: {}, dataType: 'SINGLE_OPTIONS', filterField: 'pipelineStageId', value: pipeline.stages[0].id, valueFieldType: 'select' },
      { __customInputs__: {}, dataType: 'SINGLE_OPTIONS', filterField: 'status', value: 'open', valueFieldType: 'select' },
      { __customInputs__: {}, dataType: 'TEXT', filterField: 'name', value: '{{contact.name}}', valueFieldType: 'string' },
    ],
    type: 'internal_create_opportunity',
    __customInputs__: {},
  });
  assert.ok(compila([{ type: 'internal_create_opportunity', pipeline: pipeline.name }]).errors.some((e) => e.includes('senza "pipeline" e "stage"')));
  assert.ok(compila([{ type: 'internal_create_opportunity', pipeline: pipeline.name, stage: pipeline.stages[0].name, status: 'chiusa' }]).errors.some((e) => e.includes('non confermato')));
});

test('add_to_workflow: il workflow per nome diventa l\'id stringa; ignoto e se stesso si fermano', () => {
  const c = compila([{ type: 'add_to_workflow', workflow: 'nurturing' }]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { input_trigger_params: false, type: 'add_to_workflow', workflow_id: '3f1c2b9e-0000-4000-8000-00000000abcd' });
  assert.ok(compila([{ type: 'add_to_workflow', workflow: 'Altro' }]).errors.some((e) => e.includes('workflow "Altro" non esiste')));
  // Con ctx.run e ctx.fratelli (compile.mjs) "Nurturing" e' il workflow stesso dello spec:
  // si cerca come "[R] Nurturing", che l'inventario non ha. L'omonimo senza prefisso puo'
  // essere del cliente, quindi errore. Il giro per id sta nel test piu' sotto.
  assert.ok(compila([{ type: 'add_to_workflow', workflow: 'Nurturing' }], 'Nurturing').errors.some((e) => e.includes('non esiste ancora')));
  assert.ok(compila([{ type: 'add_to_workflow' }]).errors.some((e) => e.includes('senza "workflow"')));
});

test('drip: interval oggetto con timeUnit, unita\' dell\'insieme chiuso', () => {
  const c = compila([{ type: 'drip', batchSize: 10, interval: { value: 1, unit: 'hours' } }, sms('x')]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { batchSize: 10, interval: { timeUnit: 'hours', value: 1 } });
  assert.ok(compila([{ type: 'drip', batchSize: 10, interval: { value: 1, unit: 'weeks' } }]).errors.some((e) => e.includes('non ammessa')));
  assert.ok(compila([{ type: 'drip', interval: { value: 1, unit: 'hours' } }]).errors.some((e) => e.includes('batchSize')));
});

test('create_update_contact e remove_assigned_user: la forma dei golden', () => {
  const c = compila([
    { type: 'create_update_contact', fields: [{ field: 'email', value: 'x@example.invalid' }] },
    { type: 'remove_assigned_user' },
  ]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { fields: [{ field: 'email', value: 'x@example.invalid', title: 'Email', type: 'string', date: '' }] });
  assert.deepEqual(c.plan[0].steps[1].attributes, { type: 'remove_assigned_user' });
  assert.ok(compila([{ type: 'create_update_contact', fields: [{ field: 'id', value: 'x' }] }]).errors.some((e) => e.includes('non governato')));
});

test('copy_contact_to_subaccount: serve copyContactsFrom sulla destinazione (allowlist di fixture)', () => {
  const allow = {
    SORGENTE00000000001: { client: 'Sorgente', allowWrite: true },
    DESTSENZACAMPO00001: { client: 'Senza campo', allowWrite: true },
    DESTALTRASORGENTE01: { client: 'Altra sorgente', allowWrite: true, copyContactsFrom: ['UNALTRALOCATION0001'] },
    DESTOK0000000000001: { client: 'Ok', allowWrite: true, copyContactsFrom: ['SORGENTE00000000001'] },
    DESTSOLALETTURA0001: { client: 'Sola lettura', allowWrite: false, copyContactsFrom: ['SORGENTE00000000001'] },
  };
  const da = 'SORGENTE00000000001';
  assert.match(verificaCopia(allow, da, ['DESTSENZACAMPO00001']).errore, /non dichiara "copyContactsFrom"/);
  assert.match(verificaCopia(allow, da, ['DESTALTRASORGENTE01']).errore, /non e' in "copyContactsFrom"/);
  assert.deepEqual(verificaCopia(allow, da, ['DESTOK0000000000001']), { ids: ['DESTOK0000000000001'] });
  assert.deepEqual(verificaCopia(allow, da, ['Ok']), { ids: ['DESTOK0000000000001'] });
  assert.match(verificaCopia(allow, da, ['DESTSOLALETTURA0001']).errore, /allowWrite/);
  assert.match(verificaCopia(allow, da, ['FUORILISTA000000001']).errore, /non e' in locations.allow.json/);
  assert.match(verificaCopia(allow, da, [da]).errore, /location corrente/);
});

test('add_to_workflow: il workflow per nome diventa l\'id stringa; ignoto e se stesso si fermano', () => {
  const c = compila([{ type: 'add_to_workflow', workflow: 'nurturing' }]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { input_trigger_params: false, type: 'add_to_workflow', workflow_id: '3f1c2b9e-0000-4000-8000-00000000abcd' });
  assert.ok(compila([{ type: 'add_to_workflow', workflow: 'Altro' }]).errors.some((e) => e.includes('workflow "Altro" non esiste')));
  // Con ctx.run e ctx.fratelli (compile.mjs) "Nurturing" e' il workflow stesso dello spec:
  // si cerca come "[R] Nurturing", che l'inventario non ha. L'omonimo senza prefisso puo'
  // essere del cliente, quindi errore. Il giro per id sta nel test piu' sotto.
  assert.ok(compila([{ type: 'add_to_workflow', workflow: 'Nurturing' }], 'Nurturing').errors.some((e) => e.includes('non esiste ancora')));
  assert.ok(compila([{ type: 'add_to_workflow' }]).errors.some((e) => e.includes('senza "workflow"')));
});

test('drip: interval oggetto con timeUnit, unita\' dell\'insieme chiuso', () => {
  const c = compila([{ type: 'drip', batchSize: 10, interval: { value: 1, unit: 'hours' } }, sms('x')]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { batchSize: 10, interval: { timeUnit: 'hours', value: 1 } });
  assert.ok(compila([{ type: 'drip', batchSize: 10, interval: { value: 1, unit: 'weeks' } }]).errors.some((e) => e.includes('non ammessa')));
  assert.ok(compila([{ type: 'drip', interval: { value: 1, unit: 'hours' } }]).errors.some((e) => e.includes('batchSize')));
});

test('create_update_contact e remove_assigned_user: la forma dei golden', () => {
  const c = compila([
    { type: 'create_update_contact', fields: [{ field: 'email', value: 'x@example.invalid' }] },
    { type: 'remove_assigned_user' },
  ]);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes, { fields: [{ field: 'email', value: 'x@example.invalid', title: 'Email', type: 'string', date: '' }] });
  assert.deepEqual(c.plan[0].steps[1].attributes, { type: 'remove_assigned_user' });
  assert.ok(compila([{ type: 'create_update_contact', fields: [{ field: 'id', value: 'x' }] }]).errors.some((e) => e.includes('non governato')));
});

test('copy_contact_to_subaccount: serve copyContactsFrom sulla destinazione (allowlist di fixture)', () => {
  const allow = {
    SORGENTE00000000001: { client: 'Sorgente', allowWrite: true },
    DESTSENZACAMPO00001: { client: 'Senza campo', allowWrite: true },
    DESTALTRASORGENTE01: { client: 'Altra sorgente', allowWrite: true, copyContactsFrom: ['UNALTRALOCATION0001'] },
    DESTOK0000000000001: { client: 'Ok', allowWrite: true, copyContactsFrom: ['SORGENTE00000000001'] },
    DESTSOLALETTURA0001: { client: 'Sola lettura', allowWrite: false, copyContactsFrom: ['SORGENTE00000000001'] },
  };
  const da = 'SORGENTE00000000001';
  assert.match(verificaCopia(allow, da, ['DESTSENZACAMPO00001']).errore, /non dichiara "copyContactsFrom"/);
  assert.match(verificaCopia(allow, da, ['DESTALTRASORGENTE01']).errore, /non e' in "copyContactsFrom"/);
  assert.deepEqual(verificaCopia(allow, da, ['DESTOK0000000000001']), { ids: ['DESTOK0000000000001'] });
  assert.deepEqual(verificaCopia(allow, da, ['Ok']), { ids: ['DESTOK0000000000001'] });
  assert.match(verificaCopia(allow, da, ['DESTSOLALETTURA0001']).errore, /allowWrite/);
  assert.match(verificaCopia(allow, da, ['FUORILISTA000000001']).errore, /non e' in locations.allow.json/);
  assert.match(verificaCopia(allow, da, [da]).errore, /location corrente/);
});

test('add_to_workflow: pubblicato solo con allowPublished, se stesso per id, fratello col prefisso della run', () => {
  const voce = voceAzione('add_to_workflow');
  const errori = [];
  const r = { inv: { workflowsPublic: [
    { id: 'id-pubblicato', name: 'Attivo', status: 'published' },
    { id: 'id-fratello', name: '[A] Secondo', status: 'draft' },
    { id: 'id-proprio', name: '[A] Primo', status: 'draft' },
    { id: 'id-omonimo', name: 'Terzo', status: 'draft' },
  ] }, fail: (m) => { errori.push(m); return null; } };
  const ctx = () => ({ workflowName: 'Primo', run: 'A', fratelli: ['Primo', 'Secondo', 'Terzo'], manual: [] });
  const esegui = (s, c = ctx()) => { errori.length = 0; return { step: voce.compila({ type: 'add_to_workflow', ...s }, { r, ctx: c }), c }; };

  assert.equal(esegui({ workflow: 'Attivo' }).step, null);
  assert.ok(errori[0].includes('PUBBLICATO'));
  const pub = esegui({ workflow: 'Attivo', allowPublished: true });
  assert.equal(pub.step.attributes.workflow_id, 'id-pubblicato');
  assert.ok(pub.c.manual.some((m) => m.includes('PUBBLICATO')));

  assert.equal(esegui({ workflow: 'Secondo' }).step.attributes.workflow_id, 'id-fratello');
  assert.equal(esegui({ workflow: 'Terzo' }).step, null, 'fratello non ancora scritto: non si prende l\'omonimo senza prefisso');
  assert.ok(errori[0].includes('non esiste ancora'));

  assert.equal(esegui({ workflow: 'id-proprio' }).step, null, 'se stesso per id, anche nominato per id');
  assert.ok(errori[0].includes('verso se stesso'));
  assert.equal(esegui({ workflow: 'Primo' }).step, null);
});

test('if_else: una condizione su pipeline/fase lascia la riga "non verificato" in checklist, una volta per workflow', () => {
  const ramo = (n, cond) => ({ name: n, conditions: [cond], steps: [sms(n)] });
  const c = compila([{ type: 'if_else', branches: [
    ramo('a', { pipeline: pipeline.name, stage: pipeline.stages[1].name }),
    ramo('b', { pipeline: pipeline.name }),
  ] }]);
  assert.deepEqual(c.errors, []);
  assert.equal(c.manual.filter((m) => m.includes('NON VERIFICATO, la condizione su pipeline/fase')).length, 1);
  const soloTag = compila([{ type: 'if_else', branches: [{ name: 'a', hasTag: tag, steps: [sms('a')] }, { name: 'b', notHasTag: tag, steps: [sms('b')] }] }]);
  assert.equal(soloTag.manual.filter((m) => m.includes('NON VERIFICATO')).length, 0);
});

/*
 * goto (23/09/2026): salta a un passo per NOME, mai in avanti. Forma catturata dal
 * vivo sull'editor di test-location (non un probe API): `{ type: 'goto', attributes: {
 * targetNodeId, type: 'goto' } }`, senza `next`. La risoluzione, il controllo
 * "esiste prima di qui" e il controllo del ciclo stretto stanno in chain()
 * (risolviGoto, wf.mjs).
 */
test('goto: risolve il nome in targetNodeId, senza next, in catena semplice', () => {
  const c = compila([
    { type: 'wait', name: 'Attendi', value: 5, unit: 'days' },
    sms('Dopo'),
    { type: 'goto', name: 'Vai a Attendi', to: 'Attendi' },
  ]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  const wait = t.find((x) => x.name === 'Attendi');
  const salto = t.find((x) => x.type === 'goto');
  assert.deepEqual(salto.attributes, { type: 'goto', targetNodeId: wait.id });
  assert.equal(salto.next, undefined, 'un goto non porta next: e\' un salto, non fa strada dopo di se\'');
  assert.equal(salto.parentKey, t.find((x) => x.name === 'Dopo').id);
});

test('goto: funziona anche dentro l\'uscita di un multi-path, verso un passo di un\'altra uscita', () => {
  const c = compila([{
    type: 'find_opportunity',
    branches: [
      { when: 'found', steps: [sms('Invia SMS')] },
      { when: 'not_found', steps: [{ type: 'create_opportunity', name: 'Crea opportunita', pipeline: pipeline.name, stage: pipeline.stages[0].name }, { type: 'goto', to: 'Invia SMS' }] },
    ],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  const bersaglio = t.find((x) => x.name === 'Invia SMS');
  const salto = t.find((x) => x.type === 'goto');
  assert.equal(salto.attributes.targetNodeId, bersaglio.id);
});

/*
 * Difetto B (revisione avversariale del 23/09/2026): `controllaWorkflow`
 * inghiottiva OGNI eccezione di chain(), non solo quella per cui il catch era
 * nato (un passo che biforca in mezzo alla catena: quello lo vede gia'
 * `preflightSpec`/`inspectSteps` sullo spec grezzo, e resta silenzioso qui
 * apposta, vedi il test subito sotto). Bersaglio inesistente, salto in avanti e
 * ciclo stretto invece non li vedeva nessun altro punto: `compile()` diceva 0
 * errori e la scrittura vera moriva con uno stack trace dentro `saveWorkflow`.
 * Ora sono un fail strutturato: `errors` li porta, `plan` resta vuoto per quel
 * workflow, e chain() non va piu' richiamato "a mano" per farli emergere.
 */
test('goto: senza "to" si ferma subito; non ultimo della sua catena resta silenzioso qui (lo dice gia\' preflightSpec)', () => {
  assert.ok(compila([sms('a'), { type: 'goto' }]).errors.some((e) => e.includes('senza "to"')));

  // Il goto e' qui l'ultimo della sua catena: la posizione va bene, quindi l'unico
  // errore possibile e' quello di chain()/risolviGoto sul catch che NON deve
  // restare silenzioso (e' quello nuovo, difetto B).
  const inAvanti = compila([{ type: 'goto', to: 'Dopo' }, sms('Dopo')]);
  // qui il goto NON e' l'ultimo della sua catena: e' il caso per cui il catch di
  // controllaWorkflow e' nato (commit d2b9bbc, prima del goto) e per cui deve
  // restare silenzioso li', perche' lo stesso identico errore lo dice gia'
  // preflightSpec/inspectSteps sullo spec grezzo (rotto in un modo solo).
  assert.deepEqual(inAvanti.errors, []);
  assert.equal(inAvanti.plan.length, 1, 'il compilatore lo accetta lo stesso: e\' apply/preflightSpec a fermarlo');
  assert.throws(() => chain(inAvanti.plan[0].steps), /e' un goto e non e' l'ultimo/);

  const nonUltimo = compila([{ type: 'goto', to: 'a' }, sms('b')]);
  assert.deepEqual(nonUltimo.errors, []);
  assert.throws(() => chain(nonUltimo.plan[0].steps), /e' un goto e non e' l'ultimo della sua catena/);
});

test('goto: bersaglio inesistente e\' un errore del compilatore, non uno stack trace in apply', () => {
  const ignoto = compila([sms('a'), { type: 'goto', to: 'Non esiste' }]);
  assert.ok(ignoto.errors.some((e) => e.includes('nessun passo con questo nome')), ignoto.errors.join('\n'));
  assert.equal(ignoto.plan.length, 0, 'il workflow non finisce nel piano: niente da scrivere e poi far crashare apply');
});

test('goto: salto in avanti (bersaglio scritto DOPO, in un\'altra uscita) e\' lo stesso errore, dal compilatore', () => {
  // Un goto non si puo' mettere dentro un ramo di if_else (VIETATI_NEI_RAMI): per
  // "avanti" fra fratelli serve un multi-path. find_opportunity processa "found"
  // PRIMA di "not_found" (ordine dichiarato nella sua voce): un goto nell'uscita
  // "found" che punta a un passo scritto solo dentro "not_found" lo cerca quando
  // "not_found" non e' ancora stato visitato — indistinguibile da un nome che non
  // esiste affatto, stesso messaggio, stesso fail.
  const inAvanti = compila([{
    type: 'find_opportunity',
    branches: [
      { when: 'found', steps: [{ type: 'goto', to: 'Bersaglio' }] },
      { when: 'not_found', steps: [sms('Bersaglio')] },
    ],
  }]);
  assert.ok(inAvanti.errors.some((e) => e.includes('nessun passo con questo nome')), inAvanti.errors.join('\n'));
  assert.equal(inAvanti.plan.length, 0);
});

test('goto: un ciclo stretto senza wait e\' un errore del compilatore, lo stesso ciclo con un wait passa', () => {
  const senzaAttesa = compila([sms('Punto di ripartenza'), sms('Poi'), { type: 'goto', to: 'Punto di ripartenza' }]);
  assert.ok(senzaAttesa.errors.some((e) => e.includes('ciclo stretto')), senzaAttesa.errors.join('\n'));
  assert.equal(senzaAttesa.plan.length, 0);

  const conAttesa = compila([{ type: 'wait', name: 'Punto di ripartenza', value: 1, unit: 'days' }, sms('Poi'), { type: 'goto', to: 'Punto di ripartenza' }]);
  assert.deepEqual(conAttesa.errors, []);
  const t = chain(conAttesa.plan[0].steps);
  controllaGrafo(t);
  assert.equal(t.find((x) => x.type === 'goto').attributes.targetNodeId, t.find((x) => x.name === 'Punto di ripartenza').id);
});

test('goto: verso un ramo diverso (non un antenato) non e\' un ciclo, non pretende un\'attesa', () => {
  const c = compila([{
    type: 'if_else',
    branches: [
      { name: 'a', hasTag: tag, steps: [sms('Bersaglio')] },
      { name: 'b', notHasTag: tag, steps: [{
        type: 'find_opportunity',
        branches: [{ when: 'not_found', steps: [{ type: 'goto', to: 'Bersaglio' }] }],
      }] },
    ],
  }]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  controllaGrafo(t);
  assert.equal(t.find((x) => x.type === 'goto').attributes.targetNodeId, t.find((x) => x.name === 'Bersaglio').id);
});

test('goto: nomi duplicati risolvono al piu\' vicino, non al primo del documento', () => {
  const c = compila([
    { type: 'wait', name: 'X', value: 1, unit: 'days' },
    sms('mezzo'),
    { type: 'wait', name: 'X', value: 2, unit: 'days' },
    { type: 'goto', to: 'X' },
  ]);
  assert.deepEqual(c.errors, []);
  const t = chain(c.plan[0].steps);
  const [primaX, secondaX] = t.filter((x) => x.name === 'X');
  assert.equal(t.find((x) => x.type === 'goto').attributes.targetNodeId, secondaX.id);
  assert.notEqual(secondaX.id, primaX.id);
});

test('wait_condition: la rilettura vede un next ad array diventato altro', () => {
  const t = chain(compila([{ type: 'wait_condition', tag, timeout: { value: 1, unit: 'days' }, branches: [{ when: 'met', steps: [sms('m')] }] }]).plan[0].steps);
  const radice = t[0];
  assert.ok(Array.isArray(radice.next));
  assert.deepEqual(controllaRilettura(radice, structuredClone(radice)), []);
  assert.ok(controllaRilettura(radice, { ...structuredClone(radice), next: radice.next[0] }).some((p) => p.includes('next')));
});

test('if_else: fuori orario in OR, con le condizioni date_time del golden Ask AI', () => {
  const golden = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/golden-askai/askai-v3-if_else-data-ora.json'), 'utf8'));
  const attese = golden.templates[0].attributes.branches[0].segments[0].conditions;
  const c = compila([{
    type: 'if_else',
    name: 'Fuori orario?',
    branches: [
      {
        name: 'Fuori orario',
        match: 'any',
        conditions: [
          { dateTime: 'day_week', operator: '==', value: 'weekend' },
          { dateTime: 'time', operator: '<', value: 9 },
          { dateTime: 'time', operator: '>=', value: 18 },
        ],
        steps: [sms('fuori')],
      },
      { name: 'In orario', conditions: [{ dateTime: 'day_week', operator: '==', value: 'weekday' }], steps: [sms('dentro')] },
    ],
  }]);
  assert.deepEqual(c.errors, []);
  const [radice] = chain(c.plan[0].steps);
  const [fuori, dentro] = radice.attributes.branches;
  assert.equal(fuori.operator, 'and');
  assert.equal(fuori.segments.length, 1);
  assert.equal(fuori.segments[0].operator, 'or');
  assert.deepEqual(fuori.segments[0].conditions.map(({ id: _id, operator: _op, ...x }) => x), attese);
  assert.equal(dentro.segments[0].operator, 'and');
});

test('if_else: date_time e match fuori dal vocabolario provato si fermano', () => {
  const ramo = (b) => compila([{ type: 'if_else', branches: [{ name: 'a', steps: [sms('a')], ...b }, { name: 'b', hasTag: tag, steps: [sms('b')] }] }]);
  const ora = (x) => ramo({ conditions: [{ dateTime: 'time', ...x }] });
  for (const [esito, atteso] of [
    [ramo({ conditions: [{ dateTime: 'quarter_hour', operator: '==', value: '9:15' }] }), 'non provato'],
    [ora({ operator: '<=', value: 9 }), 'ammessi <, >='],
    [ora({ value: 9 }), '"operator" undefined'],
    [ora({ operator: '<' }), '"value" undefined'],
    [ora({ operator: '<', value: '9' }), '"value" "9"'],
    [ora({ operator: '<', value: 24 }), '"value" 24'],
    [ramo({ conditions: [{ dateTime: 'day_week', operator: '==', value: 'monday' }] }), '"value" "monday"'],
    [ramo({ match: 'xor', conditions: [{ tag }, { notTag: tag }] }), '"match" "xor"'],
    [ramo({ match: 'any', conditions: [{ tag }] }), 'almeno due voci'],
    [ramo({ match: 'any', hasTag: tag }), 'almeno due voci'],
  ]) {
    assert.ok(esito.errors.some((e) => e.includes(atteso)), `${atteso}\n${esito.errors.join('\n')}`);
  }
});

test('if_else: oltre dieci rami, un ramo in OR non si nega e la compilazione si ferma', () => {
  const rami = Array.from({ length: 11 }, (_, i) => ({ name: `r${i}`, conditions: [{ tag }], steps: [sms(`r${i}`)] }));
  rami[0] = { name: 'r0', match: 'any', conditions: [{ tag }, { notTag: tag }], steps: [sms('r0')] };
  const c = compila([{ type: 'if_else', name: 'Molti', branches: rami }]);
  assert.ok(c.errors.some((e) => e.includes('condizioni in OR')), c.errors.join('\n'));
});

test('if_else: oltre dieci rami, un ramo su giorno o ora da negare si ferma e dice dove spostarlo', () => {
  const rami = Array.from({ length: 11 }, (_, i) => ({ name: `r${i}`, conditions: [{ tag }], steps: [sms(`r${i}`)] }));
  const ora = { dateTime: 'day_week', operator: '==', value: 'weekend' };
  const inTesta = compila([{ type: 'if_else', name: 'Molti', branches: rami.map((b, i) => (i === 0 ? { ...b, conditions: [ora] } : b)) }]);
  assert.ok(inTesta.errors.some((e) => e.includes('date_time') && e.includes('ultimi 2 rami')), inTesta.errors.join('\n'));
  const inCoda = compila([{ type: 'if_else', name: 'Molti', branches: rami.map((b, i) => (i === 10 ? { ...b, conditions: [ora] } : b)) }]);
  assert.deepEqual(inCoda.errors, []);
});

test('if_else: un ramo in OR e un confronto su giorno o ora lasciano ognuno la sua riga NON VERIFICATO', () => {
  const nonVerificate = (b) => compila([{ type: 'if_else', branches: [{ name: 'a', steps: [sms('a')], ...b }, { name: 'b', hasTag: tag, steps: [sms('b')] }] }])
    .manual.filter((m) => m.includes('NON VERIFICATO'));
  const or = nonVerificate({ match: 'any', conditions: [{ tag }, { notTag: tag }] });
  assert.equal(or.length, 1);
  assert.ok(or[0].includes('una sola condizione'), or[0]);
  const ora = nonVerificate({ conditions: [{ dateTime: 'time', operator: '>=', value: 18 }] });
  assert.equal(ora.length, 1);
  assert.ok(ora[0].includes('fuso orario'), ora[0]);
  assert.equal(nonVerificate({ match: 'all', conditions: [{ tag }, { notTag: tag }] }).length, 0);
});

test('if_else: date_time con chiavi estranee o con un\'ora che non distingue niente si ferma', () => {
  const ramo = (c) => compila([{ type: 'if_else', branches: [{ name: 'a', conditions: [c], steps: [sms('a')] }, { name: 'b', hasTag: tag, steps: [sms('b')] }] }]);
  for (const [c, atteso] of [
    [{ dateTime: 'day_week', operator: '==', value: 'weekend', stage: 'Nuovo' }, '"stage"'],
    [{ dateTime: 'time', operator: '<', value: 0 }, 'sempre falso'],
    [{ dateTime: 'time', operator: '>=', value: 0 }, 'sempre vero'],
  ]) {
    const { errors } = ramo(c);
    assert.ok(errors.some((e) => e.includes(atteso)), `${atteso}\n${errors.join('\n')}`);
  }
  assert.deepEqual(ramo({ dateTime: 'time', operator: '>=', value: 1 }).errors, []);
});
