import { inflateRawSync, crc32 } from 'node:zlib';
import { createRequire } from 'node:module';

export const DOCUMENT_LIMITS = Object.freeze({ source: 16 * 1024 * 1024, expanded: 64 * 1024 * 1024,
  entries: 2048, output: 8 * 1024 * 1024, timeout: 30_000, files: 64, staging: 32 * 1024 * 1024 });

export class DocumentError extends Error {
  constructor(message, { format = null, attachment = false } = {}) {
    super(message);
    this.name = 'DocumentError';
    this.format = format;
    this.attachment = attachment;
  }
}
const invalid = message => { throw new Error(message); };

export function validateXml(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) invalid('XML con DTD/entity non ammesso.');
  const { DOMParser } = createRequire(import.meta.url)('@xmldom/xmldom');
  const errors = [];
  const doc = new DOMParser({ errorHandler: { warning: e => errors.push(e), error: e => errors.push(e), fatalError: e => errors.push(e) } }).parseFromString(text, 'application/xml');
  if (errors.length || !doc.documentElement) invalid('XML documento malformato.');
  return doc;
}

// Inspect the central AND local directories before any Office parser sees the ZIP.
// Nothing is extracted to a path supplied by the archive.
export function readOfficeZip(bytes) {
  const bad = () => invalid('Archivio ZIP corrotto o struttura non supportata.');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  }
  if (end < 0) bad();
  const count = bytes.readUInt16LE(end + 10), start = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== count
    || count === 0xffff || start + bytes.readUInt32LE(end + 12) !== end) bad();
  if (count > DOCUMENT_LIMITS.entries) invalid('Limite numero entry ZIP superato.');
  const entries = new Map(), ranges = [];
  let cursor = start, expanded = 0;
  for (let n = 0; n < count; n++) {
    if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) bad();
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16), compressed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32);
    const local = bytes.readUInt32LE(cursor + 42);
    if (cursor + 46 + nameLength + extra + comment > end || bytes.readUInt16LE(cursor + 34)) bad();
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
    if (!name || /[\\\u0000-\u001f\u007f:]/.test(name) || name.startsWith('/') || name.split('/').some(p => p === '..' || p === '.')
      || name.replace(/\/$/, '').split('/').some(p => !p) || entries.has(name)) invalid('Percorso o entry duplicata ZIP non ammessa.');
    if ((bytes.readUInt32LE(cursor + 38) >>> 16 & 0xf000) === 0xa000) invalid('Symlink ZIP non ammesso.');
    if (flags & 0x41) invalid('Documento ZIP cifrato non supportato.');
    if (![0, 8].includes(method) || flags & ~0x080e) bad();
    expanded += size;
    if (size > DOCUMENT_LIMITS.source || expanded > DOCUMENT_LIMITS.expanded) invalid('Limite decompressione ZIP superato.');
    if (local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50
      || bytes.readUInt16LE(local + 6) !== flags || bytes.readUInt16LE(local + 8) !== method) bad();
    const localName = bytes.readUInt16LE(local + 26), localExtra = bytes.readUInt16LE(local + 28);
    const dataStart = local + 30 + localName + localExtra, dataEnd = dataStart + compressed;
    if (!bytes.subarray(local + 30, local + 30 + localName).equals(nameBytes) || dataEnd > start) bad();
    if (!(flags & 8) && (bytes.readUInt32LE(local + 14) !== crc || bytes.readUInt32LE(local + 18) !== compressed || bytes.readUInt32LE(local + 22) !== size)) bad();
    let rangeEnd = dataEnd;
    if (flags & 8) {
      const descriptor = dataEnd + (bytes.readUInt32LE(dataEnd) === 0x08074b50 ? 4 : 0);
      if (descriptor + 12 > start || bytes.readUInt32LE(descriptor) !== crc || bytes.readUInt32LE(descriptor + 4) !== compressed || bytes.readUInt32LE(descriptor + 8) !== size) bad();
      rangeEnd = descriptor + 12;
    }
    ranges.push([local, rangeEnd]);
    const compressedBytes = bytes.subarray(dataStart, dataEnd);
    const value = method === 0 ? compressedBytes : inflateRawSync(compressedBytes, { maxOutputLength: Math.max(1, size) });
    if (value.length !== size || crc32(value) !== crc) invalid('CRC/dimensione ZIP non valida.');
    entries.set(name, value);
    cursor += 46 + nameLength + extra + comment;
  }
  if (cursor !== end) bad();
  ranges.sort((a, b) => a[0] - b[0]);
  let previousEnd = 0;
  for (const [startOffset, endOffset] of ranges) {
    if (startOffset !== previousEnd) bad();
    previousEnd = endOffset;
  }
  if (previousEnd !== start) bad();
  for (const [name, value] of entries) if (/\.(?:xml|rels)$/i.test(name)) validateXml(value);
  return entries;
}

// Word compound files need a real FAT, directory and Word FIB. Catdoc also accepts
// arbitrary text, so its exit status cannot identify a .doc document.
export function validateWordCompound(bytes) {
  const bad = () => invalid('Documento compound DOC corrotto.');
  if (bytes.length < 512 || bytes.readUInt16LE(28) !== 0xfffe || bytes.readUInt16LE(32) !== 6) bad();
  const version = bytes.readUInt16LE(26), shift = bytes.readUInt16LE(30);
  if (!(version === 3 && shift === 9 || version === 4 && shift === 12)) bad();
  const sectorSize = 2 ** shift, sectors = bytes.length / sectorSize - 1;
  if (!Number.isInteger(sectors) || sectors < 1 || bytes.readUInt32LE(56) !== 4096) bad();
  const sector = id => {
    if (id >= sectors) bad();
    return bytes.subarray((id + 1) * sectorSize, (id + 2) * sectorSize);
  };
  const fatIds = [];
  const addFat = block => { for (let i = 0; i < block.length; i += 4) { const id = block.readUInt32LE(i); if (id !== 0xffffffff) fatIds.push(id); } };
  addFat(bytes.subarray(76, 512));
  let difat = bytes.readUInt32LE(68);
  const seenDifat = new Set();
  for (let n = 0; n < bytes.readUInt32LE(72); n++) {
    if (seenDifat.has(difat) || seenDifat.size > sectors) bad();
    seenDifat.add(difat);
    const block = sector(difat);
    addFat(block.subarray(0, sectorSize - 4));
    difat = block.readUInt32LE(sectorSize - 4);
  }
  if (fatIds.length !== bytes.readUInt32LE(44) || new Set(fatIds).size !== fatIds.length) bad();
  const fat = Buffer.concat(fatIds.map(sector));
  const used = new Set(fatIds.concat([...seenDifat]));
  const chain = (first, table = fat, unit = sectorSize, get = sector, globalUsed = used) => {
    const blocks = [], seen = new Set();
    let id = first;
    while (id !== 0xfffffffe) {
      if (id * 4 + 4 > table.length || seen.has(id) || globalUsed.has(id) || seen.size >= sectors * sectorSize / unit) bad();
      seen.add(id); globalUsed.add(id); blocks.push(get(id)); id = table.readUInt32LE(id * 4);
    }
    return Buffer.concat(blocks);
  };
  const dir = chain(bytes.readUInt32LE(48)), records = new Map();
  if (dir.length / 128 > DOCUMENT_LIMITS.entries) invalid('Limite directory compound superato.');
  for (let i = 0; i < dir.length; i += 128) {
    const type = dir[i + 66];
    if (!type) continue;
    const len = dir.readUInt16LE(i + 64);
    if (len < 2 || len > 64 || len % 2 || dir.readUInt16LE(i + len - 2)) bad();
    const name = dir.subarray(i, i + len - 2).toString('utf16le');
    if (/^(?:EncryptionInfo|EncryptedPackage)$/i.test(name)) invalid('Documento Office cifrato non supportato.');
    if (/VBA|Macros|_VBA_PROJECT/i.test(name)) invalid('Macro DOC non ammesse.');
    if (![1, 2, 5].includes(type) || records.has(name)) bad();
    const size = Number(dir.readBigUInt64LE(i + 120));
    if (!Number.isSafeInteger(size) || size > DOCUMENT_LIMITS.source) bad();
    records.set(name, { type, size, first: dir.readUInt32LE(i + 116) });
  }
  const root = records.get('Root Entry');
  if (root?.type !== 5) bad();
  const miniStream = root.size ? chain(root.first).subarray(0, root.size) : Buffer.alloc(0);
  const miniFat = bytes.readUInt32LE(64) ? chain(bytes.readUInt32LE(60)) : Buffer.alloc(0);
  const miniUsed = new Set();
  const streams = new Map();
  for (const [name, record] of records) if (record.type === 2) {
    let value = Buffer.alloc(0);
    if (record.size) value = record.size < 4096
      ? chain(record.first, miniFat, 64, id => { if ((id + 1) * 64 > miniStream.length) bad(); return miniStream.subarray(id * 64, (id + 1) * 64); }, miniUsed)
      : chain(record.first);
    if (value.length < record.size || value.length >= record.size + (record.size < 4096 ? 64 : sectorSize)) bad();
    streams.set(name, value.subarray(0, record.size));
  }
  const word = streams.get('WordDocument');
  if (!word) throw new DocumentError('Compound non Word: formato non supportato.', { attachment: true });
  if (word.length < 32 || word.readUInt16LE(0) !== 0xa5ec) bad();
  if (word.readUInt16LE(10) & 0x8100) invalid('DOC cifrato non supportato.');
  if (!(word.readUInt16LE(10) & 4) && (word.readUInt32LE(24) < 32 || word.readUInt32LE(28) < word.readUInt32LE(24) || word.readUInt32LE(28) > word.length)) bad();
  if (word.readUInt16LE(2) >= 0xc1 && !streams.has(word.readUInt16LE(10) & 0x0200 ? '1Table' : '0Table')) bad();
}
