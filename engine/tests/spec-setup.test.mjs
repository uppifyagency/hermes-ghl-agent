// L'esempio di `knowledge/spec-setup.md` e' quello che Hermes legge al posto di
// `src/setup/setup.mjs`. Se l'esempio fosse sbagliato, ogni spec copiato da li' lo
// sarebbe: qui lo si fa passare da cio' che di `setup` gira senza rete.
//
// Non coperto: il preflight di forma dentro `setup()` (duplicati, durata del calendario,
// `type`, tag del form) e il controllo di `dataType`/`options` in scrittura girano dopo
// `inventory()`, quindi con la rete. Le regole sono ripetute sotto in piccolo; se
// `setup.mjs` esportera' una validazione pura, va usata quella.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0005';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const { preflightSpec } = await import('../src/compile/compile.mjs');
const { pianificaFasiPipeline, formDataConCampi, corpoCalendario } = await import('../src/setup/setup.mjs');

const spec = JSON.parse(readFileSync(new URL('./fixtures/spec-setup/esempio.json', import.meta.url), 'utf8'));
const doc = readFileSync(new URL('../knowledge/spec-setup.md', import.meta.url), 'utf8');

test('spec-setup: l_esempio nel documento e_ la fixture, parola per parola', () => {
  const blocco = doc.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(blocco, 'knowledge/spec-setup.md senza blocco ```json');
  assert.deepEqual(JSON.parse(blocco[1]), spec);
});

test('spec-setup: passa il preflight dello spec', () => {
  assert.deepEqual(preflightSpec(spec, { root: ROOT }), []);
});

test('spec-setup: copre ogni blocco di setup', () => {
  const s = spec.setup;
  for (const k of ['pipelines', 'tags', 'custom_fields', 'lost_reasons', 'calendars', 'forms']) {
    assert.ok(Array.isArray(s[k]) && s[k].length, `setup.${k} vuoto o assente`);
  }
  assert.ok(s.tags.every((t) => typeof t === 'string'));
  assert.ok(s.lost_reasons.every((t) => typeof t === 'string'));
  const tipi = s.custom_fields.map((f) => f.dataType);
  assert.ok(tipi.includes('TEXT') && tipi.includes('SINGLE_OPTIONS'));
  for (const f of s.custom_fields) {
    if (['SINGLE_OPTIONS', 'MULTIPLE_OPTIONS', 'CHECKBOX'].includes(f.dataType)) {
      assert.ok(Array.isArray(f.options) && f.options.length, `${f.name}: options vuote, il server rifiuta`);
    }
  }
});

test('spec-setup: su una location vuota la pipeline si crea con tutte le fasi', () => {
  const { pipes, fasiAmbigue } = pianificaFasiPipeline(spec.setup.pipelines, []);
  assert.equal(pipes.daCreare.length, 1);
  assert.deepEqual(pipes.daCreare[0].stages, spec.setup.pipelines[0].stages);
  assert.deepEqual(fasiAmbigue, []);
});

test('spec-setup: il calendario diventa un corpo con utenti e orari', () => {
  const c = spec.setup.calendars[0];
  assert.ok(Number.isInteger(c.duration_minutes) && c.duration_minutes >= 5 && c.duration_minutes <= 480);
  const corpo = corpoCalendario(c, ['user-fixture']);
  assert.equal(corpo.calendarType, 'round_robin');
  assert.equal(corpo.slotDuration, c.duration_minutes);
  assert.equal(corpo.teamMembers.length, 1);
  assert.equal(corpo.openHours.length, c.hours.days.length);
});

test('spec-setup: ogni campo del form esiste nel modello catturato', () => {
  for (const f of spec.setup.forms) {
    const tag = formDataConCampi(f.fields).form.fields.map((x) => x.tag);
    for (const campo of f.fields) assert.ok(tag.includes(campo.tag), `form "${f.name}": tag "${campo.tag}" scartato`);
  }
});
