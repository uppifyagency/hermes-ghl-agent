// setup.custom_values (src/setup/valori.mjs): forma, piano idempotente, creazione con rilettura.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { erroriValori, pianificaValori, creaValori, leggiValori } from '../src/setup/valori.mjs';

test('custom value: nome e valore obbligatori, niente doppioni', () => {
  assert.deepEqual(erroriValori([{ name: 'Link', value: 'https://x' }]), []);
  const e = erroriValori([{ name: 'Link' }, { value: 'x' }, { name: 'a', value: '1' }, { name: ' A ', value: '2' }]);
  assert.ok(e.some((x) => x.includes('"Link" senza "value"')));
  assert.ok(e.some((x) => x.includes('senza "name"')));
  assert.ok(e.some((x) => x.includes('duplicato')));
  assert.deepEqual(erroriValori('x'), ['setup.custom_values deve essere una lista']);
});

test('custom value: uno che esiste gia\' si riusa e non si riscrive; se il valore e\' diverso va segnalato', () => {
  const { missing, reused, diversi } = pianificaValori(
    [{ name: 'Link Prenotazione', value: 'nuovo' }, { name: 'Telefono', value: '1' }, { name: 'Sito', value: 'https://a' }],
    [{ id: 'cv1', name: 'link prenotazione', value: 'vecchio' }, { id: 'cv2', name: 'Sito', value: 'https://a' }],
  );
  assert.deepEqual(missing.map((v) => v.name), ['Telefono']);
  assert.deepEqual(reused, [{ wanted: 'Link Prenotazione', existing: 'link prenotazione', id: 'cv1' }]);
  assert.deepEqual(diversi, [{ name: 'link prenotazione', id: 'cv1', attuale: 'vecchio', voluto: 'nuovo' }]);
});

test('custom value: leggiValori porta il valore, e una lettura fallita ferma', async () => {
  const ok = async () => ({ ok: true, status: 200, data: { customValues: [{ id: 'a', name: 'A', value: '1', extra: 'x' }] } });
  assert.deepEqual(await leggiValori(ok, 'L1'), [{ id: 'a', name: 'A', value: '1' }]);
  const ko = async () => ({ ok: false, status: 500, data: {} });
  await assert.rejects(leggiValori(ko, 'L1'), /read-back customValues fallito: 500/);
});

function finto({ postOk = true, lista = () => [] } = {}) {
  const chiamate = [];
  const pit = async (method, path, { body } = {}) => {
    chiamate.push({ method, path, body });
    if (method === 'POST') return postOk ? { ok: true, status: 201, data: { customValue: { id: `id-${body.name}`, ...body } } } : { ok: false, status: 422, data: { message: 'no' } };
    return { ok: true, status: 200, data: { customValues: lista(chiamate) } };
  };
  return { pit, chiamate };
}

test('custom value: creato solo se riletto dalla lista con lo stesso valore', async () => {
  const volute = [{ name: 'A', value: '1' }, { name: 'B', value: '2' }];
  // la lista e' in ritardo: al primo giro non c'e' niente, al secondo A giusto e B col valore sbagliato
  const { pit, chiamate } = finto({
    lista: (c) => (c.filter((x) => x.method === 'GET').length < 2 ? [] : [{ id: 'id-A', value: '1' }, { id: 'id-B', value: 'altro' }]),
  });
  const { created, failed } = await creaValori(volute, { pit, location: 'L1', pausa: 0 });
  assert.deepEqual(created, [{ name: 'A', id: 'id-A' }]);
  assert.equal(failed.length, 1);
  assert.match(failed[0].error, /valore riletto diverso/);
  assert.deepEqual(chiamate.filter((x) => x.method === 'POST').map((x) => x.path), ['/locations/L1/customValues', '/locations/L1/customValues']);
});

test('custom value: un POST rifiutato e\' un fallimento registrato, non un id finto', async () => {
  const { pit } = finto({ postOk: false });
  const { created, failed } = await creaValori([{ name: 'A', value: '1' }], { pit, location: 'L1', pausa: 0 });
  assert.deepEqual(created, []);
  assert.equal(failed[0].status, 422);
});
