import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveIntakeIdentity, assertLocationId, assertResolvedIdentity } from '../src/intake/client-intake.mjs';

const ID = 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
const OTHER = 'TESTLOC0000000000001';
const input = (extra = {}) => ({ folderName: 'oak-street-bakery', fileName: 'documento.docx', documentText: 'Cliente Oak Street Bakery', ...extra });

test('AI-bis Drive suffix preserves the location and original slug through later runs', () => {
  for (const run of ['AI-bis', 'AI-bis3', 'AI-bis42']) {
    const result = resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID} [${run}]` }));
    assert.equal(result.locationId, ID);
    assert.equal(result.slug, 'oak-street-bakery');
  }
});

for (const [label, extra, source] of [
  ['cartella', { folderName: `Oak Street Bakery - ${ID}` }, 'folder'],
  ['cartella segnalata dall\'operatore', { folderName: `oak street bakery-${ID}` }, 'folder'],
  ['file', { fileName: `DocTecnico - Oak Street Bakery - ${ID}.docx` }, 'file'],
  ['documento etichettato', { documentText: `Cliente Oak Street Bakery\nLocation ID: ${ID}` }, 'document'],
  ['URL location', { documentText: `Account: https://app.gohighlevel.com/v2/location/${ID}/dashboard` }, 'document'],
  ['riga ID', { documentText: `Cliente Oak Street Bakery\n${ID}\nPipeline vendita` }, 'document'],
]) {
  test(`intake: ID da ${label}, senza normalizzarlo`, () => {
    const result = resolveIntakeIdentity(input(extra));
    assert.equal(result.locationId, ID);
    assert.ok(result.evidence.some((e) => e.source === source && e.value === ID));
    assert.equal(result.slug, 'oak-street-bakery');
    assert.equal(result.remoteFolder, extra.folderName ?? 'oak-street-bakery');
  });
}

test('intake: cartella e file concordi mantengono entrambe le provenienze', () => {
  const result = resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID}`, fileName: `DocTecnico - Oak Street Bakery - ${ID}.docx` }));
  assert.deepEqual([...new Set(result.evidence.map((e) => e.source))].sort(), ['file', 'folder']);
  assert.equal(result.slug, 'oak-street-bakery');
});

test('intake: ID discordanti non hanno una priorità arbitraria', () => {
  assert.throws(() => resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID}`, documentText: `Location ID: ${OTHER}` })), /discordanti/i);
});

test('intake: senza ID non ricade sulla ricerca per nome', () => {
  assert.throws(() => resolveIntakeIdentity(input()), /mancante/i);
});

for (const value of [ID.toLowerCase() + 'x', ' ' + ID, ID + ' ', ID.slice(1), ID + '/', null]) {
  test(`intake: ID esplicito malformato ${JSON.stringify(value)} bloccato`, () => {
    assert.throws(() => assertLocationId(value), /location ID.*non valido/i);
  });
}

test('intake: ID etichettato malformato non viene corretto usando quello della cartella', () => {
  assert.throws(() => resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID}`, documentText: `Location ID: ${ID}x` })), /non valido/i);
});

test('intake: un URL con ID malformato blocca anche con cartella valida', () => {
  assert.throws(() => resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID}`, documentText: `https://app.gohighlevel.com/v2/location/${ID}x/dashboard` })), /non valido/i);
});

test('intake: non confonde un workflow ID nella prosa con una location', () => {
  const result = resolveIntakeIdentity(input({ folderName: `Oak Street Bakery - ${ID}`, documentText: `Workflow ID: ${OTHER}` }));
  assert.equal(result.locationId, ID);
});

for (const folderName of ['../oak-street-bakery', '/oak-street-bakery', 'oak-street-bakery/altro', 'oak-street-bakery\\altro', 'oak-street-bakery\ncomando']) {
  test(`intake: cartella pericolosa ${JSON.stringify(folderName)} bloccata`, () => {
    assert.throws(() => resolveIntakeIdentity(input({ folderName, documentText: `Location ID: ${ID}` })), /cartella/i);
  });
}

test('intake: cartella solo ID produce slug deterministico e non un nome cliente inventato', () => {
  const result = resolveIntakeIdentity(input({ folderName: ID }));
  assert.equal(result.slug, `location-${ID.toLowerCase()}`);
  assert.equal(result.locationId, ID);
});

const location = { id: ID, name: 'Oak Street Bakery', companyId: 'company' };
const current = { userId: 'actor', companyId: 'company', role: 'admin' };
const actor = { id: 'actor', email: 'agent@example.com', roles: { type: 'agency', role: 'admin', companyId: 'company', locationIds: [ID] } };
const identity = (extra = {}) => ({ locationId: ID, expectedName: 'Oak Street Bakery', location, current, actor, ...extra });

test('resolver ID: conferma ID, nome, company e membership', () => {
  const result = assertResolvedIdentity(identity());
  assert.equal(result.locationId, ID);
  assert.equal(result.companyId, 'company');
  assert.equal(result.actorId, 'actor');
});

for (const [label, extra] of [
  ['ID differente', { location: { ...location, id: OTHER } }],
  ['nome diverso', { expectedName: 'Altro cliente' }],
  ['company diversa', { location: { ...location, companyId: 'other' } }],
  ['actor diverso', { actor: { ...actor, id: 'other' } }],
  ['membership mancante', { actor: { ...actor, roles: { ...actor.roles, locationIds: [] } } }],
  ['email mancante', { actor: { ...actor, email: undefined } }],
  ['ruolo non admin', { current: { ...current, role: 'user' }, actor: { ...actor, roles: { ...actor.roles, role: 'user' } } }],
]) {
  test(`resolver ID: ${label} blocca`, () => assert.throws(() => assertResolvedIdentity(identity(extra))));
}
