import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { prenotaGenerazione, fermaRegistro, generazioniResidue, capVoce, registroLane } from '../src/askai/budget.mjs';

const path = '/workflow/L/v3/ai/message';
const answer = '{"state":{"authoringControl":{"mode":"answer"}}}';
const dirTmp = t => { const d = mkdtempSync(join(tmpdir(), 'askai-giorno-')); t.after(() => rmSync(d, { recursive: true, force: true })); return join(d, 'registro'); };

test('la prova di quota conta a parte e senza tetto, e solo su una location con probeAllowed', t => {
  const root = mkdtempSync(join(tmpdir(), 'askai-lane-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({
    TESTLOC0000000000001: { client: 'test-location', allowWrite: true, probeAllowed: true },
    LOC00000000000000010: { client: 'harbor-sofas', allowWrite: true },
  }));
  const clienti = registroLane({ root, client: 'harbor-sofas', locationId: 'LOC00000000000000010' });
  assert.deepEqual(clienti, { dir: join(root, 'artifacts/askai-generazioni/LOC00000000000000010'), tetto: 48 });
  const prova = registroLane({ root, client: 'test-location', locationId: 'TESTLOC0000000000001', prova: true });
  assert.notEqual(prova.dir, clienti.dir, 'la prova non consuma il registro dei clienti');
  assert.equal(prova.tetto, Infinity);
  assert.throws(() => registroLane({ root, client: 'harbor-sofas', locationId: 'LOC00000000000000010', prova: true }), /PROBE BLOCCATO/);
  const now = 1_800_000_000_000;
  for (let i = 0; i < 60; i++) prenotaGenerazione(prova.dir, { path, body: answer, tetto: prova.tetto, now });
  assert.equal(generazioniResidue(clienti.dir, { tetto: clienti.tetto, now }), 48);
});

// 27/10/2026: con test-location oltre quota, harbor-sofas ha generato. Una location piena
// non ferma le altre, e uno stop per rate limit vero resta sulla sua location.
test('un registro per location: una location piena o fermata non tocca le altre', t => {
  const root = mkdtempSync(join(tmpdir(), 'askai-loc-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = 1_800_000_000_000;
  const bakery = registroLane({ root, client: 'oak-street-bakery', locationId: 'LocBakery0000001' });
  const effe = registroLane({ root, client: 'harbor-sofas', locationId: 'LocEffe000000000001' });
  for (let i = 0; i < 48; i++) prenotaGenerazione(bakery.dir, { path, body: answer, tetto: bakery.tetto, now });
  assert.equal(generazioniResidue(bakery.dir, { tetto: bakery.tetto, now }), 0);
  assert.equal(generazioniResidue(effe.dir, { tetto: effe.tetto, now }), 48);
  fermaRegistro(bakery.dir, { motivo: 'Rate limit reached', fino: new Date(now + 3600_000).toISOString(), now });
  assert.equal(prenotaGenerazione(effe.dir, { path, body: answer, tetto: effe.tetto, now }).usate, 1);
  assert.throws(() => registroLane({ root, client: 'x', locationId: '../altro' }), /location non valida/);
  assert.throws(() => registroLane({ root, client: 'x' }), /location non valida/);
});

test('il tetto giornaliero conta answer e resume, non inspect, e rifiuta oltre', t => {
  const dir = dirTmp(t);
  const now = 1_800_000_000_000;
  assert.equal(prenotaGenerazione(dir, { path, body: '{"state":{"authoringControl":{"mode":"inspect"}}}', tetto: 3, now }).generativa, false);
  for (let i = 0; i < 3; i++) prenotaGenerazione(dir, { path, body: answer, tetto: 3, now });
  assert.throws(() => prenotaGenerazione(dir, { path, body: '{"trigger":"submit-message"}', tetto: 3, now }), /3 generazioni nelle ultime 24 ore/);
  assert.equal(readdirSync(dir).length, 3);
  assert.equal(generazioniResidue(dir, { tetto: 3, now }), 0);
});

test('finestra mobile: una generazione di 24 ore e un secondo fa non conta', t => {
  const dir = dirTmp(t);
  const now = 1_800_000_000_000;
  prenotaGenerazione(dir, { path, body: answer, tetto: 1, now: now - 24 * 3600_000 - 1000 });
  assert.equal(prenotaGenerazione(dir, { path, body: answer, tetto: 1, now }).usate, 1);
});

test('fermaRegistro blocca ogni prenotazione fino all ora indicata', t => {
  const dir = dirTmp(t);
  const now = 1_800_000_000_000;
  fermaRegistro(dir, { motivo: 'Rate limit reached', fino: new Date(now + 60_000).toISOString(), now });
  assert.throws(() => prenotaGenerazione(dir, { path, body: answer, now }), /fermo fino/);
  assert.equal(generazioniResidue(dir, { now }), 0);
  assert.equal(prenotaGenerazione(dir, { path, body: answer, now: now + 61_000 }).generativa, true);
});

test('quattro processi che prenotano insieme non superano mai il tetto', async t => {
  const dir = dirTmp(t);
  mkdirSync(dir, { recursive: true });
  const modulo = new URL('../src/askai/budget.mjs', import.meta.url).href;
  const codice = `import { prenotaGenerazione } from ${JSON.stringify(modulo)};
    let ok = 0; for (let i = 0; i < 20; i++) { try { prenotaGenerazione(${JSON.stringify(dir)}, { path: ${JSON.stringify(path)}, body: ${JSON.stringify(answer)}, tetto: 30 }); ok++; } catch {} }
    console.log(ok);`;
  const figli = Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', codice], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; c.stdout.on('data', d => { out += d; });
    c.on('error', reject); c.on('close', () => resolve(Number(out.trim())));
  }));
  const riusciti = (await Promise.all(figli)).reduce((a, b) => a + b, 0);
  const file = readdirSync(dir).filter(n => n.startsWith('g-')).length;
  assert.equal(file, riusciti);
  assert.ok(file <= 30, `${file} prenotazioni oltre il tetto di 30`);
  assert.ok(file >= 20, `${file} prenotazioni: il registro rifiuta troppo`);
});

test('tetto per voce: quota equa fino a 6, e sotto MIN_VOCE di residuo la voce non si apre', () => {
  assert.equal(capVoce({ residue: 48, vociRimaste: 4 }), 6);
  assert.equal(capVoce({ residue: 10, vociRimaste: 4 }), 2);
  assert.equal(capVoce({ residue: 7, vociRimaste: 4 }), 2, 'residuo scarso: si servono tre voci su quattro, non zero voci su quattro');
  assert.equal(capVoce({ residue: 1, vociRimaste: 4 }), 0);
});
