import JSZip from 'jszip';

export async function officeZip(parts) {
  const zip = new JSZip();
  for (const [name, value] of Object.entries(parts)) zip.file(name, value, { date: new Date('2026-01-01T00:00:00Z') });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
export async function odt(text = 'Documento operativo') {
  return officeZip({ mimetype: 'application/vnd.oasis.opendocument.text',
    'styles.xml': '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:styles/></office:document-styles>',
    'META-INF/manifest.xml': '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
    'content.xml': `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>${text}</text:p></office:text></office:body></office:document-content>` });
}
export function pdf(text = 'Documento operativo', encrypted = false) {
  const stream = text ? `BT\n/F1 12 Tf\n72 720 Td\n(${text}) Tj\nET\n` : '';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  if (encrypted) objects.push('<< /Filter /Standard /V 1 /R 2 /O <' + '00'.repeat(32) + '> /U <' + '00'.repeat(32) + '> /P -4 >>');
  let value = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) { offsets.push(Buffer.byteLength(value)); value += `${i + 1} 0 obj\n${object}\nendobj\n`; }
  const start = Buffer.byteLength(value);
  value += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypted ? '/Encrypt 6 0 R /ID [<' + '00'.repeat(16) + '><' + '00'.repeat(16) + '>]' : ''}>>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(value);
}

// Minimal Word 6 compound file with an uncompressed WordDocument stream.
export function doc(text = 'Documento operativo') {
  text += '\r';
  const bytes = Buffer.alloc(117 * 512);
  const header = bytes.subarray(0, 512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header);
  header.writeUInt16LE(0x3e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32); header.writeUInt32LE(1, 44);
  header.writeUInt32LE(16, 48); header.writeUInt32LE(4096, 56); header.writeUInt32LE(0xfffffffe, 60); header.writeUInt32LE(0xfffffffe, 68);
  for (let i = 76; i < 512; i += 4) header.writeUInt32LE(i === 76 ? 17 : 0xffffffff, i);
  const word = bytes.subarray(512, 17 * 512);
  word.writeUInt16LE(0xa5ec, 0); word.writeUInt16LE(0x65, 2); word.writeUInt16LE(0x409, 6);
  word.writeUInt32LE(1024, 24); word.writeUInt32LE(1024 + text.length, 28); word.writeUInt32LE(text.length, 52); word.writeUInt32LE(text.length, 76);
  word.write(text, 1024, 'latin1');
  const dir = bytes.subarray(17 * 512, 18 * 512);
  for (const [offset, name, type, first, size] of [[0, 'Root Entry', 5, 0xfffffffe, 0], [128, 'WordDocument', 2, 0, 8192]]) {
    dir.write(name, offset, 'utf16le'); dir.writeUInt16LE((name.length + 1) * 2, offset + 64); dir[offset + 66] = type;
    for (const field of [68, 72, 76]) dir.writeUInt32LE(0xffffffff, offset + field);
    dir.writeUInt32LE(first, offset + 116); dir.writeBigUInt64LE(BigInt(size), offset + 120);
  }
  dir.writeUInt32LE(1, 76);
  const fat = bytes.subarray(18 * 512);
  for (let i = 0; i < 128; i++) fat.writeUInt32LE(i < 15 ? i + 1 : i === 17 ? 0xfffffffd : i < 17 ? 0xfffffffe : 0xffffffff, i * 4);
  return bytes;
}
