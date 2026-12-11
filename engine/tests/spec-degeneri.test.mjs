import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEGENERI = join(ROOT, 'tests/fixtures/degeneri');

const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
// Prima dell'import: client.mjs legge GHL_LOCATION_ID al caricamento e si rifiuta
// di partire senza. Import dinamico per questo, non per gusto.
process.env.GHL_LOCATION_ID = inventario.location.id;
const { compile, checkSpec, preflightSpec } = await import(join(ROOT, 'src/compile/compile.mjs'));

const leggi = (dir, f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const compila = (spec, inv = inventario) => compile(spec, inv, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });

/** L'errore che il compilatore aggiunge quando l'unico step della fixture e' caduto. */
const CONSEGUENZA = /non ha nessuno step compilabile/;

const CASI = [
  { file: 'sms-senza-testo.json', errore: /passo "Messaggio di benvenuto": sms senza "body"/ },
  { file: 'attesa-senza-durata.json', errore: /attesa senza durata utile \("value": undefined\)/ },
  { file: 'attesa-unita-inventata.json', errore: /unita' d'attesa "giorni" non confermata/ },
  { file: 'attesa-senza-unita.json', errore: /unita' d'attesa "undefined" non confermata/ },
  { file: 'trigger-senza-giorni.json', errore: /trigger opportunity_decay: senza "days"/ },
  { file: 'proprietario-senza-nome.json', errore: /assign_user senza "user"/ },
  { file: 'task-senza-assegnatario.json', errore: /task senza "assignTo"/ },
  { file: 'destinatario-opportunity-owner.json', errore: /"assignTo": "opportunity_owner" non e' ancora scritto dal compilatore[^]*ricetta-referente-per-reparto/ },
  { file: 'goal-senza-uscita.json', errore: /goal senza "whenUnmet" valido/ },
  { file: 'ramo-senza-condizioni.json', errore: /ramo "Si": nessuna condizione/ },
  { file: 'opportunita-che-non-si-muove.json', errore: /update_opportunity senza "status"/ },
  { file: 'ora-senza-valore.json', errore: /ramo "Fuori orario", condizione 1: dateTime time con "value" undefined/ },
  { file: 'attesa-data-opportunita-campo-custom.json', errore: /attesa "opportunityDate" con "field" "Data scadenza contratto": provato solo forecast_expected_close_date/ },
  { file: 'campo-citato-inesistente.json', errore: /passo "Conferma": campo "Indirizzo di ritiro" non esiste sulla location/ },
];

for (const caso of CASI) {
  test(`${caso.file}: errore bloccante, non un warning`, () => {
    const c = compila(leggi(DEGENERI, caso.file));

    assert.ok(c.errors.some((e) => caso.errore.test(e)),
      `nessun errore combacia con ${caso.errore}\nerrori: ${JSON.stringify(c.errors, null, 2)}`);

    // Un warning non ferma la run: se il difetto finisse li', la scrittura partirebbe.
    assert.equal(c.warnings.length, 0, `il difetto e' finito fra i warning: ${c.warnings.join(' / ')}`);

    // La fixture e' rotta in un modo solo: ogni altro errore sarebbe un difetto
    // della fixture, e un test che accetta errori a caso non prova niente.
    for (const e of c.errors) {
      assert.ok(caso.errore.test(e) || CONSEGUENZA.test(e), `errore inatteso: ${e}`);
    }
  });
}

test('trigger senza un campo obbligatorio: lo ferma il controllo offline, prima del setup', () => {
  assert.deepEqual(preflightSpec(leggi(DEGENERI, 'trigger-senza-giorni.json')),
    ['workflows[0]: trigger opportunity_decay: senza "days" (intero >= 1): quanti giorni senza attivita\'.']);
});

const multiMessaggio = () => leggi(DEGENERI, 'multi-messaggio-senza-uscita.json');
const copia = (spec) => JSON.parse(JSON.stringify(spec));

test('due messaggi senza uscita esplicita: errore bloccante', () => {
  const c = compila(multiMessaggio());
  assert.ok(c.errors.some((e) => /messaggi al contatto senza uscita esplicita/.test(e)),
    `nessun errore message_exit: ${JSON.stringify(c.errors, null, 2)}`);
});

test('due messaggi con goal valido: controllo superato', () => {
  const spec = multiMessaggio();
  spec.workflows[0].steps.push({
    type: 'goal',
    name: 'Esci se il contatto ha risposto',
    tag: 'lead-acme-sailing',
    whenUnmet: 'exit',
  });
  const c = compila(spec);
  assert.deepEqual(c.errors, []);
});

test('due messaggi con message_exit none motivato: controllo superato', () => {
  const spec = multiMessaggio();
  spec.workflows[0].message_exit = {
    mode: 'none',
    reason: 'Messaggi transazionali del fixture, senza evento automatico di uscita.',
  };
  const c = compila(spec);
  assert.deepEqual(c.errors, []);
});

test('un solo messaggio senza uscita: non richiede goal', () => {
  const spec = copia(multiMessaggio());
  spec.workflows[0].steps.pop();
  const c = compila(spec);
  assert.deepEqual(c.errors, []);
});

test('senza-run.json: si ferma sulla busta, prima di guardare gli step', () => {
  const spec = leggi(DEGENERI, 'senza-run.json');
  assert.deepEqual(spec.workflows[0].steps.map((s) => s.type), ['add_notes']);

  const busta = checkSpec(spec);
  assert.equal(busta.length, 1);
  assert.match(busta[0], /manca "run"/);
  // Il perche' e' meta' del messaggio: senza `run` la review legge il piano di
  // un'altra run e lo dichiara conforme.
  assert.match(busta[0], /piano di un'altra run/);

  // E lo stesso errore deve uscire anche da compile(), che e' il punto di
  // strozzatura: chi chiama compile() senza passare da run.mjs non deve poterlo saltare.
  const c = compila(spec);
  assert.ok(c.errors.some((e) => /manca "run"/.test(e)));
});

test('checkSpec: i campi della busta, uno per uno', () => {
  const ok = { client: 'X', run: 'A', workflows: [{ name: 'W', steps: [] }] };
  assert.deepEqual(checkSpec(ok), []);

  assert.match(checkSpec({ ...ok, client: '  ' })[0], /manca "client"/);
  assert.match(checkSpec({ ...ok, workflows: [] })[0], /niente da compilare/);
  assert.match(checkSpec({ ...ok, workflows: [{ name: '' }] })[0], /workflows\[0\] senza "name"/);

  // Un `run` che non e' utilizzabile in un nome di file e' peggio di uno assente:
  // `plan.run-../../etc.json` non e' un errore che si nota leggendo il referto.
  for (const run of ['A/B', '../fuga', 'con spazio', 'x'.repeat(17)]) {
    assert.match(checkSpec({ ...ok, run })[0], /non e' utilizzabile in un nome di file/, `accettato run=${JSON.stringify(run)}`);
  }
  for (const run of ['A', 'B', 'RIRUN', 'run_2', 'a-b']) {
    assert.deepEqual(checkSpec({ ...ok, run }), [], `rifiutato run=${JSON.stringify(run)}`);
  }

  // Un setup malformato si ferma qui, prima dell'autore e della review semantica.
  for (const setup of [[], 'x', null]) {
    assert.match(checkSpec({ ...ok, setup }).join('\n'), /"setup" deve essere un oggetto/, `accettato setup=${JSON.stringify(setup)}`);
  }
  for (const setup of [JSON.parse('{"__proto__":[]}'), { 'custom fields': [] }, { constructor: [] }]) {
    assert.match(checkSpec({ ...ok, setup }).join('\n'), /setup: chiave .* non valida/, `accettato setup=${JSON.stringify(setup)}`);
  }
  assert.deepEqual(checkSpec({ ...ok, setup: { tags: ['a'], custom_fields: [] } }), []);
});

test('tag e notifiche interne senza asset/destinatario sono bloccanti', () => {
  const tagSpec = {
    client: 'X', run: 'A',
    workflows: [{ name: 'W', steps: [{ type: 'add_contact_tag', tags: ['tag-non-inventato'] }] }],
  };
  const tagCompiled = compila(tagSpec, { ...inventario, tags: [] });
  assert.match(tagCompiled.errors.join('\n'), /tag "tag-non-inventato" non esiste/);
  assert.equal(tagCompiled.plan.length, 0);
  assert.equal(tagCompiled.workflowResults[0].applicable, false);

  const notificationSpec = {
    client: 'X', run: 'A',
    workflows: [{ name: 'W', steps: [{ type: 'internal_notification', subject: 'S', body: 'B' }] }],
  };
  const notificationCompiled = compila(notificationSpec);
  assert.match(notificationCompiled.errors.join('\n'), /internal_notification senza "assignTo"/);
});

test('remove_contact_tag: tag sconosciuto è bloccante', () => {
  const spec = {
    client: 'X', run: 'A',
    workflows: [{ name: 'W', steps: [{ type: 'remove_contact_tag', tags: ['tag-assente'] }] }],
  };
  const c = compila(spec, { ...inventario, tags: ['tag-presente'] });
  assert.match(c.errors.join('\n'), /tag "tag-assente" non esiste/);
});

test('resolver: custom field, lost reason e calendar duplicati sono bloccanti', () => {
  const field = inventario.customFields.find((item) => item.model === 'contact');
  const fieldSpec = { client: 'X', run: 'A', workflows: [{ name: 'W', steps: [{ type: 'update_contact_field', field: field.name, value: 'x' }] }] };
  const fieldInventory = { ...inventario, customFields: [field, { ...field, id: `${field.id}-duplicate` }] };
  assert.match(compila(fieldSpec, fieldInventory).errors.join('\n'), /campo custom.*ambiguo/);

  const lostSpec = { client: 'X', run: 'A', workflows: [{ name: 'W', steps: [{ type: 'update_opportunity', pipeline: 'check-up ai', stage: 'lead', status: 'lost', lostReason: 'No fit' }] }] };
  const lostInventory = { ...inventario, lostReasons: [{ id: 'reason-a', name: 'No fit' }, { id: 'reason-b', name: 'no fit' }] };
  assert.match(compila(lostSpec, lostInventory).errors.join('\n'), /lost reason.*ambigua/);

  const calendarSpec = { client: 'X', run: 'A', workflows: [{ name: 'W', steps: [{ type: 'generate_booking_link', calendar: 'consulenza spot' }] }] };
  const calendar = inventario.calendars[0];
  const calendarInventory = { ...inventario, calendars: [calendar, { ...calendar, id: `${calendar.id}-duplicate` }] };
  assert.match(compila(calendarSpec, calendarInventory).errors.join('\n'), /calendario.*ambiguo/);
});

test('workflow_goal usa gli stessi requisiti di goal', () => {
  const spec = {
    client: 'X', run: 'A',
    workflows: [{ name: 'W', steps: [{ type: 'workflow_goal', name: 'Obiettivo' }] }],
  };
  const errors = preflightSpec(spec);
  assert.match(errors.join('\n'), /goal senza "tag"/);
  const valid = {
    ...spec,
    workflows: [{ name: 'W', steps: [{ type: 'workflow_goal', name: 'Obiettivo', tag: 'lead-acme-sailing', whenUnmet: 'exit' }] }],
  };
  assert.deepEqual(compila(valid).errors, []);
});

test('preflight spec ferma un requisito prima dell inventario', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{ name: 'W', steps: [{ type: 'email', subject: 'Oggetto' }] }],
  };
  assert.match(preflightSpec(spec).join('\n'), /workflows\[0\]\.steps\[0\]: email senza "body"/);
});

const MESSAGE_EXIT = /messaggi al contatto senza uscita esplicita/;
const preflightW = (steps) => preflightSpec({ client: 'X', run: 'A', workflows: [{ name: 'W', steps }] }).join('\n');
const unMessaggioPerRamo = () => ({
  type: 'if_else',
  branches: [
    { name: 'Si', hasTag: 'risposto', steps: [{ type: 'email', subject: 'A', body: 'a' }] },
    { name: 'No', notHasTag: 'risposto', steps: [{ type: 'sms', body: 'b' }] },
  ],
});

test('preflight: i rami di un if_else sono alternativi, un messaggio per ramo non chiede uscita', () => {
  assert.doesNotMatch(preflightW([unMessaggioPerRamo()]), MESSAGE_EXIT);
});

test('preflight: un messaggio prima del router piu\' uno in un ramo fa 2 sullo stesso percorso', () => {
  assert.match(preflightW([{ type: 'sms', body: 'prima' }, unMessaggioPerRamo()]), /"W": 2 messaggi al contatto senza uscita esplicita/);
});

test('preflight: dentro find_opportunity found, un if_else con un messaggio per ramo passa', () => {
  const steps = [{
    type: 'find_opportunity',
    branches: [
      { when: 'found', steps: [unMessaggioPerRamo()] },
      { when: 'not_found', steps: [{ type: 'sms', body: 'nessuna' }] },
    ],
  }];
  assert.doesNotMatch(preflightW(steps), MESSAGE_EXIT);
});

test('preflight: un messaggio in found prima dell\'if_else annidato fa 2 sul percorso found', () => {
  const steps = [{
    type: 'find_opportunity',
    branches: [
      { when: 'found', steps: [{ type: 'sms', body: 'trovata' }, unMessaggioPerRamo()] },
      { when: 'not_found', steps: [] },
    ],
  }];
  assert.match(preflightW(steps), /"W": 2 messaggi al contatto senza uscita esplicita/);
});

// Un goto riporta il contatto su un passo gia' contato, anche in un'altra uscita:
// per percorso non si puo' contare, quindi resta la somma di tutti i messaggi.
test('preflight: con un goto si contano tutti i messaggi, anche su uscite alternative', () => {
  const steps = [{
    type: 'find_opportunity',
    branches: [
      { when: 'found', steps: [{ type: 'sms', name: 'Invia SMS', body: 'a' }] },
      { when: 'not_found', steps: [{ type: 'sms', body: 'b' }, { type: 'goto', to: 'Invia SMS' }] },
    ],
  }];
  assert.match(preflightW(steps), /"W": 2 messaggi al contatto senza uscita esplicita/);
});

test('preflight ferma un router non ultimo prima di setup', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'W',
      steps: [
        {
          type: 'if_else',
          branches: [
            { name: 'Si', hasTag: 'x', steps: [{ type: 'sms', body: 'a' }] },
            { name: 'No', notHasTag: 'x', steps: [{ type: 'sms', body: 'b' }] },
          ],
          message_exit: { mode: 'none', reason: 'fixture' },
        },
        { type: 'add_notes', body: 'dopo' },
      ],
    }],
  };
  assert.match(preflightSpec(spec).join('\n'), /if_else\/router non e' l'ultimo/);
});

// Difetto B (revisione avversariale del 23/09/2026): un goto ha `biforca: true` come
// if_else, quindi lo stesso controllo generico lo ferma anche per lui, PRIMA di
// arrivare a compilare — ed e' per questo che controllaWorkflow (compile.mjs) puo'
// restare zitto su questo stesso errore quando lo rivede dentro chain(): l'ha gia'
// detto preflightSpec.
test('preflight ferma un goto non ultimo prima di setup', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'W',
      steps: [
        { type: 'goto', name: 'Salta', to: 'Dopo' },
        { type: 'add_notes', name: 'Dopo', body: 'dopo' },
      ],
    }],
  };
  assert.match(preflightSpec(spec).join('\n'), /goto non e' l'ultimo/);
});

// Difetto A (revisione avversariale del 23/09/2026): una catena fatta solo di
// contenitori (if_else, multi-path) con tutti i rami "steps": [] passa il vecchio
// controllo (la catena principale ha un passo: l'if_else stesso) e scriverebbe un
// router vuoto che non fa mai niente. Il nuovo controllo conta i passi "che fanno
// qualcosa" anche dentro i rami, non la sola lunghezza dell'array di primo livello.
test('preflight ferma un workflow che e\' solo un if_else con entrambi i rami vuoti', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'Non fa niente',
      steps: [{
        type: 'if_else',
        branches: [
          { name: 'Si', hasTag: 'x', steps: [] },
          { name: 'No', notHasTag: 'x', steps: [] },
        ],
      }],
    }],
  };
  assert.match(preflightSpec(spec).join('\n'), /nessun passo che faccia qualcosa/);
});

test('preflight lascia passare un if_else con un ramo vuoto e l\'altro che fa qualcosa', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'Un ramo basta',
      steps: [{
        type: 'if_else',
        branches: [
          { name: 'Si', hasTag: 'x', steps: [{ type: 'add_notes', body: 'nota' }] },
          { name: 'No', notHasTag: 'x', steps: [] },
        ],
      }],
    }],
  };
  assert.deepEqual(preflightSpec(spec), []);
});

// Difetto A, seconda meta': anche dopo dropUnresolved (assign_* verso una persona che
// non e' utente di questa location, regola 7/AGENTS.md) i due rami possono restare
// entrambi vuoti. Il router c'e' ancora (compileStep non lo tocca), quindi
// `steps.length` di primo livello non basta piu': serve contare DENTRO ai rami del
// piano gia' compilato, dopo il drop. Vedi contaPassiReali in compile.mjs.
test('un if_else i cui due rami restano vuoti per dropUnresolved non scrive un router vuoto', () => {
  // dropUnresolved scatta solo in modo degradato (setup.user_map/GHL_USER_ID, regola
  // AGENTS.md del 15/09): serve un destinatario di servizio dichiarato, altrimenti
  // "Fantasma" resta il vecchio blocco duro (service-assignee.test.mjs lo prova gia').
  const SERVICE = 'FkVv6tSVW7JnZZDxUzpH'; // Automation Acme Agency nel fixture
  const tag = inventario.tags[0];
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'Vuoto per drop',
      steps: [{
        type: 'if_else',
        branches: [
          { name: 'Si', hasTag: tag, steps: [{ type: 'assign_opportunity', name: 'Owner Si', user: 'Fantasma Uno' }] },
          { name: 'No', notHasTag: tag, steps: [{ type: 'assign_opportunity', name: 'Owner No', user: 'Fantasma Due' }] },
        ],
      }],
    }],
  };
  const c = compile(spec, inventario, {
    fromName: 'Fixture',
    fromEmail: 'fixture@example.invalid',
    recipientPolicy: { allowUniqueFuzzy: false, serviceAssigneeUserId: SERVICE },
  });
  assert.equal(c.plan.length, 0);
  // Come "resta senza passi" (service-assignee.test.mjs): l'errore vive nel
  // workflowResult, non nel c.errors globale (quello e' per i fail dello spec).
  assert.match(c.workflowResults[0].errors.join('\n'), /non fa niente/);
  assert.match(c.manual.join('\n'), /TOLTO.*Fantasma Uno/);
});

test('lost reason: il compilatore usa solo l id del catalogo', () => {
  const spec = {
    client: 'Fixture', run: 'A', source_doc: 'fixture', generated_by: 'test',
    workflows: [{ name: 'Chiudi', trigger: { kind: 'tag_added', tag: 'lead-nuovo' }, steps: [
      { type: 'update_opportunity', name: 'Perdi', pipeline: 'check-up ai', stage: 'lead', status: 'lost', lostReason: 'No fit' },
    ] }],
  };
  const withReason = { ...inventario, lostReasons: [{ id: 'lost-reason-1', name: 'No fit' }] };
  const ok = compila(spec, withReason);
  assert.equal(ok.errors.length, 0);
  const findStep = ok.plan[0].steps.find((step) => step.type === 'find_opportunity');
  const foundBranch = findStep.percorsi.find((path) => path.nodo?.name === 'Opportunity Found');
  const updateStep = foundBranch.passi.find((step) => step.type === 'internal_update_opportunity');
  const lost = updateStep.attributes.__customInputFields__.find((c) => c.filterField === 'lostReasonId');
  assert.equal(lost.value, 'lost-reason-1');
  const missing = compila(spec, { ...inventario, lostReasons: [] });
  assert.ok(missing.errors.some((e) => /lost reason "No fit"/.test(e)));
});

test('user mancante: nessun fallback a users[0]', () => {
  const spec = {
    client: 'Fixture', run: 'A', source_doc: 'fixture', generated_by: 'test',
    workflows: [{ name: 'Owner', steps: [{ type: 'assign_user', name: 'Assegna', user: 'Persona assente' }] }],
  };
  const c = compila(spec, { ...inventario, users: [inventario.users[0]] });
  assert.ok(c.errors.some((e) => /nessun fallback automatico/.test(e)));
});

test('appointment_status non viene convertito in un trigger diverso', () => {
  const spec = {
    client: 'Fixture',
    run: 'A',
    workflows: [{
      name: 'Appuntamento',
      trigger: { kind: 'appointment_status', note: 'Confirmed' },
      steps: [{ type: 'add_notes', body: 'nota' }],
    }],
  };
  assert.match(compila(spec).errors.join('\n'), /appointment_status.*non e' governato/);
});

test('wait.until resta bloccato finche la forma data non e provata', () => {
  const spec = {
    client: 'X',
    run: 'A',
    workflows: [{
      name: 'Attesa data',
      steps: [{ type: 'wait', value: 7, unit: 'days', until: { field: 'Scadenza', direction: 'before' } }],
    }],
  };
  assert.match(preflightSpec(spec).join('\n'), /attesa.*data.*until.*non ancora governata/);
});

test('source binding strict: hash corretto passa e hash mancante o errato blocca', () => {
  const sourceDoc = 'tests/fixtures/inventory.json';
  const sourceHash = createHash('sha256').update(readFileSync(join(ROOT, sourceDoc))).digest('hex');
  const base = {
    client: 'X',
    run: 'A',
    source_doc: sourceDoc,
    workflows: [{ name: 'W', steps: [{ type: 'add_notes', body: 'nota' }] }],
  };
  assert.deepEqual(preflightSpec({ ...base, source_sha256: sourceHash }, { root: ROOT, requireSourceHash: true }), []);
  assert.match(preflightSpec(base, { root: ROOT, requireSourceHash: true }).join('\n'), /source_sha256/);
  assert.match(preflightSpec({ ...base, source_sha256: '0'.repeat(64) }, { root: ROOT, requireSourceHash: true }).join('\n'), /non combacia/);
  assert.match(preflightSpec({ ...base, source_doc: '../fuori.md', source_sha256: sourceHash }, { root: ROOT, requireSourceHash: true }).join('\n'), /esce dalla radice/);
});

test('controllo positivo: uno spec sano compila senza errori', () => {
  // Senza questo, tutti i test qui sopra passerebbero anche con un compilatore
  // che rifiuta qualunque cosa.
  const c = compila(leggi(join(ROOT, 'tests/fixtures'), 'rirun.spec.json'));
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan.length, 2);
  assert.deepEqual(c.plan[0].steps.map((s) => s.type), ['add_contact_tag', 'wait']);
});

test('riserva Ask AI: pulsante WhatsApp su nodo SMS respinto, WhatsApp come canale della fonte ammesso', () => {
  const spec = leggi(DEGENERI, 'riserva-pulsante-whatsapp.json');
  const errors = preflightSpec(spec);
  const respinte = errors
    .filter((error) => /quick reply WhatsApp su un passo SMS/.test(error))
    .map((error) => Number(error.match(/^askai_reserve\[(\d+)\]/)[1]));
  // Le tre voci vere di oak-street-bakery cadono, le due legittime no: WhatsApp piu' SMS
  // e' la regola 1 applicata bene, pulsante piu' SMS senza WhatsApp e' un pulsante vero.
  assert.deepEqual(respinte, [0, 1, 2]);
  assert.match(errors.join('\n'), /manual_checklist, non una voce di riserva/);
  assert.deepEqual(errors.filter((error) => !/quick reply WhatsApp/.test(error)), []);
});

test('riserva Ask AI: una voce che configura un workflow esistente e\' respinta, una che lo nomina come contesto passa', () => {
  const spec = leggi(DEGENERI, 'riserva-configura-altro-workflow.json');
  const errors = preflightSpec(spec);
  const respinte = errors
    .filter((error) => /configura o modifica un workflow esistente/.test(error))
    .map((error) => Number(error.match(/^askai_reserve\[(\d+)\]/)[1]));
  // Le due voci vere di harbor-bistro (AI1) chiedono di configurare il principale Rogito
  // fissato e i workflow Visita fissata: Ask AI ne ha creato un secondo. Le altre sette
  // creano un workflow nuovo e nominano il principale solo come contesto.
  assert.deepEqual(respinte, [0, 1]);
  assert.match(errors.join('\n'), /manual_checklist/);
  assert.deepEqual(errors.filter((error) => !/configura o modifica un workflow esistente/.test(error)), []);
});

test('riserva Ask AI: il controllo sul workflow esistente legge nome, motivo e prompt, e rispetta la negazione', () => {
  const spec = leggi(DEGENERI, 'riserva-configura-altro-workflow.json');
  const base = spec.askai_reserve[2];
  const voce = (campi) => ({ ...base, ...campi });
  const casi = [
    [voce({ name: 'Modificare il principale Visita fissata' }), true],
    [voce({ reason: 'Serve modificare il workflow Visita fissata per gli ospiti.' }), true],
    [voce({ prompt: 'Modifica un workflow esistente Visita fissata impostando Guests only.' }), true],
    [voce({ prompt: 'Non duplicare, modifica il principale Rogito fissato.' }), true],
    [voce({ prompt: 'Crea un workflow draft sul form Valutazione. Non modificare il workflow principale.' }), false],
    [voce({ prompt: 'Crea un workflow che aggiorna l\'email principale del contatto.' }), false],
    [voce({ prompt: 'Configura un workflow draft sul form Valutazione che iscrive il contatto al workflow Benvenuto.' }), false],
  ];
  for (const [item, respinta] of casi) {
    const errors = preflightSpec({ ...spec, askai_reserve: [item] });
    assert.equal(errors.some((error) => /configura o modifica un workflow esistente/.test(error)), respinta, JSON.stringify(item));
  }
});

test('opportunity_owner con maiuscole o spazi: lo stesso errore, non un ripiego sull utente di servizio', () => {
  for (const scritto of ['Opportunity Owner', 'opportunity-owner', ' OPPORTUNITY_OWNER ']) {
    const spec = leggi(DEGENERI, 'destinatario-opportunity-owner.json');
    spec.workflows[0].steps[0].assignTo = scritto;
    const c = compila(spec);
    assert.ok(c.errors.some((e) => /ricetta-referente-per-reparto/.test(e)), `${scritto}: ${JSON.stringify(c.errors)}`);
    assert.deepEqual(c.warnings, [], scritto);
  }
});
