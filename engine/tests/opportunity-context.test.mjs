import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.GHL_LOCATION_ID = 'fixture-location';
const inventory = JSON.parse(readFileSync('tests/fixtures/inventory.json', 'utf8'));
const { compile } = await import('../src/compile/compile.mjs');
const {
  REGISTRO_CONTESTO_OPPORTUNITA,
  erroriContestoOpportunita,
  inserisciFindPrimaDegliUpdate,
  triggerPortaOpportunita,
} = await import('../src/compile/trigger/contesto-opportunita.mjs');
const { nomiTrigger } = await import('../src/compile/registro.mjs');
const { chain } = await import('../src/ghl/wf.mjs');

const pipeline = inventory.pipelines[0];
const stage = pipeline.stages[0];
const options = { fromName: 'F', fromEmail: 'f@example.invalid' };
const compileWorkflow = (trigger, steps) => compile({
  client: 'fixture',
  run: 'FIND',
  workflows: [{ name: 'w', trigger, steps }],
}, inventory, options);

test('appointment: find automatico prima dell update, pipeline e seguito in entrambi i rami', () => {
  const result = compileWorkflow(
    { kind: 'appointment', calendar: inventory.calendars[0].name, status: 'confirmed' },
    [
      { type: 'update_opportunity', name: 'Sposta', pipeline: pipeline.name, stage: stage.name, status: 'won' },
      { type: 'sms', name: 'Conferma', body: 'Conferma appuntamento' },
    ],
  );

  assert.deepEqual(result.errors, []);
  const [find] = result.plan[0].steps;
  assert.equal(find.type, 'find_opportunity');
  assert.deepEqual(find.attributes.__customInputFields__, [
    { filterField: 'pipeline_id', secondValue: pipeline.id, value: 'eq' },
    { filterField: 'status', secondValue: 'open', value: 'eq' },
  ]);
  assert.deepEqual(find.percorsi[0].passi.map((step) => step.type), ['internal_update_opportunity', 'sms']);
  assert.deepEqual(find.percorsi[1].passi.map((step) => step.type), ['sms']);
});

// Harbor Bistro, run AI1, "Rogito fissato": trigger su appuntamento e update di fase. Il find
// inserito era `sorting: latest` con la sola pipeline, e "latest" prende anche una pratica chiusa
// piu' recente di quella del rogito. Nessuna riga nel piano lo diceva.
test('find implicito: solo pratiche aperte della pipeline, nella forma dell editor, e lo dice in checklist', () => {
  const result = compile({
    client: 'fixture',
    run: 'FIND',
    workflows: [{
      name: 'Rogito fissato',
      trigger: { kind: 'appointment', calendar: inventory.calendars[0].name, status: 'new' },
      steps: [
        { type: 'update_opportunity', name: 'Sposta Rogito fissato', pipeline: pipeline.name, stage: stage.name },
        { type: 'sms', name: 'Conferma rogito', body: 'Confermiamo il rogito' },
        { type: 'update_opportunity', name: 'Sposta ancora', pipeline: pipeline.name, stage: stage.name },
      ],
    }],
  }, inventory, options);

  assert.deepEqual(result.errors, []);
  const [find] = result.plan[0].steps;
  assert.equal(find.name, 'Trova opportunita per Sposta Rogito fissato');
  assert.deepEqual(find.attributes.__customInputFields__, [
    { filterField: 'pipeline_id', secondValue: pipeline.id, value: 'eq' },
    { filterField: 'status', secondValue: 'open', value: 'eq' },
  ]);
  assert.equal(find.attributes.sorting, undefined, 'latest prende anche una pratica chiusa piu recente');
  assert.equal(find.attributes.pipeline_id, undefined);

  const scelta = result.manual.filter((riga) => riga.includes('Trova opportunita per Sposta Rogito fissato')
    && riga.includes('aperta piu\' recente') && riga.includes(`"${pipeline.name}"`)
    && riga.includes('puo\' non essere quella dell\'evento'));
  assert.equal(scelta.length, 1, result.manual.join('\n'));
  const stato = result.manual.filter((riga) => riga.includes('NON VERIFICATO')
    && riga.includes('Trova opportunita per Sposta Rogito fissato'));
  assert.equal(stato.length, 1, result.manual.join('\n'));
  // Il secondo update e' dentro "found", con la pratica gia' in contesto: nessun altro find.
  // Nel ramo not_found il seguito ne inserisce uno suo: due righe, la scelta e lo stato.
  assert.equal(result.manual.filter((riga) => riga.includes('Trova opportunita per Sposta ancora')).length, 2,
    result.manual.join('\n'));
});

test('find implicito: un update senza pipeline si ferma con un errore che dice come scegliere la pratica', () => {
  const result = compileWorkflow(
    { kind: 'appointment', calendar: inventory.calendars[0].name, status: 'confirmed' },
    [{ type: 'update_opportunity', name: 'Chiudi vinta', status: 'won' }],
  );

  assert.equal(result.plan.length, 0);
  assert.ok(result.errors.some((e) => e.includes('"Chiudi vinta"') && e.includes('senza "pipeline"')
    && e.includes('find_opportunity') && e.includes('"status": "open"')), result.errors.join('\n'));
});

test('trigger di pipeline: update diretto, senza find duplicato', () => {
  const result = compileWorkflow(
    { kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: stage.name },
    [{ type: 'update_opportunity', pipeline: pipeline.name, stage: stage.name, status: 'won' }],
  );

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.plan[0].steps.map((step) => step.type), ['internal_update_opportunity']);
});

test('find esplicito: update nel ramo found non viene duplicato', () => {
  const result = compileWorkflow(
    { kind: 'appointment', calendar: inventory.calendars[0].name, status: 'confirmed' },
    [{
      type: 'find_opportunity',
      pipeline: pipeline.name,
      branches: [{
        when: 'found',
        steps: [{ type: 'update_opportunity', pipeline: pipeline.name, stage: stage.name, status: 'won' }],
      }, { when: 'not_found', steps: [] }],
    }],
  );

  assert.deepEqual(result.errors, []);
  const [find] = result.plan[0].steps;
  assert.equal(find.type, 'find_opportunity');
  assert.deepEqual(find.percorsi[0].passi.map((step) => step.type), ['internal_update_opportunity']);
});

test('controllo strutturale segnala un update senza contesto', () => {
  const errors = erroriContestoOpportunita([
    { type: 'internal_update_opportunity', name: 'Update' },
  ], { triggerKind: 'appointment' });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /senza opportunita nel contesto/);
});

test('registro: tutti i trigger reali hanno contesto presente, assente o esplicitamente ignoto', () => {
  for (const kind of nomiTrigger()) {
    assert.ok(Object.hasOwn(REGISTRO_CONTESTO_OPPORTUNITA, kind), kind);
    assert.ok([true, false, null].includes(REGISTRO_CONTESTO_OPPORTUNITA[kind].portaOpportunita), kind);
    assert.ok(REGISTRO_CONTESTO_OPPORTUNITA[kind].prova, kind);
  }
});

inventory.customFields.push({
  id: 'FixturePracticeNote', name: 'Nota pratica', dataType: 'TEXT', model: 'opportunity',
});
const updateField = { type: 'update_opportunity_field', field: 'Nota pratica', value: 'Pratica A' };
const updateStage = { type: 'update_opportunity', pipeline: pipeline.name, stage: stage.name, status: 'won' };
const note = { type: 'add_notes', body: 'Seguito conservato' };
const router = (steps) => ({
  type: 'if_else', branches: [
    { name: 'Nella fase', conditions: [{ pipeline: pipeline.name, stage: stage.name }], steps },
    { name: 'Altra fase', conditions: [{ pipeline: pipeline.name, stage: stage.name, operator: '!=' }], steps: [] },
  ],
});

for (const update of [updateStage, updateField, { ...updateField, type: 'update_opportunity_custom_field' }]) {
  test(`opportunity_changed: conserva A senza latest B per ${update.type}`, () => {
    // Contratto documentale del vendor: Update usa la pratica del trigger senza Find.
    // Qui proviamo solo il grafo compilato, non un'esecuzione A/B del motore GHL.
    for (const steps of [[update, note], [router([router([update, note])])]]) {
      const lowered = inserisciFindPrimaDegliUpdate(steps, {
        opportunita: triggerPortaOpportunita('opportunity_changed'),
      });
      assert.deepEqual(lowered, steps, 'nessuna selezione latest o pipeline dedotta dai router');
      const result = compileWorkflow({ kind: 'opportunity_changed' }, steps);
      assert.deepEqual(result.errors, []);
      assert.equal(result.plan.length, 1, 'il workflow richiesto resta applicabile');
      assert.equal(result.plan[0].triggers[0].type, 'opportunity_changed');
      const templates = chain(result.plan[0].steps);
      assert.equal(templates.some((s) => s.type === 'find_opportunity'), false);
      const [emitted] = templates.filter((s) => s.type === 'internal_update_opportunity');
      assert.ok(emitted, 'viene emessa la nuova Update, non la vecchia Create/Update');
      assert.equal(emitted.workflowsActionType, 'INTERNAL');
      assert.equal(emitted.attributes.type, 'internal_update_opportunity');
      assert.ok(emitted.attributes.__customInputFields__.length > 0);
    }
  });
}

test('un trigger futuro ignoto non autorizza un find latest implicito', () => {
  const steps = [updateStage];
  assert.deepEqual(inserisciFindPrimaDegliUpdate(steps, {
    opportunita: triggerPortaOpportunita('trigger_non_classificato'),
  }), steps);
  assert.match(erroriContestoOpportunita([{ type: 'internal_update_opportunity' }], {
    triggerKind: 'trigger_non_classificato',
  })[0], /trigger_non_classificato.*associazione.*non provata/);
});

test('update field senza contesto: errore azionabile, nessun no-op o latest automatico', () => {
  for (const trigger of [{ kind: 'manual' }, { kind: 'contact_created' }, {
    kind: 'appointment', calendar: inventory.calendars[0].name, status: 'confirmed',
  }]) {
    const result = compileWorkflow(trigger, [updateField, note]);
    assert.equal(result.plan.length, 0);
    assert.ok(result.errors.some((e) => /find_opportunity.*found.*latest.*pratica/.test(e)), result.errors.join('\n'));
  }
});

test('contesto legacy di pipeline: entrambi gli update nei router annidati restano diretti', () => {
  const result = compileWorkflow({ kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: stage.name },
    [router([router([updateField, updateStage])])]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.plan[0].steps[0].rami[0].passi[0].rami[0].passi.map((s) => s.type),
    ['internal_update_opportunity', 'internal_update_opportunity']);
});

test('find esplicito: found abilita entrambi gli update, senza aggiungere filtri dedotti dal router', () => {
  const result = compileWorkflow({ kind: 'opportunity_changed' }, [{
    type: 'find_opportunity', branches: [
      { when: 'found', steps: [router([router([updateField, updateStage])])] },
      { when: 'not_found', steps: [note] },
    ],
  }]);
  assert.deepEqual(result.errors, []);
  const [find] = result.plan[0].steps;
  assert.equal(find.attributes.sorting, 'latest');
  assert.equal(find.attributes.pipeline_id, undefined);
  assert.deepEqual(find.percorsi[0].passi[0].rami[0].passi[0].rami[0].passi.map((s) => s.type),
    ['internal_update_opportunity', 'internal_update_opportunity']);
  assert.deepEqual(find.percorsi[1].passi.map((s) => s.type), ['add_notes']);
});

test('find not_found: il fratello found e le condizioni di pipeline non danno contesto al campo', () => {
  const result = compileWorkflow({ kind: 'opportunity_created', pipeline: pipeline.name }, [{
    type: 'find_opportunity', pipeline: pipeline.name, branches: [
      { when: 'found', steps: [updateField] },
      { when: 'not_found', steps: [router([updateField])] },
    ],
  }]);
  assert.equal(result.plan.length, 0);
  assert.ok(result.errors.some((e) => /Opportunity Not Found.*senza opportunita nel contesto/.test(e)), result.errors.join('\n'));
});

test('opportunity_changed: not_found esplicito non autorizza un secondo latest implicito', () => {
  const steps = [{
    type: 'find_opportunity', pipeline: pipeline.name, branches: [
      { when: 'found', steps: [note] },
      { when: 'not_found', steps: [router([updateStage])] },
    ],
  }];
  assert.deepEqual(inserisciFindPrimaDegliUpdate(steps, {
    opportunita: triggerPortaOpportunita('opportunity_changed'),
  }), steps);
  const result = compileWorkflow({ kind: 'opportunity_changed' }, steps);
  assert.equal(result.plan.length, 0);
  assert.ok(result.errors.some((e) => /Opportunity Not Found.*associazione.*non provata/.test(e)), result.errors.join('\n'));
});

const multiPaths = [
  ['wait_condition', (steps) => ({
    type: 'wait_condition', tag: inventory.tags[0], timeout: { value: 1, unit: 'days' },
    branches: [{ when: 'met', steps }, { when: 'timeout', steps: [note] }],
  })],
  ['workflow_split', (steps) => ({
    type: 'workflow_split', branches: [
      { name: 'A', percent: 50, steps }, { name: 'B', percent: 50, steps: [note] },
    ],
  })],
];
for (const [name, multiPath] of multiPaths) {
  test(`${name}: gli update annidati richiedono contesto anche nelle uscite multi-path`, () => {
    for (const update of [updateStage, updateField]) {
      const steps = [multiPath([router([update])])];
      const absent = compileWorkflow({ kind: 'manual' }, steps);
      assert.equal(absent.plan.length, 0, 'un contenitore multi-path non aggira il controllo');
      assert.ok(absent.errors.some((e) => /associazione.*non provata/.test(e)), absent.errors.join('\n'));
      const known = compileWorkflow({ kind: 'opportunity_changed' }, steps);
      assert.deepEqual(known.errors, []);
      assert.equal(known.plan[0].steps[0].percorsi[0].passi[0].rami[0].passi[0].type, 'internal_update_opportunity');
      assert.equal(chain(known.plan[0].steps).some((s) => s.type === 'find_opportunity'), false);
      assert.equal(erroriContestoOpportunita(known.plan[0].steps, {
        triggerKind: 'trigger_non_classificato',
      }).length, 1, 'un kind ignoto resta bloccato nello stesso percorso compilato');
    }
  });
}

for (const createType of ['create_opportunity', 'internal_create_opportunity']) {
  const create = { type: createType, pipeline: pipeline.name, stage: stage.name };
  test(`${createType}: opportunity_changed conserva il contesto evento preesistente`, () => {
    const result = compileWorkflow({ kind: 'opportunity_changed' }, [create, updateField, updateStage]);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.plan[0].steps.map((s) => s.type),
      [createType, 'internal_update_opportunity', 'internal_update_opportunity']);
  });
  test(`${createType}: creare non prova la selezione per gli update successivi`, () => {
    for (const update of [updateField, updateStage]) {
      const result = compileWorkflow({ kind: 'manual' }, [create, update]);
      assert.equal(result.plan.length, 0, 'nessuna selezione inventata della pratica appena creata');
      assert.ok(result.errors.some((e) => /creazione.*non prova/.test(e)), result.errors.join('\n'));
      assert.ok(erroriContestoOpportunita([
        { type: createType }, { type: 'internal_update_opportunity' },
      ], { triggerKind: 'manual' }).length > 0, 'il validatore indipendente non concede contesto alla creazione');
    }
  });

  test(`${createType}: found conserva la selezione precedente, not_found non la acquisisce creando`, () => {
    const makeSteps = (notFoundSteps) => [{
      type: 'find_opportunity', pipeline: pipeline.name, branches: [
        { when: 'found', steps: [create, router([updateField, updateStage])] },
        { when: 'not_found', steps: notFoundSteps },
      ],
    }];
    const found = compileWorkflow({ kind: 'manual' }, makeSteps([create, note]));
    assert.deepEqual(found.errors, []);
    assert.deepEqual(found.plan[0].steps[0].percorsi[0].passi[1].rami[0].passi.map((s) => s.type),
      ['internal_update_opportunity', 'internal_update_opportunity']);
    const notFound = compileWorkflow({ kind: 'manual' }, makeSteps([create, router([updateField])]));
    assert.equal(notFound.plan.length, 0);
    assert.ok(notFound.errors.some((e) => /Opportunity Not Found.*creazione.*non prova/.test(e)), notFound.errors.join('\n'));
  });
}
