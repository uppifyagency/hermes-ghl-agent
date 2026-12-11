import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  workflowDaStream, chiaveAzione, raccogliOsservati, costruisciTabella, sintesi,
} from '../scripts/parita-askai.mjs';

const evento = (inner) => `data: ${JSON.stringify({ type: 'data-workflow-event', data: JSON.stringify(inner) })}\n\n`;
const stream = (workflow) => [
  'data: {"type":"data-trace-init","data":"{}"}\n\n',
  evento({ type: 'workflow:thinking', payload: { stage: 'parsing' } }),
  'data: non json\n',
  evento({ type: 'workflow:complete', payload: { result: { workflow } } }),
].join('');

test('parita: lo stream da solo il workflow di workflow:complete', () => {
  const wf = { actions: [{ type: 'sms' }], triggers: [{ type: 'appointment' }] };
  assert.deepEqual(workflowDaStream(stream(wf)), [wf]);
  assert.deepEqual(workflowDaStream('data: {"type":"data-trace-init"}\n'), []);
});

test('parita: wait e notifica interna hanno una riga per variante', () => {
  assert.equal(chiaveAzione({ type: 'wait', attributes: { type: 'appointment' } }), 'wait:appointment');
  assert.equal(chiaveAzione({ type: 'wait', attributes: {} }), 'wait:time');
  assert.equal(chiaveAzione({ type: 'internal_notification', attributes: { type: 'notification' } }), 'internal_notification:notification');
  assert.equal(chiaveAzione({ type: 'find_opportunity' }), 'find_opportunity');
});

test('parita: riletto solo se il readback della stessa cartella porta il tipo', () => {
  const root = mkdtempSync(join(tmpdir(), 'parita-'));
  try {
    const a = join(root, 'a', 'p1');
    const b = join(root, 'b', 'p1');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const wf = {
      actions: [{ type: 'find_opportunity' }, { type: 'event_start_date' }],
      triggers: [{ type: 'appointment', conditions: [] }],
    };
    writeFileSync(join(a, 'generation.sse.txt'), stream(wf));
    writeFileSync(join(a, 'readback.json'), JSON.stringify({
      stepTypes: ['find_opportunity'],
      triggers: [{ type: 'appointment', conditions: [{ field: 'calendar.id' }] }],
    }));
    writeFileSync(join(a, 'traffico.json'), JSON.stringify([
      { f: 'res', u: 'https://x/workflow/l/id/validate-workflow', s: 200, b: '{"valid":true}' },
      { f: 'res', u: 'https://x/workflow/l/id/validate-workflow', s: 400, b: '{"valid":false,"errorMessage":"Referenced asset(s) missing: Calendar \'C\'"}' },
    ]));
    writeFileSync(join(b, 'generation.sse.txt'), stream(wf));
    writeFileSync(join(b, 'readback.json'), JSON.stringify({ stepTypes: ['find_opportunity', 'event_start_date'] }));
    const oss = raccogliOsservati(root, [
      { fonte: 'A', dir: 'a', riletto: true },
      { fonte: 'B', dir: 'b', riletto: false },
    ]);
    const fo = oss.action.get('find_opportunity');
    assert.equal(fo.workflow, 2);
    assert.deepEqual(fo.esempi.map((e) => [e.fonte, e.riletto]), [['A', true], ['B', false]]);
    assert.deepEqual(fo.esempi[0].validate, { status: 400, errore: "Referenced asset(s) missing: Calendar 'C'" }, 'vale l\'ultimo validate');
    assert.equal(fo.esempi[1].validate, null);
    assert.equal(oss.action.get('event_start_date').esempi.every((e) => !e.riletto), true, 'B non prova: il readback era del compilatore');
    const app = oss.trigger.get('appointment').esempi[0];
    assert.equal(app.riletto, true);
    assert.deepEqual(app.forma.conditions, [{ field: 'calendar.id' }], 'la forma del trigger e\' quella riletta');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parita: la tabella preferisce il riletto alla campagna e pretende un costo per ogni mancante', () => {
  const osservati = {
    action: new Map([
      ['find_opportunity', { workflow: 3, esempi: [{ fonte: 'ERA', percorso: 'x/sse', riletto: true, readback: 'x/rb' }] }],
      ['wait:appointment', { workflow: 1, esempi: [{ fonte: 'T', percorso: 'y/sse', riletto: false }] }],
    ]),
    trigger: new Map([['contact_created', { workflow: 1, esempi: [{ fonte: 'T', percorso: 'z', riletto: false }] }]]),
  };
  const catalogo = { voci: { sms: { nomeUI: 'Send SMS', categoria: 'communication' }, wait: { nomeUI: 'Wait', categoria: 'internal' }, drip: { nomeUI: 'Drip' } } };
  const campagna = { find_opportunity: { verdetto: 'piena', percorso: 'c/fo' }, drip: { verdetto: 'rifiutata', causa: 'campo', percorso: 'c/d' } };
  const compilatore = { action: { sms: { spec: 'sms' } }, trigger: { contact_created: { spec: 'contact_created' } } };
  const costi = { find_opportunity: ['medio', 'rami'], 'wait:appointment': ['medio', 'x'], drip: ['medio', 'y'] };
  const righe = costruisciTabella({ catalogo, osservati, campagna, compilatore, costi });
  const per = Object.fromEntries(righe.map((r) => [r.type, r]));
  assert.equal(per.wait, undefined, 'la variante osservata sostituisce la riga base');
  assert.deepEqual(per.find_opportunity.formaVera, { fonte: 'ERA', percorso: 'x/sse', readback: 'x/rb' });
  assert.equal(per.find_opportunity.inAskAi.catalogo, false);
  assert.equal(per['wait:appointment'].formaVera, null);
  assert.deepEqual(per['wait:appointment'].esempioAskAi, { fonte: 'T', percorso: 'y/sse' });
  assert.equal(per.drip.formaVera, null, 'una campagna rifiutata non e\' forma vera');
  assert.equal(per.sms.inCompilatore, true);
  assert.equal(per.sms.costo, null);
  assert.deepEqual(sintesi(righe).azioni, {
    perimetro: 4, coperte: 1, parziali: 0, mancantiConForma: 1, diCuiSoloTipo: 0, mancantiSenzaForma: 2,
    stati: { 'provata-dal-vivo': 0, 'valida-solo-con-integrazione': 0, 'collegata-non-provata': 1, 'non-ricostruibile': 3 },
  });
  assert.throws(() => costruisciTabella({ catalogo, osservati, campagna, compilatore, costi: {} }), /senza costo/);
});

test('parita: un trigger riletto senza condizioni ne\' pianificazione prova solo il tipo', () => {
  const vuoto = { fonte: 'ERA', percorso: 's', riletto: true, readback: 'r', forma: { type: 'scheduler_trigger', conditions: [] } };
  const pieno = { fonte: 'ERA', percorso: 's', riletto: true, readback: 'r', forma: { type: 'mailgun_email_event', conditions: [{ field: 'mailgun.event' }] } };
  const righe = costruisciTabella({
    catalogo: { voci: {} },
    osservati: { action: new Map(), trigger: new Map([
      ['scheduler_trigger', { workflow: 1, esempi: [vuoto] }],
      ['mailgun_email_event', { workflow: 1, esempi: [pieno] }],
    ]) },
    campagna: {},
    compilatore: { action: {}, trigger: {} },
    costi: { scheduler_trigger: ['medio', 'x'], mailgun_email_event: ['basso', 'y'] },
  });
  const per = Object.fromEntries(righe.map((r) => [r.type, r]));
  assert.equal(per.scheduler_trigger.formaVera.soloTipo, true);
  assert.equal(per.mailgun_email_event.formaVera.soloTipo, undefined);
  assert.equal(sintesi(righe).trigger.diCuiSoloTipo, 1);
});

test('parita: il golden riletto in git vince su ogni fonte, il rifiutato non e\' forma vera', () => {
  const golden = new Map([
    ['action:drip', { percorso: 'tests/fixtures/golden-askai/par-drip.json', esito: 'riletta', validate: { esito: 'valida' }, soloTipo: false }],
    ['action:voicemail', { percorso: 'tests/fixtures/golden-askai/par-voicemail.json', esito: 'rifiutata', validate: { esito: 'respinta', errore: 'Attachment is required.' }, soloTipo: false }],
    ['trigger:invoice', { percorso: 'tests/fixtures/golden-askai/par-trigger.invoice.json', esito: 'riletta', validate: { esito: 'valida' }, soloTipo: false }],
    ['trigger:scheduler_trigger', { percorso: 'g/s', esito: 'riletta', validate: { esito: 'valida' }, soloTipo: true }],
  ]);
  const righe = costruisciTabella({
    catalogo: { voci: { drip: { nomeUI: 'Drip' }, voicemail: { nomeUI: 'Voicemail' } } },
    osservati: { action: new Map([['drip', { workflow: 1, esempi: [{ fonte: 'ERA', percorso: 'x', riletto: true, readback: 'r' }] }]]), trigger: new Map() },
    campagna: {},
    compilatore: { action: {}, trigger: {} },
    costi: { drip: ['basso', 'x'], voicemail: ['alto', 'y'], invoice: ['basso', 'z'], scheduler_trigger: ['medio', 'w'] },
    golden,
  });
  const per = Object.fromEntries(righe.map((r) => [r.type, r]));
  assert.deepEqual(per.drip.formaVera, { fonte: 'golden-askai', percorso: 'tests/fixtures/golden-askai/par-drip.json', validate: { esito: 'valida' } });
  assert.equal(per.voicemail.formaVera, null);
  assert.equal(per.voicemail.golden.esito, 'rifiutata');
  assert.equal(per.invoice.kind, 'trigger', 'un tipo che esiste solo nel golden entra nel perimetro');
  assert.equal(per.scheduler_trigger.formaVera.soloTipo, true);
});

test('parita: COMPILATORE viene dal registro, e lo stato di ogni voce dai referti di prova-voce', async () => {
  const { COMPILATORE, leggiProve, soloCompilatore, markdownStato, sostituisciBlocco, STATI } = await import('../scripts/parita-askai.mjs');
  const { copertura } = await import('../src/compile/registro.mjs');
  const c = copertura();
  for (const k of Object.keys(c.action)) assert.ok(COMPILATORE.action[k], `azione ${k} del registro assente da COMPILATORE`);
  for (const k of Object.keys(c.trigger)) assert.ok(COMPILATORE.trigger[k], `trigger ${k} del registro assente da COMPILATORE`);
  assert.equal(COMPILATORE.action.if_else.provatoCome, 'router');

  const root = mkdtempSync(join(tmpdir(), 'parita-prove-'));
  try {
    const dir = join(root, 'pv');
    mkdirSync(dir, { recursive: true });
    const referto = (voce, esito, steps, validate = { ok: true }) => ({ voce, tipo: 'azione', esito, provatoIl: '2026-09-23T10:00', mandati: { steps, triggers: [{ type: 'contact_created' }] }, validate, problemi: [] });
    writeFileSync(join(dir, 'array_functions.json'), JSON.stringify(referto('array_functions', 'passata', [{ type: 'custom_code' }, { type: 'array_functions' }])));
    writeFileSync(join(dir, 'messenger.json'), JSON.stringify(referto('messenger', 'bocciata', [{ type: 'messenger' }, { type: 'sms' }],
      { ok: false, status: 400, message: "Referenced asset(s) missing from this location: Integration 'facebook'." })));
    writeFileSync(join(dir, 'wait-appointment.json'), JSON.stringify(referto('wait', 'passata', [{ type: 'wait', attributes: { type: 'appointment' } }])));
    const prove = leggiProve(root, 'pv');
    assert.deepEqual(prove.get('action:custom_code').passate.map((x) => x.caso), ['array_functions'], 'un passo di contorno passato conta');
    assert.equal(prove.get('action:messenger').bocciate[0].errore, "validate 400: Referenced asset(s) missing from this location: Integration 'facebook'.");
    assert.equal(prove.get('action:sms'), undefined, 'la bocciatura non ricade sull\'sms di contorno');
    assert.ok(prove.get('action:wait:appointment').passate.length);
    assert.ok(prove.get('trigger:contact_created').passate.length);

    const righe = costruisciTabella({
      catalogo: { voci: { messenger: {}, array_functions: {}, google_sheets: {}, custom_code: {} } },
      osservati: { action: new Map(), trigger: new Map() },
      campagna: {},
      compilatore: { action: { messenger: { spec: 'messenger' }, array_functions: { spec: 'array_functions' }, custom_code: { spec: 'custom_code' }, router: { spec: 'if_else' } }, trigger: {} },
      costi: { google_sheets: ['alto', 'foglio collegato'] },
      prove,
    });
    const per = Object.fromEntries(righe.map((r) => [r.type, r]));
    assert.equal(per.array_functions.stato, 'provata-dal-vivo');
    assert.equal(per.messenger.stato, 'valida-solo-con-integrazione');
    assert.match(per.messenger.prova.erroreServer, /Integration 'facebook'/);
    assert.equal(per.google_sheets.stato, 'non-ricostruibile');
    assert.equal(per.google_sheets.motivo, 'foglio collegato');
    const fuori = soloCompilatore(righe, { action: { router: { spec: 'if_else' } }, trigger: {} }, prove);
    assert.deepEqual(fuori.map((v) => [v.type, v.stato]), [['router', 'collegata-non-provata']]);

    const out = { generatoIl: '2026-09-23', sintesi: sintesi(righe), voci: righe, vociSoloCompilatore: fuori };
    const blocco = markdownStato(out);
    assert.ok(blocco.includes(`| \`messenger\` | azione | \`messenger\` | ${STATI['valida-solo-con-integrazione']} |`));
    const md = `# titolo\n\n<!-- generato da scripts/parita-askai.mjs -->\nvecchio\n<!-- fine del blocco generato -->\n\n## dopo\n`;
    const nuovo = sostituisciBlocco(md, blocco);
    assert.ok(nuovo.startsWith('# titolo') && nuovo.endsWith('## dopo\n') && !nuovo.includes('vecchio'));
    assert.throws(() => sostituisciBlocco('# senza segni', blocco), /senza il blocco generato/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
