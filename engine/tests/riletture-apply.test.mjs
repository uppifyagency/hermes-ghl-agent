import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const url = (path) => JSON.stringify(new URL(path, import.meta.url).href);

const harness = `
  import { mock } from 'node:test';
  import assert from 'node:assert/strict';
  process.env.GHL_FROM_NAME = 'Fixture'; process.env.GHL_FROM_EMAIL = 'fixture@example.test';
  let seq = 0, workflows, triggers, calls, validations, faults;
  globalThis.reset = (f = {}) => { workflows = new Map(); triggers = new Map(); calls = []; validations = []; faults = f; };
  const route = (path) => path.includes('/list?') ? 'list' : path.includes('/trigger?') ? 'trigger'
    : /\\/trigger(\\/|$)/.test(path) ? 'trigger' : /\\/(auto-save|commit-auto-save|validate-workflows)$/.test(path) ? path.split('/').at(-1)
    : 'workflow';
  globalThis.counts = () => {
    const byRoute = {};
    for (const key of calls.map(c => c.method + ' ' + route(c.path))) byRoute[key] = (byRoute[key] || 0) + 1;
    return byRoute;
  };
  globalThis.writes = () => calls.filter(c => c.method !== 'GET');
  globalThis.fault = (key, value) => { faults[key] = value; };
  globalThis.workflowPuts = () => calls.filter(c => c.method === 'PUT' && route(c.path) === 'workflow');
  globalThis.validated = () => validations;
  globalThis.server = () => ({ workflows, triggers });
  globalThis.seed = (wf, wfTriggers = []) => { workflows.set(wf.id, wf); triggers.set(wf.id, wfTriggers); };
  // Una persona salva nell'editor: version nuova e passi suoi.
  globalThis.personaSalva = (id) => { const w = workflows.get(id); w.version++;
    w.workflowData = { templates: [{ id: 'umano', type: 'wait', name: 'modifica umana' }] }; };
  // Il manifest della run con la sola riga del ledger di un workflow.
  globalThis.ledger = (name, row) => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync } = process.getBuiltinModule('node:fs');
    const { join } = process.getBuiltinModule('node:path');
    const root = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'ledger-'));
    const manifestPath = 'artifacts/fixture/run-manifest.run-T.json';
    mkdirSync(join(root, 'artifacts/fixture'), { recursive: true });
    const binding = { client: 'fixture', run: 'T', locationId: 'local', sourceSha256: null, specSha256: null };
    writeFileSync(join(root, manifestPath), JSON.stringify({ manifestId: 'm', ...binding, expectedWorkflowNames: [name],
      workflowRecovery: { schemaVersion: 1, binding, workflows: { [name]: { name, triggerIds: [], ...row } } } }));
    globalThis.journal = () => JSON.parse(readFileSync(join(root, manifestPath), 'utf8')).workflowRecovery.workflows[name];
    return { root, manifestPath, client: 'fixture', run: 'T' };
  };
  const ok = (data = {}) => ({ ok: true, status: 200, data });
  // salvaDopo: una persona salva nell'editor subito dopo la nostra scrittura con questa etichetta.
  const ghl = async (method, path, options = {}) => {
    const risposta = await serverFinto(method, path, options);
    const etichetta = method + ' ' + route(path);
    if (method !== 'GET' && faults.salvaDopo === etichetta) {
      faults.salvaDopo = null;
      personaSalva(route(path) === 'trigger' ? options.body.workflowId : path.split('/').filter(Boolean)[2]);
    }
    return risposta;
  };
  const serverFinto = async (method, path, options = {}) => {
    calls.push({ method, path, body: options.body });
    const kind = route(path);
    const id = path.split('?')[0].split('/').filter(Boolean)[2];
    if (kind === 'list') { const rows = [...workflows.values()].filter(w => !w.deleted && w.name)
      .map(w => ({ id: w.id, name: w.name, type: 'workflow', status: w.status })); return { hasMore:false, rows, count: rows.length }; }
    if (kind === 'trigger' && method === 'GET') {
      const wfId = new URL(path, 'http://x').searchParams.get('workflowId');
      const letti = ok({ triggers: structuredClone(triggers.get(wfId) || []) });
      if (faults.triggerAppare) { triggers.get(wfId).push({ id: 'manuale01', type: 'contact_tag', active: false }); faults.triggerAppare = false; }
      return letti;
    }
    if (kind === 'trigger' && method === 'POST') {
      const created = { ...options.body, id: 'tr' + String(++seq).padStart(8, '0') };
      if (!faults.triggerVanishes) triggers.get(options.body.workflowId).push(created);
      if (faults.publishOnTrigger) workflows.get(options.body.workflowId).status = 'published';
      return { id: created.id };
    }
    if (kind === 'trigger' && method === 'DELETE') {
      if (faults.deleteNotFound) return { ok: false, status: 404, data: {} };
      for (const list of triggers.values()) list.splice(list.findIndex(t => t.id === id), 1);
      return ok();
    }
    if (method === 'POST' && kind === 'workflow') {
      const created = 'wf' + String(++seq).padStart(8, '0');
      workflows.set(created, { id: created, type: 'workflow', version: 0, workflowData: { templates: [] },
        ...(faults.otherLocation ? { locationId: 'other' } : {}) });
      triggers.set(created, faults.activeTrigger ? [{ id: 'live' + created, active: true }] : []);
      return { id: created };
    }
    const w = workflows.get(id);
    if (kind === 'auto-save') {
      // autoSaveSenzaCas: il server accetta una version stale, e una persona ha salvato appena prima.
      if (faults.autoSaveSenzaCas) { faults.autoSaveSenzaCas = false; personaSalva(id); }
      else assert.equal(options.body.version, w.version, 'auto-save with the current version');
      w.version++;
      return ok({ ...structuredClone(w), status: undefined });
    }
    if (kind === 'commit-auto-save') {
      assert.equal(options.body.version, w.version, 'commit with the version read after auto-save');
      if (faults.commitDropsName) w.name = undefined;
      return ok({ msg: 'Workflow committed successfully' });
    }
    if (kind === 'validate-workflows') {
      if (faults.validateDropsName) w.name = '';
      if (faults.validateChangesContent) { w.workflowData.templates[0].attributes.tags = ['altro']; w.version++; }
      validations.push({ body: options.body, version: w.version, triggers: structuredClone(triggers.get(id)) });
      return faults.invalid ? { ok: false, status: 400, data: { valid: false, message: 'Fields is required' } } : ok({ valid: true });
    }
    if (method === 'PUT') {
      assert.equal(options.body.version, w.version, 'PUT with the current version');
      if (!faults.ignoreName) w.name = options.body.name;
      w.status = options.body.status;
      if (!faults.perdeSpunte) for (const k of ['allowMultiple', 'allowMultipleOpportunity']) if (k in options.body) w[k] = options.body[k];
      if (options.body.workflowData) w.workflowData = structuredClone(options.body.workflowData);
      w.version++;
      if (faults.put503 && options.body.workflowData) { faults.put503 = false; throw new Error('503 Service Unavailable'); }
      return {};
    }
    if (method === 'DELETE') { w.deleted = true; return ok(); }
    // Il documento vero non porta status: sta solo nella lista.
    if (method === 'GET') {
      const { status, ...doc } = structuredClone(w);
      if (faults.personaSalva) { faults.personaSalva = false; personaSalva(id); }
      return faults.docSenzaNome ? { ...doc, name: undefined } : doc;
    }
    throw new Error('Unexpected request ' + method + ' ' + path);
  };
  const { eseguiScrittura } = await import(${url('../src/ghl/scrittura.mjs')});
  const muta = (r) => eseguiScrittura(r, { leggiIdentita: async () => {}, chiama: ghl, location: 'local',
    scrivi: (body) => ghl(r.metodo, r.path, { body, raw: r.raw, beforeWrite: r.beforeWrite }) });
  mock.module(${url('../src/ghl/client.mjs')}, { namedExports: {
    ghl, muta, pit: ghl, ROOT: '.', CLIENT: 'fixture', ARTIFACTS: '.', SESSION_FILE: '.', LOCATION: 'local', COMPANY: 'company',
    USER: 'service', PIT: undefined, hasSession: () => false, isMain: () => false,
  } });
  globalThis.wf = await import(${url('../src/ghl/wf.mjs')});
  globalThis.applyOne = (await import(${url('../src/run/run.mjs')})).applyOne;
  globalThis.revisionaUno = (await import(${url('../src/run/review.mjs')})).revisionaUno;
  globalThis.plan = (name) => ({ name,
    steps: [{ id: 'step-' + name.length, type: 'add_contact_tag', name: 'Tag', attributes: { tags: ['fixture'] } }],
    triggers: [{ type: 'contact_tag', name: 'Tag aggiunto', conditions: [] }] });
  globalThis.options = (extra = {}) => ({ publish: false, memoria: new Map(), adopt: false, skipDrifted: false,
    statusPerId: [], ledgerContext: null, ...extra });
`;

function runWithModuleMocks(body) {
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', harness + body],
    { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

test('a new workflow with a trigger is written with one read per question', () => {
  runWithModuleMocks(`
    reset();
    const result = await applyOne(plan('[A] Nuovo'), options());
    assert.equal(result.ok, true);
    assert.equal(result.steps, 1);
    assert.deepEqual(result.triggers.map(t => t.type), ['contact_tag']);
    const reads = counts();
    // Una lista per mutazione (7), nessun'altra: la verifica della nomina sta nell'attesa del primo trigger.
    for (const [route, ceiling] of Object.entries({ 'GET list': 7, 'GET workflow': 7, 'GET trigger': 7 })) {
      assert.ok(reads[route] <= ceiling, route + ': ' + reads[route] + ' reads, ceiling ' + ceiling);
    }
    assert.equal(reads['POST workflow'], 1);
    assert.equal(reads['POST trigger'], 1);
    const [validation] = validated();
    assert.equal(validation.body.name, '[A] Nuovo');
    assert.equal(validation.body.version, validation.version, 'validate sees the committed document');
    assert.equal(validation.body.workflowData.templates.length, 1);
    assert.deepEqual(validation.body.newTriggers.map(t => [t.type, t.id]), validation.triggers.map(t => [t.type, t.id]));
  `);
});

test('a new workflow is written with re-entry and multiple opportunities on, and the readback proves it', () => {
  runWithModuleMocks(`
    reset();
    const result = await applyOne(plan('[A] Spunte'), options());
    assert.equal(result.ok, true);
    assert.equal(result.impostazioniOk, true);
    assert.deepEqual(result.impostazioni, { allowMultiple: true, allowMultipleOpportunity: true });
    for (const put of workflowPuts().filter(c => c.body.workflowData)) {
      assert.equal(put.body.allowMultiple, true);
      assert.equal(put.body.allowMultipleOpportunity, true);
    }
  `);
});

test('a server that drops the workflow settings leaves the write not ok and the review names them', () => {
  runWithModuleMocks(`
    reset({ perdeSpunte: true });
    const result = await applyOne(plan('[A] Spunte perse'), options());
    assert.equal(result.impostazioniOk, false);
    assert.equal(result.ok, false);
    const review = await revisionaUno(plan('[A] Spunte perse'), result);
    assert.deepEqual(review.differenze.filter(d => d.perche === 'spunta del workflow non accesa').map(d => d.percorso),
      ['allowMultiple', 'allowMultipleOpportunity']);
  `);
});

test('a workflow created by apply is deleted when its write fails', () => {
  runWithModuleMocks(`
    reset({ invalid: true });
    const error = await applyOne(plan('[A] Pulibile'), options()).then(() => null, e => e);
    assert.match(error.message, /validate-workflows non superato/);
    assert.equal(error.cleanedUp, true);
    assert.equal(server().workflows.get(error.workflowId).deleted, true);
  `);
});

test('an existing draft taken over with --adopt is not listed twice and gets no new workflow', () => {
  runWithModuleMocks(`
    reset();
    seed({ id: 'existing01', name: '[A] Esistente', type: 'workflow', version: 4, status: 'draft',
      workflowData: { templates: [{ id: 'old', type: 'add_contact_tag', name: 'Old', attributes: {} }] } });
    const row = { id: 'existing01', name: '[A] Esistente', status: 'draft' };
    const result = await applyOne(plan('[A] Esistente'), options({ adopt: true, statusPerId: [row] }));
    assert.equal(result.ok, true);
    assert.equal(result.id, 'existing01');
    assert.equal(counts()['POST workflow'], undefined);
    assert.ok(counts()['GET list'] <= 6, 'GET list: ' + counts()['GET list']);
  `);
});

test('a published workflow is left untouched', () => {
  runWithModuleMocks(`
    reset();
    seed({ id: 'published1', name: '[A] Live', type: 'workflow', version: 4, status: 'published',
      workflowData: { templates: [] } }, [{ id: 'livetrig1', type: 'contact_tag', active: true }]);
    const row = { id: 'published1', name: '[A] Live', status: 'published' };
    const result = await applyOne(plan('[A] Live'), options({ adopt: true, statusPerId: [row] }));
    assert.equal(result.ok, false);
    assert.match(result.error, /PUBBLICATO/);
    assert.deepEqual(writes(), []);
  `);
});

test('a created workflow that is not a fresh draft is never named or written', () => {
  runWithModuleMocks(`
    for (const [fault, message] of [['activeTrigger', /trigger attivo/], ['otherLocation', /location diversa/]]) {
      reset({ [fault]: true });
      await assert.rejects(applyOne(plan('[A] Sporco'), options()), message);
      assert.deepEqual(workflowPuts(), [], fault);
      assert.equal(counts()['POST trigger'], undefined, fault);
    }
  `);
});

test('a name the server does not apply stops the creation', () => {
  runWithModuleMocks(`
    reset({ ignoreName: true });
    await assert.rejects(applyOne(plan('[A] Senza nome'), options()), /riserva non applicato/);
    assert.equal(counts()['POST trigger'], undefined);
  `);
});

test('a workflow published during the write gets no steps', () => {
  runWithModuleMocks(`
    reset({ publishOnTrigger: true });
    await assert.rejects(applyOne(plan('[A] Pubblicato a meta'), options()), /non è in draft|status=published/);
    assert.deepEqual(workflowPuts().filter(c => c.body.workflowData), []);
  `);
});

test('a trigger that does not materialize after the save fails the workflow', () => {
  runWithModuleMocks(`
    reset({ triggerVanishes: true });
    const result = await applyOne(plan('[A] Trigger orfano'), options());
    assert.equal(result.ok, false);
    assert.equal(result.triggersOk, false);
    assert.deepEqual(result.triggerMancanti, ['contact_tag']);
  `);
});

test('a name lost by the commit stops the save before validation', () => {
  runWithModuleMocks(`
    reset({ commitDropsName: true });
    await assert.rejects(applyOne(plan('[A] Nome perso'), options()), /perso il nome/);
    assert.deepEqual(validated(), []);
  `);
});

test('a red validation stops the save', () => {
  runWithModuleMocks(`
    reset({ invalid: true });
    await assert.rejects(applyOne(plan('[A] Invalido'), options()), /validate-workflows non superato/);
  `);
});

test('review reads the workflow and its triggers in one wait and reuses the apply validate when the content is the proof', () => {
  runWithModuleMocks(`
    reset();
    const w = plan('[A] Rivisto');
    const applied = await applyOne(w, options());
    fault('invalid', true);
    const before = counts();
    const esito = await revisionaUno(w, applied, { riusaValidate: true });
    const after = counts();
    assert.equal(after['GET workflow'] - before['GET workflow'], 1);
    assert.equal(after['GET trigger'] - before['GET trigger'], 1);
    assert.equal(after['POST validate-workflows'], before['POST validate-workflows'], 'nessun secondo validate');
    assert.deepEqual(esito.validate, applied.save.validate);
    assert.equal(esito.validate.ok, true, 'il validate di apply, non quello del server di adesso');
  `);
});

test('review validates live what changed after apply, and every receipt it was not asked to trust', () => {
  runWithModuleMocks(`
    for (const cambio of ['contenuto', 'version', 'non richiesto', 'ricevuta di un altra run']) {
      reset();
      const w = plan('[A] Toccato dopo');
      const applied = await applyOne(w, options());
      const doc = server().workflows.get(applied.id);
      if (cambio === 'contenuto') doc.workflowData.templates[0].name = 'Cambiato a mano';
      if (cambio === 'version') doc.version++;
      fault('invalid', true);
      const before = counts()['POST validate-workflows'];
      const ricevuta = cambio === 'ricevuta di un altra run' ? { ...applied, scritto: false, riusato: true } : applied;
      const esito = await revisionaUno(w, ricevuta, { riusaValidate: cambio !== 'non richiesto' });
      assert.equal(counts()['POST validate-workflows'] - before, 1, cambio);
      const validation = validated().at(-1);
      assert.equal(validation.body.name, '[A] Toccato dopo');
      assert.deepEqual(validation.body.newTriggers.map(t => t.id), validation.triggers.map(t => t.id));
      assert.equal(esito.validate.ok, false, cambio);
      assert.equal(esito.ok, false, cambio);
    }
  `);
});

test('a trigger delete the server does not apply stops the next write in the same wait', () => {
  runWithModuleMocks(`
    reset({ deleteNotFound: true });
    seed({ id: '2226860d-7b85-4752-9d16-e6bd8bafe2a3', name: '[A] Ostinato', type: 'workflow', version: 3, status: 'draft', workflowData: { templates: [] } },
      [{ id: 'still002', type: 'contact_tag', active: false }]);
    const error = await wf.setTriggers('2226860d-7b85-4752-9d16-e6bd8bafe2a3', plan('[A] Ostinato').triggers, { cancellabili: ['still002'] }).then(() => null, e => e);
    assert.match(error?.message ?? '', /still002 ancora presente/);
    assert.equal(counts()['DELETE trigger'], 1);
    assert.equal(counts()['POST trigger'], undefined);
  `);
});

test('a trigger added after apply read the workflow stops the trigger writes', () => {
  runWithModuleMocks(`
    reset({ triggerAppare: true });
    seed({ id: 'existing02', name: '[A] Toccato', type: 'workflow', version: 4, status: 'draft', workflowData: { templates: [] } }, []);
    const row = { id: 'existing02', name: '[A] Toccato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Toccato'), options({ adopt: true, statusPerId: [row] })), /trigger cambiati/);
    assert.equal(counts()['POST trigger'], undefined);
    assert.deepEqual(workflowPuts(), []);
  `);
});

test('a name the list shows but the document lost stops the step write', () => {
  runWithModuleMocks(`
    reset({ docSenzaNome: true });
    await assert.rejects(applyOne(plan('[A] Nome a meta'), options()), /riserva non applicato/);
    assert.deepEqual(workflowPuts().filter(c => c.body.workflowData), []);
  `);
});

// F7 (REVIEW 02/11): una persona salva fra la foto su cui si decide e la prima scrittura. La PUT
// prendeva la version appena riletta e sostituiva il suo lavoro.
test('a draft saved by a person after apply read it gets no write', () => {
  runWithModuleMocks(`
    reset({ personaSalva: true });
    seed({ id: 'existing03', name: '[A] Salvato', type: 'workflow', version: 4, status: 'draft', workflowData: { templates: [] } }, []);
    const row = { id: 'existing03', name: '[A] Salvato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Salvato'), options({ adopt: true, statusPerId: [row] })), /version/);
    assert.deepEqual(writes(), []);
    assert.equal(server().workflows.get('existing03').workflowData.templates[0].id, 'umano');
  `);
});

// L'ultima osservazione nel ledger descrive il guscio vuoto della fixture.
const inVolo = (id) => ({ id, state: 'write_uncertain', observedFingerprint: '006734105b3a55571381875fc72e3607', observedVersion: 2, operations: [
  { kind: 'create', state: 'response', id }, { kind: 'apply', state: 'intent', id }, { stage: 'workflow_put', state: 'intent' }] });
const ricordoLive = `
  const { ricordoDiCreazione } = await import(${url('../src/run/rirun.mjs')});
  const ricordoLive = async (id, name) => ricordoDiCreazione({ journal: journal(), foto: await wf.snapshot(id, 'draft'),
    triggers: await wf.getTriggers(id), desired: plan(name) });
`;

test('recovery: a person saving between decision and write leaves no write in flight, so the draft stays theirs', () => {
  runWithModuleMocks(ricordoLive + `
    reset({ personaSalva: true });
    seed({ id: 'reserved04', name: '[A] Riservato', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Riservato', ${JSON.stringify(inVolo('reserved04'))});
    const row = { id: 'reserved04', name: '[A] Riservato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Riservato'), options({ ledgerContext, statusPerId: [row] })), /version/);
    assert.deepEqual(writes(), []);
    assert.equal(await ricordoLive('reserved04', '[A] Riservato'), null);
  `);
});

test('recovery: our write that failed after every stage was observed is not rewritten once a person changes it', () => {
  runWithModuleMocks(ricordoLive + `
    reset({ invalid: true });
    seed({ id: 'reserved05', name: '[A] Rifiutato', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Rifiutato', ${JSON.stringify(inVolo('reserved05'))});
    const row = { id: 'reserved05', name: '[A] Rifiutato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Rifiutato'), options({ ledgerContext, statusPerId: [row] })), /validate-workflows/);
    assert.ok(await ricordoLive('reserved05', '[A] Rifiutato'), 'untouched since our last observation: ours');
    personaSalva('reserved05');
    assert.equal(await ricordoLive('reserved05', '[A] Rifiutato'), null);
  `);
});

test('recovery: a PUT that landed before a 503 stays ours and is rewritten', () => {
  runWithModuleMocks(ricordoLive + `
    reset({ put503: true });
    seed({ id: 'reserved06', name: '[A] Atterrato', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Atterrato', ${JSON.stringify(inVolo('reserved06'))});
    const row = { id: 'reserved06', name: '[A] Atterrato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Atterrato'), options({ ledgerContext, statusPerId: [row] })), /503/);
    const live = await wf.snapshot('reserved06', 'draft');
    assert.notEqual(journal().observedFingerprint, live.impronta, 'the landed PUT changed the draft after our last observation');
    assert.ok(await ricordoLive('reserved06', '[A] Atterrato'));
    const ripresa = await applyOne(plan('[A] Atterrato'), options({ ledgerContext, statusPerId: [row] }));
    assert.equal(ripresa.ok, true);
  `);
});

// Regola 4 dentro un piano: una persona che salva fra due nostre scritture non viene sostituita.
// Fino al 02/11 solo la prima scrittura confrontava la version della foto; le altre prendevano
// quella appena riletta, e applyOne finiva ok=true sopra il lavoro della persona.
const draftVuoto = (id, name) => `
  seed({ id: '${id}', name: '${name}', type: 'workflow', version: 4, status: 'draft', workflowData: { templates: [] } }, []);
  const row = { id: '${id}', name: '${name}', status: 'draft' };
`;

test('a person saving an existing draft between our trigger and our PUT keeps their save', () => {
  runWithModuleMocks(`
    reset({ salvaDopo: 'POST trigger' });
    ${draftVuoto('existing07', '[A] Fra trigger e PUT')}
    await assert.rejects(applyOne(plan('[A] Fra trigger e PUT'), options({ statusPerId: [row] })), /una persona ha salvato/);
    assert.deepEqual(workflowPuts().filter(c => c.body.workflowData), []);
    assert.equal(server().workflows.get('existing07').workflowData.templates[0].id, 'umano');
  `);
});

test('a person saving a workflow the run just created keeps their save, and the draft is not cleaned up', () => {
  runWithModuleMocks(`
    reset({ salvaDopo: 'POST trigger' });
    const error = await applyOne(plan('[A] Creato toccato'), options()).then(() => null, e => e);
    assert.match(error?.message ?? 'applyOne finished without error', /una persona ha salvato/);
    const doc = server().workflows.get(error.workflowId);
    assert.notEqual(doc.deleted, true);
    assert.equal(doc.workflowData.templates[0].id, 'umano');
  `);
});

test('a person saving between our PUT and our auto-save keeps their save', () => {
  runWithModuleMocks(`
    reset({ salvaDopo: 'PUT workflow' });
    ${draftVuoto('existing08', '[A] Fra PUT e auto-save')}
    await assert.rejects(applyOne(plan('[A] Fra PUT e auto-save'), options({ statusPerId: [row] })), /una persona ha salvato/);
    assert.equal(counts()['PUT auto-save'], undefined);
    assert.equal(counts()['POST commit-auto-save'], undefined);
    assert.equal(server().workflows.get('existing08').workflowData.templates[0].id, 'umano');
  `);
});

test('an auto-save answered with a version that is not ours stops the save', () => {
  runWithModuleMocks(`
    reset({ autoSaveSenzaCas: true });
    ${draftVuoto('existing09', '[A] Auto-save altrui')}
    await assert.rejects(applyOne(plan('[A] Auto-save altrui'), options({ statusPerId: [row] })), /una persona ha salvato/);
    assert.equal(counts()['POST commit-auto-save'], undefined);
  `);
});

test('a person saving after our last write is not recorded as ours, and the next run stops', () => {
  runWithModuleMocks(`
    const { initializeManifest, recordPhase, writeArtifactJson } = await import(${url('../src/run/manifest.mjs')});
    const { evidenceRowsForResults, memoriaPrecedente, decidiRiscrittura } = await import(${url('../src/run/rirun.mjs')});
    const { mkdirSync, mkdtempSync, writeFileSync } = process.getBuiltinModule('node:fs');
    const { join } = process.getBuiltinModule('node:path');
    const NAME = '[B] Ricevuta';
    reset({ salvaDopo: 'POST validate-workflows' });
    const r1 = await applyOne(plan(NAME), options());
    assert.equal(r1.ok, false, 'the re-read is the person save, not ours');
    const root = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'ricevuta-'));
    const outDir = join(root, 'artifacts', 'fixture'); mkdirSync(outDir, { recursive: true });
    const spec = { client: 'Fixture', run: 'B', workflows: [{ name: NAME }] };
    const specPath = join(root, 'spec.json'); writeFileSync(specPath, JSON.stringify(spec));
    const init = initializeManifest({ root, artifactsDir: outDir, specPath, spec, client: 'fixture', location: 'location', run: 'B', workflowNames: [NAME] });
    const identita = join(outDir, 'identity.run-B.json');
    writeArtifactJson(identita, { status: 'PASS', client: 'fixture', locationId: 'location', manifestId: init.manifest.manifestId, companyId: 'company', actorId: 'actor' });
    recordPhase({ root, manifestFilePath: init.file, phase: 'identity', artifactFile: identita, status: 'passed',
      extra: { manifestId: init.manifest.manifestId, companyId: 'company', actorId: 'actor' } });
    const piano = join(outDir, 'plan.run-B.json'); writeArtifactJson(piano, { plan: [{ name: NAME }] });
    recordPhase({ root, manifestFilePath: init.file, phase: 'plan', artifactFile: piano, status: 'passed' });
    const applied = join(outDir, 'applied.run-B.json');
    writeArtifactJson(applied, evidenceRowsForResults([{ ...r1, scritto: true }], new Map(), []));
    recordPhase({ root, manifestFilePath: init.file, phase: 'apply', artifactFile: applied, status: 'passed' });
    const memoria = memoriaPrecedente(outDir, 'B');
    const foto = await wf.snapshot(r1.id, 'draft');
    assert.equal(decidiRiscrittura(NAME, foto, memoria.get(NAME)).via, 'ferma');
    const r2 = await applyOne(plan(NAME), options({ memoria, statusPerId: [{ id: r1.id, name: NAME, status: 'draft' }] }));
    assert.equal(r2.scritto, false);
    assert.equal(server().workflows.get(r1.id).workflowData.templates[0].id, 'umano');
  `);
});

test('recovery: a person saving between our trigger and our PUT leaves no write in flight, so the draft stays theirs', () => {
  runWithModuleMocks(ricordoLive + `
    reset({ salvaDopo: 'POST trigger' });
    seed({ id: 'reserved07', name: '[A] Recovery toccato', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Recovery toccato', ${JSON.stringify(inVolo('reserved07'))});
    const row = { id: 'reserved07', name: '[A] Recovery toccato', status: 'draft' };
    await assert.rejects(applyOne(plan('[A] Recovery toccato'), options({ ledgerContext, statusPerId: [row] })), /una persona ha salvato/);
    assert.equal(server().workflows.get('reserved07').workflowData.templates[0].id, 'umano');
    assert.equal(await ricordoLive('reserved07', '[A] Recovery toccato'), null);
  `);
});

test('recovery: a person saving after our last write is not recorded as ours in the ledger', () => {
  runWithModuleMocks(ricordoLive + `
    reset({ salvaDopo: 'POST validate-workflows' });
    seed({ id: 'reserved08', name: '[A] Ledger toccato', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Ledger toccato', ${JSON.stringify(inVolo('reserved08'))});
    const row = { id: 'reserved08', name: '[A] Ledger toccato', status: 'draft' };
    const result = await applyOne(plan('[A] Ledger toccato'), options({ ledgerContext, statusPerId: [row] }));
    assert.equal(result.ok, false);
    assert.equal(journal().state, 'write_uncertain');
    assert.equal(await ricordoLive('reserved08', '[A] Ledger toccato'), null);
  `);
});

test('without a person the same writes stay ok and ours, with and without the ledger', () => {
  runWithModuleMocks(ricordoLive + `
    reset();
    ${draftVuoto('existing10', '[A] Nessuno')}
    assert.equal((await applyOne(plan('[A] Nessuno'), options({ statusPerId: [row] }))).ok, true);
    assert.equal((await applyOne(plan('[A] Creato'), options())).ok, true);
    seed({ id: 'reserved09', name: '[A] Ledger pulito', type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger('[A] Ledger pulito', ${JSON.stringify(inVolo('reserved09'))});
    const pulito = { id: 'reserved09', name: '[A] Ledger pulito', status: 'draft' };
    assert.equal((await applyOne(plan('[A] Ledger pulito'), options({ ledgerContext, statusPerId: [pulito] }))).ok, true);
    assert.equal(journal().state, 'applied');
    assert.ok(await ricordoLive('reserved09', '[A] Ledger pulito'));
  `);
});

test('una modifica umana dopo la PUT atterrata con 503 resta intatta alla ripresa', () => {
  runWithModuleMocks(`
    reset({ put503: true });
    const id = 'reserved07', name = '[A] Conserva revisione';
    seed({ id, name, type: 'workflow', version: 2, status: 'draft', workflowData: { templates: [] } }, []);
    const ledgerContext = ledger(name, ${JSON.stringify(inVolo('reserved07'))});
    const opt = options({ ledgerContext, statusPerId: [{ id, name, status: 'draft' }] });
    await assert.rejects(applyOne(plan(name), opt), /503/);
    personaSalva(id);
    const prima = structuredClone(server().workflows.get(id));
    const numeroScritture = writes().length;
    await assert.rejects(applyOne(plan(name), opt), /ownership|observation/);
    assert.equal(writes().length, numeroScritture);
    assert.deepEqual(server().workflows.get(id), prima);
  `);
});

test('apply rifiuta un nome perso durante validate', () => runWithModuleMocks(`
  reset({validateDropsName:true});
  const w = plan('[A] Salvato');
  const a = await applyOne(w, options());
  assert.equal(a.ok, false);
`));

test('review confronta i byte successivi a una validazione dal vivo', () => runWithModuleMocks(`
  reset();
  const w = plan('[A] Revisione'); w.triggers = [];
  const a = await applyOne(w, options());
  server().workflows.get(a.id).version++;
  fault('validateChangesContent', true);
  const r = await revisionaUno(w, a, { riusaValidate: true });
  assert.equal(r.ok, false);
  assert.ok(r.differenze.length);
`));
