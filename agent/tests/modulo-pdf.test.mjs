import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from 'pdf-lib';
import { generaModuloPdf } from '../src/turno/modulo-pdf.mjs';

const input = { cliente: 'Accademia Èlia – 東京', run: 'AI1', reviewFileId: 'drive-test_A1' };

test('la scheda A4 collega il referto corretto ed è riproducibile per lo stesso cliente e run', async () => {
  const bytes = await generaModuloPdf(input);
  assert.deepEqual(bytes, await generaModuloPdf(input));
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getTitle(), 'Revisione della consegna · Accademia Èlia – 東京 · AI1');
  assert.equal(pdf.getPageCount(), 1);
  const page = pdf.getPages()[0];
  assert.deepEqual(page.getSize(), { width: 595.28, height: 841.89 });
  const annotazioni = page.node.Annots().asArray().map(ref => pdf.context.lookup(ref));
  const link = annotazioni.filter(annot => annot.get(PDFName.of('Subtype')).toString() === '/Link');
  assert.equal(link.length, 1);
  const azione = link[0].lookup(PDFName.of('A'));
  assert.equal(azione.get(PDFName.of('URI')).decodeText(), 'https://drive.google.com/file/d/drive-test_A1/view');
});

test('un revisore può compilare, salvare e riaprire tutti i campi, comprese le note multilinea', async () => {
  const pdf = await PDFDocument.load(await generaModuloPdf(input));
  const form = pdf.getForm();
  const risorse = form.acroForm.dict.lookup(PDFName.of('DR')).lookup(PDFName.of('Font'));
  assert.equal(risorse.lookup(PDFName.of('Helvetica')).get(PDFName.of('BaseFont')).toString(), '/Helvetica');
  const risposte = {
    revisore: 'Maria Nicolò', data: '22/11/2026', riferimento: '02.1 · Ingresso',
    note: 'Verificato il trigger.\nControllato il ramo senza risposta.',
    correzioni: 'Confermare la scadenza di giovedì.',
  };
  assert.deepEqual(form.getFields().map(f => f.getName()).sort(), [...Object.keys(risposte), 'esito'].sort());
  assert.deepEqual(form.getDropdown('esito').getSelected(), []);
  assert.ok(form.getTextField('note').isMultiline());
  assert.ok(form.getTextField('correzioni').isMultiline());
  for (const [nome, valore] of Object.entries(risposte)) form.getTextField(nome).setText(valore);
  form.getDropdown('esito').select('Correzioni richieste');
  const salvato = await PDFDocument.load(await pdf.save());
  const riaperto = salvato.getForm();
  for (const [nome, valore] of Object.entries(risposte)) assert.equal(riaperto.getTextField(nome).getText(), valore);
  assert.deepEqual(riaperto.getDropdown('esito').getSelected(), ['Correzioni richieste']);
  for (const field of riaperto.getFields()) {
    const widgets = field.acroField.getWidgets();
    assert.equal(widgets.length, 1);
    assert.ok(widgets[0].getAppearances().normal.getContentsSize() > 0);
  }
});

test('audit del modulo consegnato accetta una compilazione e rileva cancellazione, sostituzione o duplicato', async t => {
  const { consegnaModulo, verificaModuloConsegnato } = await import('../src/turno/consegna-modulo.mjs');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'modulo-revisione-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const turno = { ...input, fasi: { consegna: { sha256: 'report-digest' } } };
  const files = [];
  let contents;
  const rclone = ([op, src, dest]) => {
    if (op === 'lsjson') return JSON.stringify(files);
    if (op === 'cat') return contents;
    assert.equal(op, 'copyto');
    contents = readFileSync(src);
    files.push({ Name: dest.split('/').pop(), ID: 'pdf-drive' });
  };
  assert.equal(verificaModuloConsegnato(turno, files), null);
  const modulo = await consegnaModulo({ t: turno, dir, cartella: 'fixture/', rclone, chiaveConsegna: 'fixture' });
  turno.fasi.consegna.moduloRevisione = modulo.nome;
  contents = Buffer.from('campi compilati');
  assert.equal(verificaModuloConsegnato(turno, files), true);
  assert.equal(verificaModuloConsegnato(turno, []), false);
  assert.equal(verificaModuloConsegnato(turno, [{ ...files[0], ID: 'sostituito' }]), false);
  assert.equal(verificaModuloConsegnato(turno, [files[0], files[0]]), false);
});
