import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cartelle, impronteSegnalate, prossima, PRONTA_DOPO_MS } from '../src/turno/cartelle.mjs';
import { consulente, rigaStato, statoPulito, sezione } from '../src/turno/testi.mjs';

const ORA = Date.parse('2026-10-01T15:00:00Z');
const fermo = new Date(ORA - PRONTA_DOPO_MS - 1000).toISOString();
const adesso = new Date(ORA - 1000).toISOString();
const f = (Path, ModTime = fermo, Size = 1) => ({ Path, ModTime, Size, IsDir: false });

test('cartelle: spazi, maiuscole e ID nel nome non sono un ostacolo', () => {
  const [c] = cartelle([f('Oak Street Bakery - Fk3Qm8Zt2Lp9Wx4Rv7Nc/DocTecnico - Oak Street Bakery.docx')], ORA);
  assert.equal(c.stato, 'pronta');
  assert.equal(c.nome, 'Oak Street Bakery - Fk3Qm8Zt2Lp9Wx4Rv7Nc');
});

test('cartelle: candidati multipli richiedono ispezione byte, i temporanei Word non contano', () => {
  const lista = cartelle([f('a/NOTE.md'), f('b/uno.docx'), f('b/due.pdf'), f('c/~$tmp.docx'), f('c/vero.docx')], ORA);
  const per = Object.fromEntries(lista.map((c) => [c.nome, c.stato]));
  assert.deepEqual(per, { a: 'senza-documento', b: 'pronta', c: 'pronta' });
});

test('cartelle: i file che scriviamo noi non rimettono la cartella in caricamento ne cambiano impronta', () => {
  const prima = cartelle([f('x/doc.docx')], ORA)[0];
  const dopo = cartelle([f('x/doc.docx'), f('x/BLOCCATO.md', adesso),
    f('x/modulo-revisione.run-AI1-0123456789ab.pdf', adesso)], ORA)[0];
  assert.deepEqual(dopo.documenti, ['doc.docx']);
  assert.deepEqual(cartelle([f('x/documento.pdf')], ORA)[0].documenti, ['documento.pdf']);
  assert.equal(dopo.stato, 'pronta');
  assert.equal(dopo.impronta, prima.impronta);
  assert.equal(cartelle([f('x/doc.docx', adesso)], ORA)[0].stato, 'in-caricamento');
});

test('prossima: la piu vecchia non segnalata, una cartella bloccata non ferma le altre', () => {
  const vecchia = new Date(ORA - 3 * PRONTA_DOPO_MS).toISOString();
  const lista = cartelle([f('rotta/a.docx', vecchia), f('rotta/b.docx', vecchia), f('buona/doc.docx')], ORA);
  assert.equal(prossima(lista).nome, 'rotta');
  assert.equal(prossima(lista, new Set([lista[0].impronta])).nome, 'buona');
  assert.equal(prossima(lista, new Set(lista.map((c) => c.impronta))), null);
});

test('solo la vecchia diagnosi senza-documento su un nuovo candidato viene riesaminata', () => {
  const lista = cartelle([f('a/documento'), f('b/documento'), f('c/documento'), f('d/documento'), f('e/NOTE.md')], ORA);
  const segnalate = Object.fromEntries(lista.map(c => [c.impronta, { cartella: c.nome,
    titolo: c.nome === 'b' ? 'location ID' : c.nome === 'c' ? 'slug occupato' : 'nessun documento',
    ...(c.nome === 'd' ? { discoveryVersion: 2 } : {}) }]));
  const held = impronteSegnalate(segnalate, () => '', ORA, lista);
  assert.equal(held.has(lista.find(c => c.nome === 'a').impronta), false);
  for (const name of ['b', 'c', 'd', 'e']) assert.equal(held.has(lista.find(c => c.nome === name).impronta), true);
  assert.equal(prossima(lista, held).nome, 'a');
});

test('NON_PROCESSARE.md esclude una cartella anche quando cambia la configurazione', () => {
  const lista = cartelle([
    f('acme-sailing-DNfS6ibVs5vD90O8buRG/documento.docx'),
    f('acme-sailing-DNfS6ibVs5vD90O8buRG/NON_PROCESSARE.md', adesso),
    f('sunrise-energy/documento.docx'),
  ], ORA);
  const esclusa = lista.find((c) => c.nome.startsWith('acme-sailing-'));
  assert.equal(esclusa.stato, 'esclusa');
  assert.equal(prossima(lista).nome, 'sunrise-energy');
  assert.equal(prossima(lista, new Set()).nome, 'sunrise-energy');
});

const DELIVERY = `# Consegna — X · RUN AI1

## Stato: 3/3 conformi al piano e validi per GHL

testo

## Workflow

| # | nome |
|---|---|
| 1 | [AI1] uno |

## Da fare a mano (1)

1. mittente
`;

const impronta = (c) => c.repeat(64);

test('segnalate: a block without a client holds, a block with a client holds while its config holds', () => {
  const config = (cliente) => `config-${cliente.slug}`;
  const impronte = impronteSegnalate({
    [impronta('a')]: { cartella: 'A' },
    [`${impronta('b')}:config-b`]: { cartella: 'B', cliente: { slug: 'b' } },
    [`${impronta('c')}:config-vecchia`]: { cartella: 'C', cliente: { slug: 'c' } },
  }, config);
  assert.deepEqual([...impronte].sort(), [impronta('a'), impronta('b')]);
});

test('segnalate: a block keyed by the folder fingerprint carries its client config in the value', () => {
  const config = (cliente) => `config-${cliente.slug}`;
  const impronte = impronteSegnalate({
    [impronta('d')]: { cartella: 'D', cliente: { slug: 'd' }, config: 'config-d' },
    [impronta('e')]: { cartella: 'E', cliente: { slug: 'e' }, config: 'config-vecchia' },
  }, config);
  assert.deepEqual([...impronte], [impronta('d')]);
});

test('testi: stato pulito solo con N/N uguale agli attesi', () => {
  const riga = rigaStato(DELIVERY);
  assert.equal(statoPulito(riga, 3), true);
  assert.equal(statoPulito(riga, 4), false);
  assert.equal(statoPulito('## Stato: 2/3 conformi, 1 da sistemare', 3), false);
  assert.equal(statoPulito('## Stato: 3/3 conformi al piano, ma la verifica visuale non passa', 3), false);
});

test('testi: la sezione Workflow si chiude alla sezione dopo, qualunque sia', () => {
  assert.equal(sezione(DELIVERY, 'Workflow').split('\n').pop(), '| 1 | [AI1] uno |');
  assert.match(sezione(DELIVERY, 'Da fare a mano'), /mittente/);
});

test('testi: consulente dalla copertina, senza residui dei campi Word', () => {
  assert.equal(consulente('# Titolo\n**Consulente strategico:** DOCPROPERTY "consulente" Giulia D’Amico\n'), 'Giulia D’Amico');
  assert.equal(consulente('niente'), null);
});

