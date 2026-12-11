import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attivaOpportunitaMultiple, confrontaLocation, rigaManualeOpportunita } from '../src/setup/opportunita.mjs';

const LOC = 'aBcDeFgHiJkLmNoPqRsT';
const location = (extra = {}) => ({
  id: LOC, dateUpdated: '2026-10-20T09:18:39.460Z', permissions: {},
  settings: { allowDuplicateContact: false, allowDuplicateOpportunity: false, contactUniqueIdentifiers: ['email', 'phone'] },
  ...extra,
});

// Il server finto applica il corpo del PUT a `settings`, come la rotta vera.
const finto = (stato) => async (method, url, { body } = {}) => {
  stato.chiamate.push({ method, url, body });
  if (method === 'GET') {
    const letta = stato.ritardo ? stato.ritardo.shift() : stato.loc;
    return { ok: true, status: 200, data: { location: letta ?? stato.loc } };
  }
  if (!stato.sordo) stato.loc = { ...stato.loc, ...stato.extraDopo, dateUpdated: 'adesso', settings: { ...stato.loc.settings, ...body, ...stato.settingsDopo } };
  return { ok: true, status: 200, data: { location: stato.loc } };
};
const subito = async () => {};

test('spenta: PUT del solo allowDuplicateOpportunity sulla rotta della UI, provata dalla rilettura', async () => {
  const stato = { loc: location(), chiamate: [] };
  const esito = await attivaOpportunitaMultiple({ ghl: finto(stato), location: LOC, apply: true, pausa: subito });
  assert.equal(esito.esito, 'attivo');
  assert.deepEqual(stato.chiamate.map((c) => c.method), ['GET', 'PUT', 'GET']);
  assert.equal(stato.chiamate[1].url, `https://services.leadconnectorhq.com/locations/${LOC}`);
  assert.deepEqual(stato.chiamate[1].body, { allowDuplicateOpportunity: true });
  assert.equal(rigaManualeOpportunita(esito), null);
});

test('gia attiva non scrive, e senza --apply dice solo cosa scriverebbe', async () => {
  const attiva = { loc: location({ settings: { allowDuplicateOpportunity: true } }), chiamate: [] };
  assert.equal((await attivaOpportunitaMultiple({ ghl: finto(attiva), location: LOC, apply: true })).esito, 'attivo');
  assert.deepEqual(attiva.chiamate.map((c) => c.method), ['GET']);

  const prova = { loc: location(), chiamate: [] };
  const esito = await attivaOpportunitaMultiple({ ghl: finto(prova), location: LOC });
  assert.equal(esito.esito, 'dry-run');
  assert.deepEqual(prova.chiamate.map((c) => c.method), ['GET']);
});

test('la rilettura in ritardo si ripete, una scrittura che non resta e\' un fallimento', async () => {
  const lenta = { loc: location(), chiamate: [] };
  lenta.ritardo = [location(), location()];
  assert.equal((await attivaOpportunitaMultiple({ ghl: finto(lenta), location: LOC, apply: true, pausa: subito })).esito, 'attivo');

  const sorda = { loc: location(), chiamate: [], sordo: true };
  const esito = await attivaOpportunitaMultiple({ ghl: finto(sorda), location: LOC, apply: true, pausa: subito });
  assert.equal(esito.esito, 'fallito');
  assert.match(rigaManualeOpportunita(esito), /Settings > Objects > Opportunity/);
});

test('i default che il server aggiunge passano, un valore esistente cambiato no', async () => {
  const aggiunte = { loc: location(), chiamate: [], extraDopo: { permissions: { contactsEnabled: true }, reseller: { yext: { dateUpdated: 'x' } } } };
  const ok = await attivaOpportunitaMultiple({ ghl: finto(aggiunte), location: LOC, apply: true, pausa: subito });
  assert.equal(ok.esito, 'attivo');
  assert.deepEqual(ok.aggiunte.sort(), ['permissions.contactsEnabled', 'reseller']);

  const cambiata = { loc: location(), chiamate: [], settingsDopo: { allowDuplicateContact: true } };
  const esito = await attivaOpportunitaMultiple({ ghl: finto(cambiata), location: LOC, apply: true, pausa: subito });
  assert.equal(esito.esito, 'fallito');
  assert.deepEqual(esito.modificate, ['settings.allowDuplicateContact']);
});

test('confrontaLocation: i dateUpdated ritimbrati non sono modifiche, una chiave sparita si', () => {
  const prima = { dateUpdated: 'a', reseller: { yext: { dateUpdated: 'a', hlPrice: 30 } }, settings: { email: {} } };
  assert.deepEqual(confrontaLocation(prima, { dateUpdated: 'b', reseller: { yext: { dateUpdated: 'b', hlPrice: 30 } }, settings: { email: {} } }),
    { modificate: [], aggiunte: [] });
  assert.deepEqual(confrontaLocation(prima, { dateUpdated: 'b', reseller: { yext: { dateUpdated: 'b' } }, settings: {} }).modificate,
    ['reseller.yext.hlPrice', 'settings.email']);
});

test('un errore di rete diventa una riga per il revisore, non un crash', async () => {
  const esito = await attivaOpportunitaMultiple({ ghl: async () => { throw new Error('ECONNRESET'); }, location: LOC, apply: true });
  assert.equal(esito.esito, 'fallito');
  assert.match(rigaManualeOpportunita(esito), /ECONNRESET/);
});
