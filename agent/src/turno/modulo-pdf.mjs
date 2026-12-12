import { PDFDocument, PDFName, PDFString, PageSizes, StandardFonts, rgb } from 'pdf-lib';

const inchiostro = rgb(0.085, 0.15, 0.19);
const secondario = rgb(0.28, 0.34, 0.38);
const accento = rgb(0.01, 0.34, 0.34);
const bordo = rgb(0.59, 0.67, 0.69);
const sfondo = rgb(0.975, 0.986, 0.987);

// Helvetica copre WinAnsi. Manteniamo il nome integrale nei metadati anche se sul foglio
// un carattere richiede traslitterazione o un nome molto lungo richiede abbreviazione.
function rigaStampabile(valore, font, size, larghezza) {
  const supportati = new Set(font.getCharacterSet());
  const visibile = [...String(valore).normalize('NFC').replace(/\s+/gu, ' ').trim()].map(c => {
    if (supportati.has(c.codePointAt(0))) return c;
    const base = c.normalize('NFKD').replace(/\p{Mark}/gu, '');
    return base && [...base].every(b => supportati.has(b.codePointAt(0))) ? base : '?';
  }).join('');
  let testo = '';
  for (const c of visibile) {
    if (font.widthOfTextAtSize(testo + c, size) > larghezza) {
      while (testo && font.widthOfTextAtSize(testo + '…', size) > larghezza) testo = testo.slice(0, -1);
      return testo.trimEnd() + '…';
    }
    testo += c;
  }
  return testo;
}

/** Scheda AcroForm separata dalla delivery verificata; il lettore salva le proprie risposte. */
export async function generaModuloPdf({ cliente, run, reviewFileId }) {
  if (!cliente || !run || !reviewFileId) throw new Error('Cliente, run e ID del referto sono obbligatori');
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle('Revisione della consegna · ' + cliente + ' · ' + run);
  pdf.setLanguage('it-IT');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pagina = pdf.addPage(PageSizes.A4);
  const modulo = pdf.getForm();
  // I lettori PDF usano DR per ridisegnare il testo digitato nei campi.
  modulo.acroForm.dict.set(PDFName.of('DR'), pdf.context.obj({ Font: { Helvetica: font.ref } }));
  const x = 46, larghezza = pagina.getWidth() - 2 * x;
  const scrivi = (s, y, { left = x, size = 11, face = font, color = inchiostro } = {}) =>
    pagina.drawText(s, { x: left, y, font: face, size, color });
  const separatore = y => pagina.drawLine({
    start: { x, y }, end: { x: x + larghezza, y }, thickness: 0.6, color: bordo,
  });
  function campo(nome, etichetta, left, top, width, height, multilinea = false) {
    scrivi(etichetta, top, { left, face: bold });
    const field = modulo.createTextField(nome);
    if (multilinea) field.enableMultiline();
    field.acroField.dict.set(PDFName.of('TU'), PDFString.of(etichetta));
    field.addToPage(pagina, {
      x: left, y: top - 9 - height, width, height, font,
      textColor: inchiostro, borderColor: bordo, borderWidth: 0.8, backgroundColor: sfondo,
    });
    field.setFontSize(11);
  }

  scrivi('Revisione della consegna', 770, { size: 32, face: bold });
  scrivi(rigaStampabile(cliente, bold, 14, larghezza), 737, { size: 14, face: bold });
  scrivi(rigaStampabile('Run ' + run, font, 11, larghezza), 716, { color: secondario });
  const link = 'Apri la delivery su Drive';
  scrivi(link, 689, { color: accento, face: bold });
  const fineLink = x + bold.widthOfTextAtSize(link, 11);
  pagina.drawLine({ start: { x, y: 687 }, end: { x: fineLink, y: 687 }, color: accento, thickness: 0.7 });
  // In pdf-lib i link esterni sono annotazioni PDF standard con azione URI.
  const azione = pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [x, 684, fineLink, 702], Border: [0, 0, 0],
    A: { S: 'URI', URI: PDFString.of('https://drive.google.com/file/d/' + encodeURIComponent(reviewFileId) + '/view') },
  });
  pagina.node.addAnnot(pdf.context.register(azione));
  separatore(666);
  campo('revisore', 'Nome del revisore', x, 638, 317, 31);
  campo('data', 'Data (gg/mm/aaaa)', x + 335, 638, larghezza - 335, 31);
  campo('riferimento', 'Workflow o sezione della delivery', x, 567, larghezza, 31);
  scrivi('Esito della revisione', 493, { face: bold });
  const esito = modulo.createDropdown('esito');
  esito.addOptions(['Verificato', 'Correzioni richieste', 'In attesa di chiarimenti']);
  esito.addToPage(pagina, {
    x, y: 450, width: larghezza, height: 32, font,
    textColor: inchiostro, borderColor: bordo, borderWidth: 0.8, backgroundColor: sfondo,
  });
  esito.setFontSize(11);
  campo('note', 'Verifiche svolte e osservazioni', x, 415, larghezza, 113, true);
  campo('correzioni', 'Correzioni richieste o domande aperte', x, 261, larghezza, 116, true);
  separatore(97);
  scrivi('Compila i campi in un lettore PDF e salva una copia con le tue risposte.', 74, { size: 10, color: secondario });
  modulo.updateFieldAppearances(font);
  return Buffer.from(await pdf.save());
}
