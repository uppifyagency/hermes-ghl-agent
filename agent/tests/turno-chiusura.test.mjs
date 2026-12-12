import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertRunLegata, chiudiRun, fonteDopoConsegna, runChiusa } from '../src/turno/chiusura.mjs';
import { classificaFonte } from '../src/intake/document-identity.mjs';
import { RipresaRifiutata, assertHumanSpecCorrection } from '../src/turno/runtime.mjs';
import { clientView, codiceAttesa, recoveryAction, runInProgress } from '../src/turno/lifecycle.mjs';
import { azioneChiusura } from '../src/turno/chiuso.mjs';
import { uscitaDovuta } from '../src/turno/attese.mjs';
import { beginIntakeRun } from '../src/turno/run-start.mjs';
import { beginAuthorAttempt } from '../src/turno/author-recovery.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const AT = '2026-11-13T10:00:00.000Z';
const ORA = 60 * 60_000;
const base = { slug: 'fixture', run: 'AI1', intake: { locationId: 'aBcDeFgHiJkLmNoPqRsT', sourceSha256: 's', markdownSha256: 'm' },
  drive: { cartella: 'Cliente - aBcDeFgHiJkLmNoPqRsT', originale: 'documento.txt', impronta: 'i', id: 'F02' },
  fasi: { intake: {}, drive02: { status: 'moved_verified' } } };
const chiusura = { motivo: 'fonte_cambiata', at: AT, da: 'tick-1', stato: 'blocked', crm: 'nessuna_scrittura', fonteNuova: { sourceSha256: 's2', markdownSha256: 'm2' } };

// Ogni ramo di recoveryAction su una run aperta: chiusa, nessuno torna candidato.
const APERTE = {
  autore: { ...base },
  'autore fallito': { ...base, author: { status: 'failed', attempts: 4 } },
  'spec scritto': { ...base, fasi: { ...base.fasi, spec: {} } },
  'spec approvato': { ...base, author: { status: 'approved' } },
  'apply parziale': { ...base, fasi: { ...base.fasi, apply: { exit: 1 } }, recovery: { attempts: 3, lastAttemptAt: AT } },
  'implementazione richiesta': { ...base, worker: { implementationRequested: true } },
  'handoff superato': { ...base, humanHandoff: { status: 'superseded' } },
  'fonte cambiata': { ...base, fasi: { ...base.fasi, apply: {} }, recovery: { attempts: 1, sourceChanged: true } },
};

for (const [nome, aperta] of Object.entries(APERTE)) test(`una run chiusa in fase "${nome}" non torna mai candidata`, () => {
  const t = structuredClone(aperta);
  assert.notEqual(recoveryAction(t) ?? azioneChiusura(t, { root: resolve('.') }).action, null, 'prima della chiusura e\' candidata');
  chiudiRun(t, chiusura);
  assert.equal(runChiusa(t), true);
  assert.equal(recoveryAction(t), null);
  assert.deepEqual(azioneChiusura(t, { root: resolve('.') }), { action: null, errori: [] });
  assert.equal(runInProgress(t), false, 'l\'intake non la vede come run aperta');
  assert.equal(codiceAttesa(t), 'rientro_in_attesa');
  const vista = clientView(t);
  assert.deepEqual(vista.chiusura, { motivo: 'fonte_cambiata', at: AT });
  assert.equal(vista.block, 'run AI1 chiusa: fonte_cambiata');
  assert.equal(vista.nextRetryAt, null);
  assert.throws(() => beginAuthorAttempt(structuredClone(t), { at: AT, maxTurns: 1, timeBudgetSeconds: 1 }), /ripresa rifiutata/);
});

test('chiudiRun scrive la chiusura e l\'attesa di rientro, e lascia fasi, autore e recovery all\'archivio', () => {
  const t = structuredClone({ ...APERTE['apply parziale'], esito: { errore: 'x' }, author: { status: 'approved' }, attesa: { codice: 'recovery_retry', dal: AT } });
  const prima = structuredClone(t);
  chiudiRun(t, chiusura);
  assert.deepEqual(t.chiusura, { motivo: 'fonte_cambiata', at: AT, da: 'tick-1', run: 'AI1', stato: 'blocked (recovery_retry)', crm: 'nessuna_scrittura',
    fonteVecchia: { sourceSha256: 's', markdownSha256: 'm' }, fonteNuova: { sourceSha256: 's2', markdownSha256: 'm2' },
    cartella: { id: 'F02', nome02: base.drive.cartella, nome01: base.drive.cartella, nomeArchivio: `${base.drive.cartella} [chiusa AI1]` } });
  assert.deepEqual(t.attesa, { codice: 'rientro_in_attesa', dal: AT, scadenzaAt: new Date(Date.parse(AT) + 2 * ORA).toISOString(), esito: null });
  assert.equal('esito' in t, false);
  assert.deepEqual([t.fasi, t.author, t.recovery], [prima.fasi, prima.author, prima.recovery]);
  assert.equal(uscitaDovuta(t, Date.parse(AT) + 2 * ORA).uscita, 'avviso');
});

test('una run AI-bis chiusa torna in 01 col nome richiesto, non con quello di 02', () => {
  const t = structuredClone({ ...base, run: 'AI-bis', drive: { ...base.drive, cartella: 'Cliente [AI-bis]' }, redo: { requestedFolder: 'Cliente' } });
  chiudiRun(t, chiusura);
  assert.deepEqual(t.chiusura.cartella, { id: 'F02', nome02: 'Cliente [AI-bis]', nome01: 'Cliente', nomeArchivio: 'Cliente [AI-bis] [chiusa AI-bis]' });
});

test('chiudiRun due volte e\' idempotente: la seconda non cambia un byte', () => {
  const t = structuredClone(base);
  chiudiRun(t, chiusura);
  const dopo = JSON.stringify(t);
  chiudiRun(t, { ...chiusura, motivo: 'scartata', at: '2026-11-14T00:00:00.000Z', fonteNuova: null });
  assert.equal(JSON.stringify(t), dopo);
});

test('chiudiRun rifiuta una run gia\' chiusa dalla consegna e un motivo sconosciuto', () => {
  for (const stato of ['completed', 'delivered_partial']) {
    const t = structuredClone(base);
    assert.throws(() => chiudiRun(t, { ...chiusura, stato }), /chiusa dalla consegna/);
    assert.equal(runChiusa(t), false);
  }
  assert.throws(() => chiudiRun(structuredClone(base), { ...chiusura, motivo: 'boh' }), /motivo di chiusura sconosciuto/);
});

test('chiudiRun vuole la fonte nuova per una fonte cambiata, la nota e nessuna fonte per una scartata, e toglie sourceChanged', () => {
  for (const motivo of ['fonte_cambiata', 'richiesta_nuova_in_01']) {
    assert.throws(() => chiudiRun(structuredClone(base), { ...chiusura, motivo, fonteNuova: null }), /senza la fonte nuova/);
  }
  const scartata = { ...chiusura, motivo: 'scartata', fonteNuova: null, nota: 'mancano le pipeline' };
  assert.throws(() => chiudiRun(structuredClone(base), { ...scartata, nota: undefined }), /vuole la nota/);
  assert.throws(() => chiudiRun(structuredClone(base), { ...scartata, fonteNuova: chiusura.fonteNuova }), /nessuna fonte nuova/);
  assert.equal(chiudiRun(structuredClone(base), scartata).chiusura.nota, 'mancano le pipeline');
  const vista = chiudiRun(structuredClone(APERTE['fonte cambiata']), chiusura);
  assert.deepEqual(vista.recovery, { attempts: 1 });
});

test('l\'intake con un checkpoint chiuso archivia la run in run-history e alloca AI-bis', t => {
  mkdirSync(resolve('artifacts'), { recursive: true });
  const root = mkdtempSync(join(resolve('artifacts'), '_chiusura-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['specs', 'client-docs/fixture', 'artifacts/fixture']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'specs/fixture.run-AI1.json'), 'spec non approvato');
  const previous = chiudiRun(structuredClone(APERTE['spec scritto']), chiusura);
  writeFileSync(join(root, 'artifacts/fixture/turno.json'), JSON.stringify(previous));
  const receipt = { locationId: base.intake.locationId, remoteFolder: base.drive.cartella, markdownSha256: 'm2' };
  const start = beginIntakeRun({ root, client: 'fixture', previous, receipt, folderId: 'F02', fingerprint: 'nuova' });
  assert.equal(start.run, 'AI-bis');
  assert.equal(start.previousRun, 'AI1');
  assert.equal(start.remoteFolder, `${base.drive.cartella} [AI-bis]`);
  const archiviato = join(root, 'artifacts/fixture/run-history/AI1/root/artifacts/fixture/turno.json');
  assert.equal(JSON.parse(readFileSync(archiviato, 'utf8')).chiusura.motivo, 'fonte_cambiata');
  assert.equal(existsSync(join(root, 'artifacts/fixture/run-history/AI1/root/specs/fixture.run-AI1.json')), true);
});

test('classificaFonte: uguale, diversa, conversione, e null senza prova', () => {
  const testo = '# Cliente\n\nLocation ID: aBcDeFgHiJkLmNoPqRsT\n';
  const intake = { sourceSha256: sha(testo), markdownSha256: sha(testo) };
  const fileName = 'documento.txt';
  assert.deepEqual(classificaFonte({ bytes: Buffer.from(testo), fileName, intake }), { esito: 'uguale' });
  const nuovo = testo + '\nRequisito nuovo.\n';
  assert.deepEqual(classificaFonte({ bytes: Buffer.from(nuovo), fileName, intake }), { esito: 'diversa', sourceSha256: sha(nuovo), markdownSha256: sha(nuovo) });
  assert.deepEqual(classificaFonte({ bytes: Buffer.from(testo), fileName, intake: { ...intake, markdownSha256: sha('convertito da un parser vecchio') } }),
    { esito: 'conversione', markdownSha256: sha(testo) }, 'stessi byte, markdown diverso: e\' cambiato il convertitore');
  assert.equal(classificaFonte({ bytes: Buffer.alloc(0), fileName, intake }), null, 'documento vuoto: nessuna prova');
  assert.equal(classificaFonte({ bytes: Buffer.from([0, 1, 2, 3, 0xff, 0xfe, 0]), fileName: 'documento.bin', intake }), null, 'parser fallito: nessuna prova');
});

test('assertRunLegata rifiuta una run chiusa e una fonte diversa, e lascia passare uguale, conversione e nessuna prova', () => {
  const chiusa = chiudiRun(structuredClone(base), chiusura);
  assert.throws(() => assertRunLegata(chiusa, { esito: 'uguale' }), e => e instanceof RipresaRifiutata && /run AI1 chiusa .*fonte_cambiata/.test(e.message));
  assert.throws(() => assertRunLegata(structuredClone(base), { esito: 'diversa', sourceSha256: 's2', markdownSha256: 'm2' }), e => e instanceof RipresaRifiutata && /fonte Drive cambiata/.test(e.message));
  assert.throws(() => assertRunLegata({ ...structuredClone(base), recovery: { sourceChanged: true } }, null), /fonte Drive cambiata/, 'gia\' vista dal tick ma non ancora chiusa');
  for (const fonte of [{ esito: 'uguale' }, { esito: 'conversione', markdownSha256: 'm3' }, null]) assert.doesNotThrow(() => assertRunLegata(structuredClone(base), fonte));
});

test('--review-correction rifiuta una run chiusa o una fonte diversa prima di ogni altro controllo', () => {
  const turno = { ...structuredClone(base), author: { status: 'failed', feedback: { kind: 'semantic-review' } } };
  const correzione = { root: '/nessuna-radice', by: 'Sam', reason: 'motivo abbastanza lungo' };
  assert.throws(() => assertHumanSpecCorrection({ ...correzione, turno: chiudiRun(structuredClone(turno), chiusura) }), /run AI1 chiusa/);
  assert.throws(() => assertHumanSpecCorrection({ ...correzione, turno, fonte: { esito: 'diversa', sourceSha256: 's2', markdownSha256: 'm2' } }), /fonte Drive cambiata/);
});

test('righe F e G: fonteDopoConsegna scrive una volta per versione, apre un\'attesa nuova per una versione nuova e si toglie con la fonte uguale', () => {
  const t = { ...structuredClone(base), attesa: { codice: 'qualcosa', dal: AT, esito: { uscita: 'avviso' } } };
  const v1 = { esito: 'diversa', sourceSha256: 's2', markdownSha256: 'm2' };
  assert.equal(fonteDopoConsegna(t, v1, { at: AT, prova: { files: [1] } }), true);
  assert.deepEqual(t.fonteDopoConsegna, { markdownSha256: 'm2', at: AT, prova: { files: [1] } });
  assert.equal(t.attesa, undefined, 'una versione nuova toglie l\'attesa: la prossima osservazione ne apre una con il suo avviso');
  t.attesa = { codice: 'fonte_dopo_consegna', dal: AT, esito: { uscita: 'avviso' } };
  assert.equal(fonteDopoConsegna(t, v1, { at: '2026-11-14T00:00:00.000Z' }), false, 'la stessa versione non riscrive niente');
  assert.equal(fonteDopoConsegna(t, v1, { at: '2026-11-14T00:00:00.000Z', prova: { files: [2] } }), true, 'la stessa versione ricaricata aggiorna solo la prova');
  assert.deepEqual([t.fonteDopoConsegna.at, t.fonteDopoConsegna.prova, t.attesa.codice], [AT, { files: [2] }, 'fonte_dopo_consegna']);
  assert.equal(fonteDopoConsegna(t, { ...v1, markdownSha256: 'm3' }, { at: '2026-11-15T00:00:00.000Z' }), true);
  assert.deepEqual([t.fonteDopoConsegna.markdownSha256, t.fonteDopoConsegna.at, t.attesa], ['m3', '2026-11-15T00:00:00.000Z', undefined]);
  assert.equal(fonteDopoConsegna(t, { esito: 'conversione', markdownSha256: 'm4' }, { at: AT }), true, 'gli stessi byte della consegna la tolgono');
  assert.equal('fonteDopoConsegna' in t, false);
  assert.equal(fonteDopoConsegna(t, { esito: 'uguale' }, { at: AT }), false);
});

test('chiudiRun rifiuta una run osservata in 03-fatto: quella cartella non si chiude mai', () => {
  assert.throws(() => chiudiRun(structuredClone(base), { ...chiusura, stage: '03-fatto' }), /03-fatto/);
  assert.throws(() => chiudiRun({ ...structuredClone(base), observedDriveStage: '03-fatto' }, chiusura), /03-fatto/);
  assert.equal(runChiusa(chiudiRun(structuredClone(base), { ...chiusura, stage: '02-in-corso' })), true);
});
