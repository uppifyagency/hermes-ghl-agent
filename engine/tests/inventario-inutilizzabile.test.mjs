// Il contratto fra discover e il turno: la riga INVENTARIO_INUTILIZZABILE su stdout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InventarioInutilizzabile, leggiInutilizzabile, rigaMarcatore } from '../src/ghl/inventario-inutilizzabile.mjs';

const voci = [
  { id: 'FkXJGGqSTw5AN6JSQqfD', name: 'Codice venditore', model: 'contact' },
  { id: 'FkTP4fQ6SuAZjxgJ9ciW', name: 'codice venditore', model: 'contact' },
];
const errore = new InventarioInutilizzabile('customFields', 'customFields contact con nome duplicato "codice venditore": risoluzione ambigua', voci);

test('il marcatore scritto da discover si rilegge con causa e voci', () => {
  const testo = `[discover] avvio\n${rigaMarcatore(errore)}\nError: ${errore.message}\n`;
  assert.deepEqual(leggiInutilizzabile({ code: 1, testo }), { collezione: 'customFields', motivo: errore.motivo, voci });
});

test('il marcatore conta solo se discover e uscito con errore, e vale l ultima riga', () => {
  const vecchia = rigaMarcatore(new InventarioInutilizzabile('tags', 'tags quasi-omonimi ambigui (nuovo): nuovo, Nuovo'));
  const testo = `${vecchia}\n${rigaMarcatore(errore)}\n`;
  assert.equal(leggiInutilizzabile({ code: 0, testo }), null);
  assert.equal(leggiInutilizzabile({ code: 1, testo }).collezione, 'customFields');
});

for (const [caso, riga] of [
  ['JSON rotto', 'INVENTARIO_INUTILIZZABILE {"collezione":"customFields",'],
  ['motivo assente', 'INVENTARIO_INUTILIZZABILE {"collezione":"customFields","voci":[]}'],
  ['motivo vuoto', 'INVENTARIO_INUTILIZZABILE {"collezione":"customFields","motivo":"  "}'],
  ['non un oggetto', 'INVENTARIO_INUTILIZZABILE "testo"'],
]) test(`un marcatore illeggibile (${caso}) ricade sul blocco transitorio`, () => {
  assert.equal(leggiInutilizzabile({ code: 1, testo: `${riga}\nError: qualcosa\n` }), null);
});
