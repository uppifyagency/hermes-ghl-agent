import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugCalendario, slugValido, differenzeSlug, assertSlugLiberi, pianificaCalendari, diagnosticaSlugRiusato } from '../src/setup/calendari.mjs';

const location = 'test-location';

test('slug esplicito e alias restano esatti', () => {
  assert.equal(slugCalendario({ name: 'Call', slug: 'call-42' }, location), 'call-42');
  assert.equal(slugCalendario({ name: 'Call', widgetSlug: 'call-42' }, location), 'call-42');
});

test('input esplicito non viene riparato o ignorato', () => {
  for (const slug of ['', null, 42, 'Call', 'hello world', '-call', 'call-', 'a--b', 'https://example.com', 'a'.repeat(65)]) {
    assert.throws(() => slugCalendario({ name: 'Call', slug }, location), /slug non valido/);
  }
  assert.throws(() => slugCalendario({ name: 'Call', slug: 'one', widgetSlug: 'two' }, location), /discordanti/);
  assert.throws(() => slugCalendario({ name: 'Call', customUrl: 'my-url' }, location), /customUrl non supportato/);
});

test('slug generato stabile, valido, limitato e separato per location', () => {
  for (const name of ['Caffè & tè!', '中文', 'a'.repeat(200)]) {
    const slug = slugCalendario({ name }, location);
    assert.ok(slugValido(slug));
    assert.equal(slug, slugCalendario({ name }, location));
    assert.notEqual(slug, slugCalendario({ name }, 'other-location'));
  }
  assert.equal(slugCalendario({ name: ' Caffè & tè! ' }, location), slugCalendario({ name: 'caffe te' }, location));
});

test('rilettura richiede entrambi i campi esatti, mai solo truthiness', () => {
  const requested = { slug: 'wanted', widgetSlug: 'wanted' };
  assert.deepEqual(differenzeSlug(requested, requested), []);
  assert.equal(differenzeSlug(requested, { slug: 'wanted', widgetSlug: 'other' }).length, 1);
  assert.equal(differenzeSlug(requested, { teamMembers: [{ userId: 'u' }] }).length, 2);
});

test('senza teamMembers GHL non salva slug: basta widgetSlug esatto', () => {
  const requested = { slug: 'wanted', widgetSlug: 'wanted' };
  assert.deepEqual(differenzeSlug(requested, { slug: null, widgetSlug: 'wanted', teamMembers: [] }), []);
  assert.deepEqual(differenzeSlug(requested, { widgetSlug: 'wanted' }), []);
  assert.equal(differenzeSlug(requested, { slug: null, widgetSlug: 'other', teamMembers: [] }).length, 1);
  assert.equal(differenzeSlug(requested, { slug: 'other', widgetSlug: 'wanted', teamMembers: [] }).length, 1);
  assert.equal(differenzeSlug(requested, { slug: null, widgetSlug: 'wanted', teamMembers: [{ userId: 'u' }] }).length, 1);
});

test('collisioni locali e live bloccano senza scegliere un suffisso diverso', () => {
  const c = { name: 'First', slug: 'same' };
  assert.throws(() => assertSlugLiberi([c, { name: 'Second', slug: 'same' }], [], location), /collisione slug/);
  for (const key of ['slug', 'widgetSlug']) {
    assert.throws(() => assertSlugLiberi([c], [{ id: 'existing', name: 'Other', [key]: 'same' }], location), /existing/);
  }
  assert.doesNotThrow(() => assertSlugLiberi([c], [], location));
});

test('riuso include corrispondenze esatte e non muta il calendario senza slug', () => {
  const calendar = Object.freeze({ id: 'old', name: 'Call' });
  const plan = pianificaCalendari([{ name: 'Call' }], [calendar]);
  assert.deepEqual(plan, { missing: [], reused: [{ wanted: 'Call', existing: 'Call', id: 'old' }] });
  const diagnostic = diagnosticaSlugRiusato({ name: 'Call' }, calendar, location);
  assert.equal(diagnostic.length, 1);
  assert.match(diagnostic[0], /widgetSlug assente/);
  assert.match(diagnostic[0], /non corregge/);
  assert.deepEqual(calendar, { id: 'old', name: 'Call' });
});

test('slug esplicito diverso sul riusato e ambiguo sono diagnostici', () => {
  assert.equal(diagnosticaSlugRiusato({ name: 'Call', slug: 'wanted' }, { id: 'old', slug: 'other', widgetSlug: 'other' }, location).length, 2);
  assert.deepEqual(diagnosticaSlugRiusato({ name: 'Call' }, { id: 'old', widgetSlug: 'legacy-valid' }, location), []);
  assert.throws(() => pianificaCalendari([{ name: 'Call' }], [{ id: 'one', name: 'Call' }, { id: 'two', name: 'call' }]), /ambiguo/);
});
