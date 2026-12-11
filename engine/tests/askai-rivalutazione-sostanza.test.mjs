import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureRivalutazione } from './helpers/askai-rivalutazione-fixture.mjs';
import { osserva, esitoDialogo, letturaDa, passiVistiDa, ripresaVoce, rivalutaDialogo, avanza, apriDialogo, limitiDialogo } from '../src/askai/dialogo.mjs';
import { VERSIONE_CONFRONTO } from '../src/askai/sostanza.mjs';
import { destinatariAmmessiDaVoce } from '../src/askai/destinatari.mjs';
import { trafficFromExchanges } from '../src/askai/traffic.mjs';
import { streamDalTraffico } from '../src/run/askai-esito.mjs';
import { rivalutaVoce } from '../src/run/askai-rilettura.mjs';
import { verificaAskaiCorrente } from '../src/run/askai-current.mjs';

const leggi = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const richiesta = f => ({ ...f.destinatari, passiVisti: passiVistiDa(f.journal, streamDalTraffico(f.traffic), f.readback.id) });

test('U4 bakery 06: il giornale chiuso col confronto vecchio si rivaluta e conserva le pendenze', async t => {
  const f = fixtureRivalutazione(t, 'bakery-06');
  assert.equal(f.row.dialogo.stato, 'chiusa-con-pendenze');
  assert.equal(f.row.ok, true);
  assert.equal(esitoDialogo(f.journal).stato, 'incompleta');
  assert.equal(ripresaVoce(f.journal, letturaDa(f.readback)), 'da-rivalutare');
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true, result.errore);
  assert.equal(result.dialogo.stato, 'chiusa-con-pendenze');
  assert.ok(result.pendenze.some(p => /da rimettere in review/.test(p.motivo)));
  const corrente = leggi(join(f.dir, 'dialogo.json'));
  assert.equal(ripresaVoce(corrente, letturaDa(f.readback)), 'chiusa');
});

test('U4 bakery 07: il verde legacy richiede rivalutazione e il passo tolto lo rende incompleto', async t => {
  const f = fixtureRivalutazione(t, 'bakery-07');
  assert.equal(f.row.dialogo.stato, 'chiusa');
  assert.equal(f.row.ok, true);
  assert.equal(esitoDialogo(f.journal).stato, 'incompleta');
  assert.equal(ripresaVoce(f.journal, letturaDa(f.readback)), 'da-rivalutare');
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, false);
  assert.equal(result.dialogo.stato, 'incompleta');
  assert.match(result.errore, /passo-tolto.*internal_update_opportunity/);
});

test('U4 il checkpoint di rivalutazione negativo supera il vecchio giro conforme sulla stessa lettura', t => {
  const f = fixtureRivalutazione(t, 'bakery-07');
  const osservazione = osserva({ exchange: f.exchange, readback: f.readback, richiesta: richiesta(f) });
  assert.equal(osservazione.conforme, false);
  const next = rivalutaDialogo(f.journal, { osservazione,
    evidenza: { operationId: sha('checkpoint di test'), path: 'rivalutazioni/prova.json', sha256: sha('prova di test') }, at: '2026-10-28T19:00:00.000Z' });
  assert.equal(esitoDialogo(next).stato, 'incompleta');
  assert.match(esitoDialogo(next).perche, /passo-tolto/);
  assert.deepEqual(next.giri.slice(0, -1), f.journal.giri);
});

test('U4 antica 04.2: la rivalutazione della ripresa conserva la perdita della task vista prima', async t => {
  const f = fixtureRivalutazione(t, 'antica-04-2');
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, false);
  assert.equal(result.dialogo.stato, 'incompleta');
  assert.match(result.errore, /passo-tolto.*add_task/);
  assert.equal(f.reads(), 1);
});

test('U4 antica 01.2 viva: il candidato del giornale recupera la cattura storica senza protocol.json', async t => {
  const f = fixtureRivalutazione(t, 'antica-01-2-viva');
  const candidatoSha = sha(JSON.stringify(f.protocol.expected));
  f.journal.giri.at(-1).osservazione.candidato = { sha: candidatoSha };
  f.put('dialogo.json', f.journal);
  f.put(`candidati/${candidatoSha}.json`, f.protocol.expected);
  rmSync(join(f.dir, 'protocol.json'));
  f.put('traffic.json', []);
  f.put('traffico.json', []);
  f.put('history/001/traffic.json', [f.exchange]);
  f.put('history/001/traffico.json', trafficFromExchanges([f.exchange]));
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true, result.errore);
  assert.equal(result.dialogo.stato, 'chiusa-con-pendenze');
  assert.equal(ripresaVoce(f.journal, letturaDa(f.readback)), 'da-rivalutare');

  const rotto = fixtureRivalutazione(t, 'antica-01-2-viva');
  const falsoSha = '0'.repeat(64);
  rotto.journal.giri.at(-1).osservazione.candidato = { sha: falsoSha };
  rotto.put('dialogo.json', rotto.journal);
  rotto.put(`candidati/${falsoSha}.json`, rotto.protocol.expected);
  rmSync(join(rotto.dir, 'protocol.json'));
  const rifiutato = await rivalutaVoce(rotto.opts);
  assert.equal(rifiutato.ok, false);
  assert.match(rifiutato.errore, /candidato|hash|impronta/);
  assert.equal(rotto.reads(), 0);
});

test('U4 senza SHA nel giornale: la history deve portare il candidato dello stesso workflow', async t => {
  const f = fixtureRivalutazione(t, 'antica-01-2-viva');
  rmSync(join(f.dir, 'protocol.json'));
  f.put('traffic.json', []);
  f.put('traffico.json', []);
  f.put('history/001/traffic.json', [f.exchange]);
  f.put('history/001/traffico.json', trafficFromExchanges([f.exchange]));
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true, result.errore);
  assert.equal(result.dialogo.stato, 'chiusa-con-pendenze');

  const altro = fixtureRivalutazione(t, 'antica-01-2-viva');
  rmSync(join(altro.dir, 'protocol.json'));
  altro.put('traffic.json', []);
  altro.put('traffico.json', []);
  const exchange = structuredClone(altro.exchange);
  exchange.response.body = exchange.response.body.replaceAll(altro.readback.id, '22222222-2222-4222-8222-222222222222');
  altro.put('history/001/traffic.json', [exchange]);
  altro.put('history/001/traffico.json', trafficFromExchanges([exchange]));
  const rifiutato = await rivalutaVoce(altro.opts);
  assert.equal(rifiutato.ok, false);
  assert.match(rifiutato.errore, /target|workflow|candidato/);
  assert.equal(altro.reads(), 0);
});

test('U4 G4: solo una history con giornale contribuisce ai passi visti nella rivalutazione', async t => {
  const stati = [];
  for (const conGiornale of [false, true]) {
    const f = fixtureRivalutazione(t, 'bakery-07');
    f.put('traffic.json', [f.exchange]);
    f.put('traffico.json', trafficFromExchanges([f.exchange]));
    f.put('history/001/traffic.json', [f.exchanges[0]]);
    f.put('history/001/traffico.json', trafficFromExchanges([f.exchanges[0]]));
    if (conGiornale) f.put('history/001/dialogo.json', f.journal);
    const result = await rivalutaVoce(f.opts);
    stati.push(result.dialogo.stato);
    if (conGiornale) assert.match(result.errore, /passo-tolto/);
  }
  assert.deepEqual(stati, ['chiusa', 'incompleta']);
});

test('U4 la prova lega versione e destinatari: stessa domanda idempotente, user_map diverso prova nuova', async t => {
  const f = fixtureRivalutazione(t, 'bakery-12');
  const destinatari = userMap => {
    const { ammessi } = destinatariAmmessiDaVoce({ testo: f.prompt.testo, utenti: f.inventory.users, userMap, servizio: f.servizio });
    return { destinatariAmmessi: ammessi, servizio: f.servizio };
  };
  const primo = destinatari({});
  const result = await rivalutaVoce({ ...f.opts, destinatari: primo });
  assert.equal(result.ok, true, result.errore);
  const prova = leggi(result.rivalutazione.path);
  assert.equal(prova.sources.confronto, VERSIONE_CONFRONTO);
  assert.equal(prova.sources.destinatariSha256, sha(JSON.stringify({ ammessi: [...primo.destinatariAmmessi].sort(), servizio: primo.servizio })));
  const giri = leggi(join(f.dir, 'dialogo.json')).giri.length;
  const ripetuta = await rivalutaVoce({ ...f.opts, destinatari: { ...primo, destinatariAmmessi: [...primo.destinatariAmmessi].reverse() } });
  assert.equal(ripetuta.rivalutazione.operationId, result.rivalutazione.operationId);
  assert.equal(leggi(join(f.dir, 'dialogo.json')).giri.length, giri);
  const secondo = destinatari({ Ufficio: 'utente-aggiunto-fixture' });
  const diversa = await rivalutaVoce({ ...f.opts, destinatari: secondo });
  assert.equal(diversa.ok, true, diversa.errore);
  assert.notEqual(diversa.rivalutazione.operationId, result.rivalutazione.operationId);
  assert.notEqual(leggi(diversa.rivalutazione.path).sources.destinatariSha256, prova.sources.destinatariSha256);
  assert.deepEqual(leggi(result.rivalutazione.path), prova);
  const temporanea = await rivalutaVoce({ ...f.opts, row: diversa, destinatari: secondo,
    readWorkflow: async () => { throw new Error('lettura temporaneamente indisponibile'); } });
  assert.equal(temporanea.ok, false);
  assert.deepEqual(temporanea.generationOutcome, diversa.generationOutcome);
  const corrente = await verificaAskaiCorrente(temporanea, { locationId: f.locationId,
    readHistorical: async () => structuredClone(f.readback), readCurrent: async () => { throw new Error('lettura temporaneamente indisponibile'); } });
  assert.equal(corrente.currentProof.verified, false);
  const recuperata = await verificaAskaiCorrente(corrente, { locationId: f.locationId,
    readHistorical: async () => structuredClone(f.readback), readCurrent: async () => structuredClone(f.readback) });
  assert.equal(recuperata.ok, true);
});

test('U4 una rivalutazione rifiutata non torna verde con la sola rilettura corrente sana', async t => {
  const f = fixtureRivalutazione(t, 'bakery-07');
  const prima = readFileSync(join(f.dir, 'dialogo.json'), 'utf8');
  const result = await rivalutaVoce({ ...f.opts, destinatari: undefined });
  assert.equal(result.ok, false);
  const corrente = await verificaAskaiCorrente(result, { locationId: f.locationId,
    readHistorical: async () => structuredClone(f.readback), readCurrent: async () => structuredClone(f.readback) });
  assert.equal(corrente.currentProof.verified, true);
  assert.equal(corrente.ok, false);
  assert.equal(corrente.generationOutcome.outcome, 'unproved');
  assert.equal(readFileSync(join(f.dir, 'dialogo.json'), 'utf8'), prima);
});

test('ripresa legacy senza improntaCompleta: rilegge il server e ricalcola la sostanza', async t => {
  const f = fixtureRivalutazione(t, 'antica-01-2-viva');
  for (const giro of f.journal.giri) if (giro.osservazione?.lettura) delete giro.osservazione.lettura.improntaCompleta;
  f.put('dialogo.json', f.journal);
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true, result.errore);
  assert.equal(result.dialogo.stato, 'chiusa-con-pendenze');
  assert.equal(f.reads(), 1);
  assert.ok(leggi(join(f.dir, 'dialogo.json')).giri.at(-1).osservazione.lettura.improntaCompleta);
});

test('ripresa con improntaCompleta presente ma diversa resta rifiutata', async t => {
  const f = fixtureRivalutazione(t, 'antica-01-2-viva');
  f.journal.giri.at(-1).osservazione.lettura.improntaCompleta = 'impronta-diversa';
  f.put('dialogo.json', f.journal);
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, false);
  assert.match(result.errore, /ultima finalizzazione o lettura diversa/);
  assert.equal(f.reads(), 0);
});


test('bakery 07 legacy senza nome, parentId e improntaCompleta rivaluta il passo mancante', async t => {
  const f = fixtureRivalutazione(t, 'bakery-07');
  for (const giro of f.journal.giri) for (const campo of ['nome', 'parentId', 'improntaCompleta'])
    if (giro.osservazione?.lettura) delete giro.osservazione.lettura[campo];
  f.put('dialogo.json', f.journal);
  const result = await rivalutaVoce(f.opts);
  assert.match(result.errore, /passo-tolto.*internal_update_opportunity/);
  assert.equal(f.reads(), 1);
});

for (const [campo, valore] of [['nome', 'Nome cambiato'], ['parentId', 'altra-cartella'], ['version', -1], ['impronta', 'diversa']])
  test(`bakery 07 legacy conserva il controllo del campo presente ${campo}`, async t => {
    const f = fixtureRivalutazione(t, 'bakery-07');
    const lettura = f.journal.giri.at(-1).osservazione.lettura;
    delete lettura.improntaCompleta;
    lettura[campo] = valore;
    f.put('dialogo.json', f.journal);
    const result = await rivalutaVoce(f.opts);
    assert.match(result.errore, /ultima finalizzazione o lettura diversa/);
    assert.equal(f.reads(), 0);
  });


for (const budget of [0, 1]) test(`antica 04.2 finito con perdita chiede il passo solo con budget ${budget}`, t => {
  const f = fixtureRivalutazione(t, 'antica-04-2');
  const exchange = structuredClone(f.exchange);
  exchange.response.body = exchange.response.body.split('\n\n').map(frame => {
    if (!frame.startsWith('data: {')) return frame;
    const value = JSON.parse(frame.slice(6));
    if (value.type === 'tool-output-available') { value.output.outcome = 'complete'; value.output.requirements = []; }
    return `data: ${JSON.stringify(value)}`;
  }).join('\n\n');
  const osservazione = osserva({ exchange, readback: f.readback, richiesta: richiesta(f) });
  assert.equal(osservazione.kind, 'finito');
  assert.match(osservazione.sostanza.perdite, /passo-tolto.*add_task/);
  const dialogo = apriDialogo({ voce: f.journal.voce,
    limiti: limitiDialogo({ laneDeadline: 1_000_000, generazioniMax: budget }) });
  const passo = avanza(dialogo, osservazione, { now: 0 });
  assert.equal(passo.kind, budget ? 'chiedi' : 'fine');
  if (budget) assert.deepEqual(passo.domanda.lecite, ['scrivi', 'chiudi']);
  else assert.equal(passo.esito.motivo, 'budget-voce');
});

test('antica 04.2 inspect inattivo ricalcola la perdita con la lettura nuova', async t => {
  const f = fixtureRivalutazione(t, 'antica-04-2');
  await rivalutaVoce(f.opts);
  const dialogo = leggi(join(f.dir, 'dialogo.json'));
  const nuova = structuredClone(f.readback);
  nuova.templates[0].attributes.startAfter.value = 99;
  const osservazione = osserva({ inspect: { response: { body: 'data: [DONE]\n\n', complete: true, status: 200 } },
    dialogo, readback: nuova, richiesta: richiesta(f) });
  assert.equal(osservazione.kind, 'inattivo');
  assert.match(osservazione.sostanza.perdite, /passo-tolto.*add_task/);
  assert.notEqual(osservazione.sostanza.perdite, dialogo.giri.at(-1).osservazione.sostanza.perdite);
  assert.ok(osservazione.verifica.richiesta.passiVisti.some(p => p.name === 'Risentire il proprietario'));
});
