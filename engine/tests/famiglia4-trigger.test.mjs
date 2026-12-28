// Famiglia 4, trigger nuovi (src/compile/trigger/eventi.mjs): cio' che il banco golden
// non vede. Il banco (tests/banco-voci.test.mjs) confronta la forma col golden e toglie
// i campi obbligatori; qui si prova che un filtro chiesto dallo spec e senza forma
// catturata ferma la compilazione invece di sparire, che un valore fuori dall'insieme
// provato e' un errore, e che gli asset vanno per id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { controllaRiletturaTrigger, voceTrigger } = await import(join(ROOT, 'src/compile/registro.mjs'));

const compila = (trigger, steps = [{ type: 'sms', body: 'x' }]) => compile({
  client: 'fixture',
  run: 'R',
  workflows: [{ name: 'w', trigger, steps }],
}, inventario, { fromName: 'F', fromEmail: 'f@example.invalid' });

const unTrigger = (trigger, steps) => {
  const c = compila(trigger, steps);
  assert.deepEqual(c.errors, [], JSON.stringify(trigger));
  return c.plan[0].triggers[0];
};
const errore = (trigger, testo) => {
  const c = compila(trigger);
  assert.ok(c.errors.some((e) => e.includes(testo)), `${JSON.stringify(trigger)}: nessun errore con "${testo}"\n${JSON.stringify(c.errors, null, 1)}`);
  assert.equal(c.plan[0]?.triggers?.length ?? 0, 0, 'un trigger in errore non deve finire nel piano');
};
const perCampo = (t) => Object.fromEntries(t.conditions.map((c) => [c.field, c]));

const pipeline = inventario.pipelines.find((p) => p.stages.length >= 2);
const utente = inventario.users[0].name;
const notificaAlTeam = { type: 'internal_notification', name: 'Avviso', channel: 'email', subject: 's', body: 'b', assignTo: [utente] };
const cal = inventario.calendars[0];

test('famiglia 4: gli asset nelle condizioni sono id, non nomi', () => {
  assert.equal(perCampo(unTrigger({ kind: 'appointment', calendar: cal.name, status: 'confirmed' }))['calendar.id'].value, cal.id);
  assert.equal(perCampo(unTrigger({ kind: 'customer_appointment', calendar: cal.name }))['calendar.id'].value, cal.id);
  for (const t of [
    { kind: 'opportunity_created', pipeline: pipeline.name },
    { kind: 'opportunity_decay', pipeline: pipeline.name, days: 7 },
    { kind: 'opportunity_status_changed', pipeline: pipeline.name, status: 'won' },
  ]) assert.equal(perCampo(unTrigger(t))['opportunity.pipelineId'].value, pipeline.id, t.kind);
});

test('famiglia 4: un calendario o una pipeline che non esistono sono un errore', () => {
  errore({ kind: 'appointment', calendar: 'Inesistente', status: 'confirmed' }, 'calendario "Inesistente" non esiste');
  errore({ kind: 'opportunity_created', pipeline: 'Inesistente' }, 'pipeline "Inesistente" non esiste');
});

test('famiglia 4: "tutti i calendari" va dichiarato, e usa la forma catturata dalla UI', () => {
  const booked = unTrigger({ kind: 'customer_appointment', anyCalendar: true });
  assert.deepEqual(booked.conditions.map((c) => c.field), ['contactMode']);
  const stato = unTrigger({ kind: 'appointment', anyCalendar: true, status: 'showed' });
  assert.deepEqual(stato.conditions.map((c) => [c.field, c.value]), [['appointment.status', 'showed']]);
});

test('famiglia 4: un valore fuori dall\'insieme provato e\' un errore', () => {
  errore({ kind: 'appointment', calendar: cal.name, status: 'rescheduled' }, 'status "rescheduled" non ammesso');
  errore({ kind: 'invoice', status: 'sent' }, 'status "sent" non ammesso');
  errore({ kind: 'mailgun_email_event', event: 'bounced', any: true }, 'event "bounced" non ammesso');
  errore({ kind: 'opportunity_status_changed', pipeline: pipeline.name, status: 'abandoned' }, 'status "abandoned" non ammesso');
  errore({ kind: 'contact_changed', field: 'email' }, 'contact_changed sul campo "email"');
  errore({ kind: 'opportunity_decay', pipeline: pipeline.name, days: 0 }, 'senza "days"');
});

test('famiglia 4: "clicked" non e\' mai stato catturato, quindi e\' un errore bloccante', () => {
  errore({ kind: 'mailgun_email_event', event: 'clicked', any: true }, 'event "clicked" non ammesso');
});

test('famiglia 4: un trigger che scatta su tutto vuole "any": true esplicito', () => {
  errore({ kind: 'customer_reply' }, 'senza "any": true scatterebbe su ogni risposta');
  errore({ kind: 'task_added' }, 'senza "any": true scatterebbe su ogni task creato');
  errore({ kind: 'mailgun_email_event', event: 'opened' }, 'senza "any": true scatterebbe su ogni email');
  for (const kind of ['customer_reply', 'task_added']) assert.equal(unTrigger({ kind, any: true }).type, kind);
  assert.equal(unTrigger({ kind: 'mailgun_email_event', event: 'opened', any: true }).type, 'mailgun_email_event');
});

test('famiglia 4: un filtro senza forma catturata ferma la compilazione, non sparisce', () => {
  errore({ kind: 'birthday_reminder', time: '09:00' }, 'birthday_reminder con "time"');
  errore({ kind: 'task_due_date_reminder', hours: 1 }, 'task_due_date_reminder con "hours"');
  errore({ kind: 'scheduler_trigger', cron: '0 9 * * 1', interval: 'weekly' }, 'scheduler_trigger con "interval"');
  errore({ kind: 'task_added', any: true, user: 'Mario' }, 'task_added con "user"');
  errore({ kind: 'customer_reply', any: true, channel: 'sms' }, 'customer_reply con "channel"');
  errore({ kind: 'opportunity_created', pipeline: pipeline.name, stage: pipeline.stages[1].name }, 'opportunity_created con "stage"');
  errore({ kind: 'customer_appointment', calendar: cal.name, status: 'confirmed' }, 'per lo stato usa il trigger "appointment"');
});

test('famiglia 4: anticipo in giorni, cron e campo data nella forma catturata dall\'editor', () => {
  const compleanno = unTrigger({ kind: 'birthday_reminder', daysBefore: 3 });
  assert.deepEqual(compleanno.conditions, [{ operator: 'time-diff-now-lte', field: 'contact.dateOfBirth', value: 3, title: 'Before no. of days', type: 'number', id: 'before-days-in-number' }]);
  assert.equal(perCampo(unTrigger({ kind: 'task_due_date_reminder', daysBefore: 1 }))['task.dueDate'].value, 1);
  const data = unTrigger({ kind: 'custom_date_reminder', field: 'Data Evento', daysBefore: 1 });
  const campo = inventario.customFields.find((f) => f.name === 'Data Evento');
  assert.equal(perCampo(data)['contact.customFields'].value, campo.id);
  assert.equal(perCampo(data)['customDateField.dateValue'].value, 1);
  assert.equal(data.match_year, false);
  const sched = unTrigger({ kind: 'scheduler_trigger', cron: '0  9 25 12 *' }, [notificaAlTeam]);
  assert.deepEqual(sched.conditions.map((c) => [c.field, c.value]), [['scheduler.interval', 'cron'], ['scheduler.cron.expression', '0 9 25 12 *']]);
});

/*
 * Lo Scheduler non iscrive contatti: "It does not enroll contacts. Steps that require a
 * contact are skipped" (help.gohighlevel.com, articolo 155000006653, letto il 09/12/2026).
 * Gli auguri di Harbor Bistro (run AI1) erano scheduler + sms + email: compilati senza
 * errori, non arrivavano a nessuno.
 */
test('famiglia 4: scheduler_trigger con un passo verso il contatto e\' un errore, anche in un ramo', () => {
  const auguri = compila({ kind: 'scheduler_trigger', cron: '0 9 25 12 *' }, [
    { type: 'sms', name: 'Natale WhatsApp', body: 'Buon Natale {{contact.first_name}}!' },
    { type: 'email', name: 'Natale email', subject: 'Buon Natale', body: 'Buon Natale {{contact.first_name}}!' },
  ]);
  for (const passo of ['Natale WhatsApp', 'Natale email']) {
    assert.ok(auguri.errors.some((e) => e.includes(`passo "${passo}"`) && e.includes('scheduler_trigger') && e.includes('manual')),
      `${passo}: ${JSON.stringify(auguri.errors, null, 1)}`);
  }
  const ramo = compila({ kind: 'scheduler_trigger', cron: '0 9 1 * *' }, [notificaAlTeam, {
    type: 'if_else',
    name: 'Weekend?',
    branches: [
      { name: 'Si', conditions: [{ dateTime: 'day_week', operator: '==', value: 'weekend' }], steps: [{ type: 'sms', name: 'Nel ramo', body: 'x' }] },
      { name: 'No', conditions: [{ dateTime: 'day_week', operator: '==', value: 'weekday' }], steps: [] },
    ],
  }]);
  assert.ok(ramo.errors.some((e) => e.includes('passo "Nel ramo"')), JSON.stringify(ramo.errors, null, 1));
});

test('famiglia 4: scheduler_trigger accetta i passi che non servono un contatto', () => {
  const c = compila({ kind: 'scheduler_trigger', cron: '0 9 1 * *' }, [
    notificaAlTeam,
    { type: 'internal_notification', name: 'In app', channel: 'app', title: 't', body: 'b', assignTo: [utente] },
    { type: 'task', name: 'Compito', title: 't', body: 'b', assignTo: [utente] },
    { type: 'webhook', name: 'Hook', url: 'https://example.invalid' },
    { type: 'custom_webhook', name: 'Hook custom', url: 'https://example.invalid', method: 'POST', body: '{}' },
  ]);
  assert.deepEqual(c.errors, []);
});

test('famiglia 4: campo non data, cron troppo fitto e anticipo non intero sono errori', () => {
  errore({ kind: 'custom_date_reminder', field: inventario.customFields.find((f) => f.model === 'contact' && f.dataType === 'TEXT').name }, 'non una data');
  errore({ kind: 'custom_date_reminder', field: 'Inesistente' }, 'non esiste sulla location');
  errore({ kind: 'scheduler_trigger', cron: '*/5 * * * *' }, 'cron "*/5 * * * *" non valido');
  errore({ kind: 'scheduler_trigger', cron: '0 9 25 12' }, 'non valido');
  errore({ kind: 'birthday_reminder', daysBefore: 0 }, '"daysBefore" 0 non valido');
  errore({ kind: 'task_due_date_reminder', daysBefore: 1.5 }, 'non valido');
});

test('famiglia 4: inbound_webhook si scrive, e URL e mappatura finiscono nella checklist manuale', () => {
  const c = compila({ kind: 'inbound_webhook' });
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan[0].triggers[0].type, 'inbound_webhook');
  assert.ok(c.manual.some((m) => m.includes('copiare l\'URL del webhook')));
});

test('famiglia 4: pipeline_stage_entered senza "status" filtra su open, come prima del 23/09', () => {
  const t = unTrigger({ kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: pipeline.stages[1].name });
  assert.deepEqual(perCampo(t)['opportunity.status'], { operator: '==', field: 'opportunity.status', value: 'open', title: 'Status', type: 'select', id: perCampo(t)['opportunity.status'].id });
  assert.equal(t.conditions.length, 3);
});

test('famiglia 4: pipeline_stage_entered con "status" esplicito scrive quel valore', () => {
  for (const status of ['open', 'won', 'lost', 'abandoned']) {
    const t = unTrigger({ kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: pipeline.stages[1].name, status });
    assert.equal(perCampo(t)['opportunity.status'].value, status, status);
    assert.equal(t.conditions.length, 3, status);
  }
});

test('famiglia 4: pipeline_stage_entered con status "any" non filtra sullo status', () => {
  const t = unTrigger({ kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: pipeline.stages[1].name, status: 'any' });
  assert.equal(t.conditions.length, 2);
  assert.equal(perCampo(t)['opportunity.status'], undefined);
});

test('famiglia 4: pipeline_stage_entered con status non confermato e\' un errore', () => {
  errore({ kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: pipeline.stages[1].name, status: 'rescheduled' }, '"status" non confermato');
});

test('famiglia 4: la rilettura vede una condizione comparsa dal nulla', () => {
  const mandato = unTrigger({ kind: 'invoice', status: 'paid' });
  assert.deepEqual(controllaRiletturaTrigger(mandato, structuredClone(mandato)), []);
  const riletto = structuredClone(mandato);
  riletto.conditions.push({ field: 'x', operator: '==', value: 'y' });
  assert.ok(controllaRiletturaTrigger(mandato, riletto).some((p) => p.includes('1 condizioni mandate, 2 rilette')));
});

test('famiglia 4: ogni voce collegata dichiara il tipo GHL che produce', () => {
  for (const kind of ['appointment', 'customer_appointment', 'mailgun_email_event', 'contact_changed', 'invoice',
    'opportunity_created', 'opportunity_decay', 'opportunity_status_changed', 'birthday_reminder',
    'task_due_date_reminder', 'task_added', 'customer_reply', 'inbound_webhook', 'custom_date_reminder', 'scheduler_trigger']) {
    assert.deepEqual(voceTrigger(kind)?.ghl, [kind], kind);
  }
});

// Chi entra nel workflow su un appuntamento (Harbor Bistro, 09/12/2026): "solo ospiti" e
// "contatto e ospiti" finivano nella riserva Ask AI, che creava un secondo principale. La
// forma di contactMode e' quella che Ask AI ha scritto e il server ha riletto su AT
// (tests/fixtures/askai-v3/antica-done-senza-finish-350.json).
test('famiglia 4: appointment con enroll scrive contactMode nella forma riletta su AT', () => {
  const ospiti = perCampo(unTrigger({ kind: 'appointment', calendar: cal.name, status: 'confirmed', enroll: 'guests' })).contactMode;
  assert.deepEqual({ ...ospiti, id: undefined }, {
    operator: 'is-any-of', field: 'contactMode', value: ['guest'], title: 'Who should be enrolled into the workflow?', type: 'input', id: undefined,
  });
  const entrambi = perCampo(unTrigger({ kind: 'appointment', calendar: cal.name, status: 'confirmed', enroll: 'contact_and_guests' })).contactMode;
  assert.deepEqual(entrambi.value, ['contact', 'guest']);
});

test('famiglia 4: appointment senza enroll, o con enroll "contact", resta com\'era: nessun contactMode', () => {
  for (const extra of [{}, { enroll: 'contact' }]) {
    const t = unTrigger({ kind: 'appointment', calendar: cal.name, status: 'confirmed', ...extra });
    assert.deepEqual(t.conditions.map((c) => c.field), ['calendar.id', 'appointment.status'], JSON.stringify(extra));
  }
});

test('famiglia 4: enroll fuori dall\'insieme, o su customer_appointment, e\' un errore', () => {
  errore({ kind: 'appointment', calendar: cal.name, status: 'confirmed', enroll: 'ospiti' }, 'enroll "ospiti" non ammesso');
  errore({ kind: 'customer_appointment', calendar: cal.name, enroll: 'guests' }, 'usa il trigger "appointment"');
});

// Harbor Bistro (09/12/2026): sei trigger appointment aspettavano "new" su calendari che il
// setup crea a conferma automatica. Una prenotazione dal widget su un calendario cosi' nasce
// "confirmed" (probe-calendario --prenotazione, test-location, 09/12/2026): il trigger non
// scattava mai, e nessuno lo diceva.
const { previewSetupInventory } = await import(join(ROOT, 'src/run/setup-preview.mjs'));
const compilaCon = (inv, trigger, setup) => compile({
  client: 'fixture', run: 'R', ...(setup ? { setup } : {}),
  workflows: [{ name: 'Visita fissata', trigger, steps: [{ type: 'sms', body: 'x' }] }],
}, inv, { fromName: 'F', fromEmail: 'f@example.invalid' });

test('famiglia 4: status "new" su un calendario a conferma automatica e\' un errore con le due uscite', () => {
  const setup = { calendars: [{ name: 'Visita immobile' }] };
  const { inventory } = previewSetupInventory({ setup }, inventario);
  const c = compilaCon(inventory, { kind: 'appointment', calendar: 'Visita immobile', status: 'new' }, setup);
  assert.ok(c.errors.some((e) => e.includes('status "new"') && e.includes('"status": "confirmed"') && e.includes('"auto_confirm": false')), JSON.stringify(c.errors));
  assert.equal(c.plan[0]?.triggers?.length ?? 0, 0);

  const live = structuredClone(inventario);
  live.calendars[0].autoConfirm = true;
  const l = compilaCon(live, { kind: 'appointment', calendar: cal.name, status: 'new' });
  assert.ok(l.errors.some((e) => e.includes('status "new"') && e.includes('esiste gia\'')), JSON.stringify(l.errors));
});

test('famiglia 4: status "new" passa con auto_confirm false, autoConfirm false o ignoto; "confirmed" passa sempre', () => {
  const setup = { calendars: [{ name: 'Visita immobile', auto_confirm: false }] };
  const { inventory } = previewSetupInventory({ setup }, inventario);
  assert.deepEqual(compilaCon(inventory, { kind: 'appointment', calendar: 'Visita immobile', status: 'new' }, setup).errors, []);
  const acceso = previewSetupInventory({ setup: { calendars: [{ name: 'Visita immobile' }] } }, inventario).inventory;
  assert.deepEqual(compilaCon(acceso, { kind: 'appointment', calendar: 'Visita immobile', status: 'confirmed' }).errors, []);
  // Calendario in setup.calendars che esiste gia': il setup lo riusa, e vince autoConfirm letto.
  const riusato = structuredClone(inventario);
  riusato.calendars[0].autoConfirm = false;
  const setupRiusato = { calendars: [{ name: cal.name }] };
  const invRiusato = previewSetupInventory({ setup: setupRiusato }, riusato).inventory;
  assert.deepEqual(compilaCon(invRiusato, { kind: 'appointment', calendar: cal.name, status: 'new' }, setupRiusato).errors, [], 'calendario riusato');
  for (const autoConfirm of [false, null, undefined]) {
    const live = structuredClone(inventario);
    live.calendars[0].autoConfirm = autoConfirm;
    assert.deepEqual(compilaCon(live, { kind: 'appointment', calendar: cal.name, status: 'new' }).errors, [], String(autoConfirm));
  }
});

// Una casella del contatto spuntata o tolta: la forma che Ask AI ha scritto e il server ha riletto
// (28/12/2026, tre trigger su due workflow). Id e nomi qui sono del banco.
const conCaselle = { ...inventario, customFields: [...inventario.customFields,
  { id: 'CasellaFixture00001', name: 'Vuole il promemoria', dataType: 'CHECKBOX', model: 'contact', options: ['Acceso'] },
  { id: 'SceltaFixture000001', name: 'Taglia', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['Uno', 'Due'] },
  { id: 'CasellaFixture00002', name: 'Saldo', dataType: 'CHECKBOX', model: 'opportunity', options: ['Acceso'] }] };
const casella = { kind: 'contact_changed', field: 'Vuole il promemoria', option: 'Acceso', event: 'selected' };

test('famiglia 4: contact_changed su una casella del contatto, spuntata o tolta', () => {
  const condizioni = (t, inv = conCaselle, setup) => {
    const c = compilaCon(inv, t, setup);
    assert.deepEqual(c.errors, []);
    return c.plan[0].triggers[0].conditions;
  };
  const attesa = (operator) => [{ operator, field: 'contact.CasellaFixture00001', value: ['Acceso'], title: 'Vuole il promemoria', type: 'multiselect', id: 'CasellaFixture00001' }];
  assert.deepEqual(condizioni(casella), attesa('add-index-of-true'));
  assert.deepEqual(condizioni({ ...casella, event: 'deselected' }), attesa('remove-index-of-true'));
  assert.deepEqual(condizioni({ kind: 'contact_changed', field: 'assignedTo' }).map((c) => [c.field, c.operator]), [['contact.assignedTo', 'has-changed']]);
});

test('famiglia 4: la casella che il setup crea nella stessa run si usa gia\' in dry-run', () => {
  const setup = { custom_fields: [{ name: 'Da sentire', dataType: 'CHECKBOX', model: 'contact', options: ['Acceso'] }] };
  const { inventory } = previewSetupInventory({ setup }, inventario);
  assert.deepEqual(compilaCon(inventory, { ...casella, field: 'Da sentire' }, setup).errors, []);
});

test('famiglia 4: contact_changed su una casella vuole opzione ed evento, e solo un campo CHECKBOX del contatto', () => {
  const sbagliato = (t, atteso) => {
    const { errors } = compilaCon(conCaselle, t);
    assert.ok(errors.some((e) => e.includes(atteso)), `${atteso} non in ${JSON.stringify(errors)}`);
  };
  sbagliato({ ...casella, option: undefined }, 'senza "option"');
  sbagliato({ ...casella, event: undefined }, 'senza "event"');
  sbagliato({ ...casella, event: 'changed' }, 'event "changed" non ammesso');
  sbagliato({ ...casella, option: 'Spento' }, 'non e\' fra le opzioni');
  sbagliato({ ...casella, field: 'Inesistente' }, 'non esiste sulla location');
  sbagliato({ ...casella, field: 'Taglia', option: 'Uno' }, 'solo per i campi CHECKBOX');
  sbagliato({ ...casella, field: 'Saldo' }, 'contact "Saldo"');
  sbagliato({ kind: 'contact_changed', field: 'assignedTo', option: 'x', event: 'selected' }, 'con "option", "event"');
});
