// I campi di un form, costruiti dal modello catturato e non da uno schema inventato.
//
// La regola che questo file difende: `formDataConCampi` sceglie fra i campi di un form
// VERO (`knowledge/api/forma-form.json`, la rilettura di un form costruito nella UI). Se
// un domani qualcuno ci mettesse dentro un campo scritto a mano, il form nascerebbe
// accettato dal server e rotto per chi lo compila — la stessa classe di guaio dei type
// string inventati.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0003';
const { formDataConCampi } = await import('../src/setup/setup.mjs');

test('tiene solo i campi chiesti, piu' + ' il bottone e il blocco legale', () => {
  const fd = formDataConCampi([{ tag: 'first_name' }, { tag: 'email' }]);
  const tag = fd.form.fields.map((f) => f.tag);
  assert.deepEqual(tag.slice(0, 2), ['first_name', 'email']);
  assert.ok(tag.includes('button'), 'senza bottone il form non si puo\' inviare');
  assert.equal(fd.form.fields.length, 4, 'due campi chiesti + bottone + blocco legale');
});

test('etichetta e obbligatorieta\' vengono dallo spec, il resto dal modello', () => {
  const fd = formDataConCampi([{ tag: 'email', label: 'La tua mail', required: true }]);
  const campo = fd.form.fields.find((f) => f.tag === 'email');
  assert.equal(campo.label, 'La tua mail');
  assert.equal(campo.required, true);
  assert.equal(campo.type, 'email', 'il tipo non si tocca: viene dal form vero');
  assert.equal(campo.standard, true);
});

test('un campo non obbligatorio resta tale anche se lo spec non lo dice', () => {
  const fd = formDataConCampi([{ tag: 'phone' }]);
  assert.equal(fd.form.fields.find((f) => f.tag === 'phone').required, false);
});

test('un tag che il modello non ha viene ignorato, non inventato', () => {
  const fd = formDataConCampi([{ tag: 'first_name' }, { tag: 'campo_che_non_esiste' }]);
  const tag = fd.form.fields.map((f) => f.tag);
  assert.ok(!tag.includes('campo_che_non_esiste'));
  // Il preflight dello spec lo blocca prima: qui si difende il secondo strato.
  assert.ok(tag.includes('first_name'));
});

test('il modello non viene mutato fra una chiamata e l\'altra', () => {
  const primo = formDataConCampi([{ tag: 'email', label: 'Uno' }]);
  const secondo = formDataConCampi([{ tag: 'email' }]);
  assert.equal(primo.form.fields[0].label, 'Uno');
  assert.notEqual(secondo.form.fields[0].label, 'Uno', 'una copia sporca farebbe nascere il form dopo con le etichette di quello prima');
});
