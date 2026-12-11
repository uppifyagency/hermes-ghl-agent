import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.GHL_LOCATION_ID = 'fixture-location-for-discovery';
const { requireArray, requireMemberId, requireMemberName, assertUniqueNames, assertUniqueUserIds } = await import('../src/ghl/discover.mjs');

test('discovery: array vuoto valido, container assente bloccante', () => {
  assert.deepEqual(requireArray({ tags: [] }, 'tags', 'tags'), []);
  assert.throws(() => requireArray({}, 'tags', 'tags'), /inventario parziale/);
  assert.throws(() => requireArray({ tags: null }, 'tags', 'tags'), /inventario parziale/);
  assert.throws(() => requireArray({ tags: {} }, 'tags', 'tags'), /inventario parziale/);
});

test('discovery: membri senza id/name e nomi duplicati sono bloccanti', () => {
  assert.throws(() => requireMemberId({ name: 'P' }, 'pipelines[0]'), /senza id/);
  assert.throws(() => requireMemberName({ id: 'p' }, 'pipelines[0]'), /senza name/);
  assert.throws(() => assertUniqueNames([{ id: '1', name: 'Pipeline' }, { id: '2', name: 'pipeline' }], 'pipelines'), /nome duplicato/);
});

test('discovery: utenti omonimi restano candidati e gli ID duplicati bloccano', () => {
  const omonimi = [{ id: 'u-1', name: 'Giulia' }, { id: 'u-2', name: 'Giulia' }];
  assert.doesNotThrow(() => assertUniqueUserIds(omonimi));
  assert.throws(() => assertUniqueUserIds([{ id: 'u-1' }, { id: 'u-1' }]), /id duplicato/);
});

const discover = await import('../src/ghl/discover.mjs');

// I due campi di oakwood-furniture, riletti dal server il 03/11/2026: in GHL lo stesso nome
// su contact e opportunity e' legittimo, e discover rifiutava la location intera.
const nicodemo = [
  { id: 'FkXJGGqSTw5AN6JSQqfD', name: 'Codice venditore', model: 'opportunity' },
  { id: 'FkTP4fQ6SuAZjxgJ9ciW', name: 'codice venditore', model: 'contact' },
];

test('discovery: campi omonimi su modelli diversi passano, nello stesso modello bloccano come dato', () => {
  assert.doesNotThrow(() => assertUniqueNames(nicodemo, 'customFields', (f) => f.model));
  assert.throws(() => assertUniqueNames([nicodemo[1], { ...nicodemo[1], id: 'altro' }], 'customFields', (f) => f.model),
    (e) => e instanceof discover.InventarioInutilizzabile && e.voci.length === 2 && /contact con nome duplicato/.test(e.message));
});

test('discover: un difetto dei dati della location si lancia come InventarioInutilizzabile', () => {
  const sorgente = readFileSync(new URL('../src/ghl/discover.mjs', import.meta.url), 'utf8');
  // La riserva e' un nostro manifest, non un dato della location, e dal turno non si raggiunge.
  const nonDiLocation = ['riserva corrente ambigua'];
  const errori = [];
  for (const m of sorgente.matchAll(/throw new Error\(([\s\S]*?)\);/g)) {
    if (!/inutilizzabile|duplicat|omonimi|ambigu/i.test(m[1]) || nonDiLocation.some((t) => m[1].includes(t))) continue;
    const riga = sorgente.slice(0, m.index).split('\n').length;
    errori.push(`discover.mjs:${riga}: un difetto dei dati della location va lanciato come InventarioInutilizzabile, `
      + 'altrimenti il turno lo ritenta per 24 ore come sessione o rete (oakwood-furniture, 03/11/2026).');
  }
  assert.deepEqual(errori, []);
});
