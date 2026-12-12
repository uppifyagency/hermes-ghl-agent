import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fonteSuDrive, restituisciCartellaChiusa } from '../src/intake/drive-transition.mjs';

const NOME = 'Cliente - aBcDeFgHiJkLmNoPqRsT';
const chiusura = (cartella = {}) => ({ cartella: { id: 'F02', nome02: NOME, nome01: NOME, nomeArchivio: `${NOME} [chiusa AI1]`, ...cartella } });

/** Un Drive in memoria con i soli comandi che la restituzione usa. */
function drive(stages) {
  const comandi = [];
  const parse = remote => {
    const [stage, folder, ...file] = remote.slice('fonte:'.length).replace(/\/$/, '').split('/');
    return { stage, folder, file: file.join('/') };
  };
  const run = args => {
    comandi.push(args);
    const p = parse(args[1]);
    const cartella = (stages[p.stage] ?? []).find(f => f.Name === p.folder);
    if (args[0] === 'lsjson') return JSON.stringify((stages[p.stage] ?? []).map(({ Name, ID }) => ({ Name, ID, IsDir: true })));
    if (args[0] === 'deletefile') {
      if (!cartella?.files.includes(p.file)) throw new Error('file assente');
      cartella.files = cartella.files.filter(name => name !== p.file);
      return '';
    }
    if (args[0] === 'move') {
      const to = parse(args[2]);
      if ((stages[to.stage] ?? []).some(f => f.Name === to.folder)) throw new Error('collisione');
      stages[p.stage] = stages[p.stage].filter(f => f !== cartella);
      cartella.Name = to.folder;
      (stages[to.stage] ??= []).push(cartella);
      return '';
    }
    throw new Error(`comando inatteso ${args[0]}`);
  };
  return { stages, run, comandi, nomi: stage => (stages[stage] ?? []).map(f => `${f.Name}#${f.ID}`) };
}

test('la cartella di una run chiusa torna in 01 col nome di richiesta, senza il BLOCCATO.md della run', () => {
  const d = drive({ '01-da-implementare': [], '02-in-corso': [{ Name: `${NOME} [AI-bis]`, ID: 'F02', files: ['documento.txt', 'BLOCCATO.md'] }] });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura({ nome02: `${NOME} [AI-bis]`, nomeArchivio: `${NOME} [AI-bis] [chiusa AI-bis]` }), run: d.run }), { dove: 'spostata' });
  assert.deepEqual(d.nomi('01-da-implementare'), [`${NOME}#F02`]);
  assert.deepEqual(d.stages['01-da-implementare'][0].files, ['documento.txt']);
  assert.equal(d.comandi.some(args => args[0] === 'cat'), false, 'il documento non si rilegge');
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura(), run: d.run }), { dove: 'in_01' }, 'ripetere non sposta di nuovo');
});

test('una cartella rinominata a mano in 02 si ritrova per ID Drive (F3)', () => {
  const d = drive({ '01-da-implementare': [], '02-in-corso': [{ Name: `${NOME} (in lavorazione)`, ID: 'F02', files: ['documento.txt'] }, { Name: NOME, ID: 'ALTRA', files: [] }] });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura(), run: d.run }), { dove: 'spostata' });
  assert.deepEqual(d.nomi('01-da-implementare'), [`${NOME}#F02`]);
  assert.deepEqual(d.nomi('02-in-corso'), [`${NOME}#ALTRA`], 'l\'omonima con un altro ID resta dov\'e\'');
});

test('con una cartella omonima gia\' in 01 la vecchia resta in 02 col nome d\'archivio, e non si unisce niente (F1)', () => {
  const d = drive({ '01-da-implementare': [{ Name: NOME, ID: 'NUOVA', files: ['documento.txt'] }], '02-in-corso': [{ Name: NOME, ID: 'F02', files: ['documento.txt'] }] });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura(), run: d.run }), { dove: 'accantonata' });
  assert.deepEqual(d.nomi('01-da-implementare'), [`${NOME}#NUOVA`]);
  assert.deepEqual(d.nomi('02-in-corso'), [`${NOME} [chiusa AI1]#F02`]);
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura(), run: d.run }), { dove: 'archiviata' });
});

test('una cartella sparita da 01 e da 02 e\' assente, e il nome d\'archivio occupato da un\'altra cartella ferma', () => {
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: chiusura(), run: drive({ '01-da-implementare': [{ Name: NOME, ID: 'ALTRA' }], '02-in-corso': [] }).run }), { dove: 'assente' });
  const d = drive({ '01-da-implementare': [{ Name: NOME, ID: 'NUOVA', files: [] }],
    '02-in-corso': [{ Name: NOME, ID: 'F02', files: [] }, { Name: `${NOME} [chiusa AI1]`, ID: 'ALTRA', files: [] }] });
  assert.throws(() => restituisciCartellaChiusa({ chiusura: chiusura(), run: d.run }), /Nome d'archivio gia' occupato/);
  assert.deepEqual(d.nomi('02-in-corso'), [`${NOME}#F02`, `${NOME} [chiusa AI1]#ALTRA`]);
});

test('senza ID nel checkpoint cerca per nome, e due omonime in 02 fermano invece di scegliere', () => {
  const senzaId = chiusura({ id: null });
  const d = drive({ '01-da-implementare': [], '02-in-corso': [{ Name: NOME, ID: 'X', files: [] }] });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: senzaId, run: d.run }), { dove: 'spostata' });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: senzaId, run: d.run }), { dove: 'in_01' });
  const doppie = drive({ '01-da-implementare': [], '02-in-corso': [{ Name: NOME, ID: 'X', files: [] }, { Name: NOME, ID: 'Y', files: [] }] });
  assert.throws(() => restituisciCartellaChiusa({ chiusura: senzaId, run: doppie.run }), /ambigua/);
});

test('riga H: una run chiusa da una richiesta nuova in 01 resta in 02 col nome d\'archivio anche se la nuova ha un altro nome', () => {
  const d = drive({ '01-da-implementare': [{ Name: `${NOME} v2`, ID: 'NUOVA', files: ['documento.txt'] }], '02-in-corso': [{ Name: NOME, ID: 'F02', files: ['documento.txt'] }] });
  assert.deepEqual(restituisciCartellaChiusa({ chiusura: { ...chiusura(), motivo: 'richiesta_nuova_in_01' }, run: d.run }), { dove: 'accantonata' });
  assert.deepEqual(d.nomi('01-da-implementare'), [`${NOME} v2#NUOVA`], 'il documento vecchio non torna in 01, dove riaprirebbe la run nuova');
  assert.deepEqual(d.nomi('02-in-corso'), [`${NOME} [chiusa AI1]#F02`]);
});

test('fonteSuDrive classifica l\'originale nello stage del checkpoint, e senza prova restituisce null', () => {
  const testo = '# Cliente\n\nLocation ID: aBcDeFgHiJkLmNoPqRsT\n';
  const sha = value => createHash('sha256').update(value).digest('hex');
  const t = { slug: 'c', drive: { cartella: NOME, originale: 'documento.txt' }, intake: { sourceSha256: sha(testo), markdownSha256: sha(testo) }, observedDriveStage: '03-fatto' };
  const letti = [];
  const run = bytes => args => { letti.push(args); return Buffer.from(bytes); };
  assert.deepEqual(fonteSuDrive(t, { run: run(testo) }), { esito: 'uguale' });
  assert.deepEqual(letti.at(-1), ['cat', `fonte:03-fatto/${NOME}/documento.txt`]);
  assert.equal(fonteSuDrive(t, { run: run(testo + 'altro\n') }).esito, 'diversa');
  assert.equal(fonteSuDrive(t, { run: () => { throw new Error('Error 500'); } }), null, 'Drive che non risponde non prova niente');
  assert.equal(fonteSuDrive({ slug: 'c', intake: t.intake }, { run: () => { throw new Error('non deve leggere'); } }), null, 'un checkpoint senza cartella non legge Drive');
});
