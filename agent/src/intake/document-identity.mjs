import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { DOCUMENT_LIMITS, DocumentError, readOfficeZip, validateWordCompound, validateXml } from './document-containers.mjs';
import { isIntakeCandidateName } from './source-names.mjs';

export { DOCUMENT_LIMITS } from './document-containers.mjs';
const WORKER = '--document-worker';
const SUPERVISOR = '--document-supervisor';
const MODULE_PATH = fileURLToPath(import.meta.url);
const POLICY = 'content-v1';
const FORMATS = Object.freeze({ docx: '.docx', pdf: '.pdf', doc: '.doc', text: '.txt', rtf: '.rtf', odt: '.odt', html: '.html' });
const sha256 = value => createHash('sha256').update(value).digest('hex');

function markdownFromHtml(html) {
  return html
    .replace(/<h1[^>]*>/g, '\n# ').replace(/<h2[^>]*>/g, '\n## ')
    .replace(/<h3[^>]*>/g, '\n### ').replace(/<h4[^>]*>/g, '\n#### ')
    .replace(/<\/h[1-6]>/g, '\n')
    .replace(/<li[^>]*>/g, '- ').replace(/<\/li>/g, '\n')
    .replace(/<\/p>/g, '\n\n').replace(/<br\s*\/?\s*>/g, '\n')
    .replace(/<(strong|b)>/g, '**').replace(/<\/(strong|b)>/g, '**')
    .replace(/<(em|i)>/g, '_').replace(/<\/(em|i)>/g, '_')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}


function command(program, args, input) {
  return execFileSync('prlimit', ['--as=1073741824', '--cpu=20', '--', program, ...args], {
    input, encoding: 'utf8', maxBuffer: DOCUMENT_LIMITS.output, timeout: 25_000,
    killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'],
  });
}
function withTemporaryDocument(bytes, extension, convert) {
  const directory = mkdtempSync(join(tmpdir(), 'ghl-document-'));
  const file = join(directory, `source${extension}`);
  try {
    writeFileSync(file, bytes, { mode: 0o600 });
    return convert(file);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
function plainText(bytes) {
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff) {
    text = new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes);
  } else {
    // ignoreBOM:true retains the UTF-8 BOM, like the historical Buffer.toString.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  if (!text.trim()) throw new Error('Documento vuoto o senza testo estraibile.');
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/.test(text)) throw new Error('Byte binari/controlli non ammessi nel testo.');
  return text;
}
function zipFormat(entries) {
  if ([...entries.keys()].some(name => /vbaProject|macros/i.test(name))) throw new Error('Macro Office non ammesse.');
  if (entries.has('word/document.xml')) {
    const types = entries.get('[Content_Types].xml')?.toString('utf8') ?? '';
    const xml = validateXml(entries.get('word/document.xml')).documentElement;
    if (/macroEnabled/i.test(types)) throw new Error('DOCX macro-enabled non supportato.');
    if (!types.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')
      || !entries.has('_rels/.rels') || xml.localName !== 'document'
      || xml.namespaceURI !== 'http://schemas.openxmlformats.org/wordprocessingml/2006/main') throw new Error('Struttura DOCX non valida.');
    return 'docx';
  }
  if (entries.get('mimetype')?.toString() === 'application/vnd.oasis.opendocument.text') {
    if (!entries.has('content.xml') || !entries.has('META-INF/manifest.xml')) throw new Error('Struttura ODT non valida.');
    if (/encryption-data|encrypted-key/i.test(entries.get('META-INF/manifest.xml').toString())) throw new Error('ODT cifrato non supportato.');
    if (![...entries.keys()].every(name => !/^Scripts\//i.test(name))) throw new Error('Macro ODT non ammesse.');
    if (!entries.get('content.xml').toString().includes('urn:oasis:names:tc:opendocument:xmlns:office:1.0')) throw new Error('XML ODT non valido.');
    return 'odt';
  }
  if (entries.has('xl/workbook.xml') || entries.has('ppt/presentation.xml')
    || /application\/vnd\.oasis\.opendocument\.(?:spreadsheet|presentation)/.test(entries.get('mimetype')?.toString() ?? '')) {
    throw new DocumentError('Allegato Office non testuale non supportato.', { attachment: true });
  }
  throw new Error('Archivio ZIP non riconosciuto come documento supportato.');
}
function validateRtf(text) {
  if (!/^\{\\rtf[1-9]\d*\b/.test(text)) throw new Error('RTF corrotto.');
  if (/\\(?:object|objdata|bin)(?=[^a-z]|$)/i.test(text)) throw new Error('Oggetti/binari RTF non ammessi.');
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && /[\\{}]/.test(text[i + 1] ?? '')) { i++; continue; }
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth < 0) throw new Error('RTF corrotto.');
    if (!depth && text.slice(i + 1).trim()) throw new Error('RTF corrotto.');
  }
  if (depth) throw new Error('RTF corrotto.');
}
async function convertBytes(bytes) {
  let format = null;
  try {
    let text, entries;
    if (bytes.length >= 4 && [0x04034b50, 0x06054b50, 0x08074b50, 0x02014b50].includes(bytes.readUInt32LE(0))) { format = 'zip'; entries = readOfficeZip(bytes); format = zipFormat(entries); }
    else if (bytes.subarray(0, 5).toString() === '%PDF-') format = 'pdf';
    else if (bytes.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) { format = 'doc'; validateWordCompound(bytes); }
    else if (bytes.subarray(0, 5).toString() === '{\\rtf') { format = 'rtf'; text = bytes.toString('latin1'); if (text.includes('\u0000')) throw new Error('RTF contiene byte NUL non ammessi.'); validateRtf(text); }
    else {
      const signature = bytes.subarray(0, 12);
      if (signature.subarray(0, 4).equals(Buffer.from('89504e47', 'hex')) || signature.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
        || /^(?:GIF8|II\*\x00|MM\x00\*)/.test(signature.toString('latin1')) || signature.subarray(0, 4).toString() === 'RIFF' && signature.subarray(8).toString() === 'WEBP') {
        throw new DocumentError('Immagine senza testo estraibile: serve OCR.', { attachment: true });
      }
      const peOffset = bytes.length >= 64 && signature.subarray(0, 2).toString() === 'MZ' ? bytes.readUInt32LE(60) : -1;
      const isPe = peOffset >= 64 && peOffset + 4 <= bytes.length && bytes.subarray(peOffset, peOffset + 4).toString() === 'PE\x00\x00';
      if (signature.subarray(0, 4).toString() === '\x7fELF' || isPe) throw new Error('Formato binario eseguibile non supportato.');
      text = plainText(bytes);
      format = /^\s*\uFEFF?\s*(?:<!doctype\s+html\b|<(?:html|head|body|p|div|h[1-6])(?:\s|>))/i.test(text) ? 'html' : 'text';
      if (format === 'html' && /<!\s*ENTITY\b|<!\s*DOCTYPE(?!\s+html\s*>)/i.test(text)) throw new Error('DTD/entity HTML non ammessa.');
      if (format === 'html' && !/<\/(?:html|body|p|div|h[1-6])\s*>/i.test(text)) throw new Error('Struttura HTML incompleta.');
    }
    let markdown, warnings = [];
    if (format === 'text') markdown = text;
    else if (format === 'docx') {
      const mammoth = createRequire(MODULE_PATH)('mammoth');
      const result = await mammoth.convertToHtml({ buffer: bytes }, { externalFileAccess: false });
      markdown = `${markdownFromHtml(result.value)}\n`;
      warnings = (result.messages || []).filter(message => message.type === 'warning');
    } else if (format === 'pdf') {
      markdown = withTemporaryDocument(bytes, '.pdf', file => {
        if (!/%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))) throw new Error('PDF troncato/corrotto.');
        const info = command('pdfinfo', [file]);
        if (/Encrypted:\s+yes/i.test(info)) throw new Error('PDF cifrato non supportato.');
        return command('pdftotext', ['-layout', file, '-']).replace(/\f/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
      });
      if (!markdown) throw new Error('PDF senza testo estraibile: serve OCR prima della conversione.');
      markdown += '\n';
    } else if (format === 'doc') markdown = withTemporaryDocument(bytes, '.doc', file => command('catdoc', ['-w', file])).trim() + '\n';
    else {
      const reader = { rtf: 'rtf', odt: 'odt', html: 'html' }[format];
      markdown = command('pandoc', ['--sandbox', `--from=${reader}`, '--to=gfm-raw_html', '--wrap=none', '+RTS', '-M256m', '-RTS'], bytes);
    }
    if (!markdown?.trim()) throw new Error('Documento senza testo estraibile: potrebbe richiedere OCR.');
    if (Buffer.byteLength(markdown) > DOCUMENT_LIMITS.output) throw new Error('Limite output conversione superato.');
    return { markdown, warnings, format, sourceExtension: FORMATS[format], conversionPolicy: POLICY, sourceSha256: sha256(bytes) };
  } catch (error) {
    let detail = error.stderr?.toString().trim();
    if (format === 'pdf' && /password|encrypt/i.test(detail ?? '')) detail = 'PDF cifrato non supportato.';
    throw new DocumentError(`Documento illeggibile/non supportato: ${detail || error.message}`, { format: error.format ?? format, attachment: error.attachment === true });
  }
}

/** The same bounded, byte-based conversion is used for intake and every reread. */
export function convertToMarkdownSync(bytes, fileName) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new TypeError('I byte del documento devono essere un Buffer.');
  if (!isIntakeCandidateName(fileName)) throw new Error('Nome riservato: NOTE.md o file di controllo non è un documento sorgente.');
  if (!bytes.length || bytes.length > DOCUMENT_LIMITS.source) throw new DocumentError('Documento vuoto o limite byte sorgente superato.');
  const { NODE_TEST_CONTEXT: _nodeTestContext, ...childEnv } = process.env;
  let output;
  try {
    output = execFileSync(process.execPath, ['--max-old-space-size=64', MODULE_PATH, SUPERVISOR], {
      input: bytes, encoding: 'utf8', maxBuffer: DOCUMENT_LIMITS.output * 2 + 1024,
      timeout: DOCUMENT_LIMITS.timeout + 2000, killSignal: 'SIGKILL', env: childEnv, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) { throw new DocumentError(`Conversione interrotta/limite risorse: ${error.code ?? error.signal ?? error.message}`); }
  const result = JSON.parse(output);
  if (result.error) throw new DocumentError(result.error, result);
  return result;
}

/**
 * Il documento convertito come alla presa in carico. Lancia solo se non si legge: un markdown
 * diverso dalla ricevuta lo giudica chi chiama.
 */
function convertiComeRicevuta({ bytes, fileName, intake }) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new TypeError('I byte del documento devono essere un Buffer.');
  if (!isIntakeCandidateName(fileName)) throw new Error('Nome riservato: file di controllo non ammesso.');
  if (!bytes.length || bytes.length > DOCUMENT_LIMITS.source) throw new DocumentError('Documento vuoto o limite byte sorgente superato.');
  if (!/^[a-f0-9]{64}$/i.test(intake?.markdownSha256 ?? '')) throw new Error('Hash markdown sorgente intake mancante/non valido.');
  const historicalText = intake.conversionPolicy === 'legacy-text-v1'
    || !intake.conversionPolicy && /\.(?:txt|md)$/i.test(fileName);
  if (historicalText && intake.sourceSha256 === sha256(bytes)) {
    const markdown = plainText(bytes);
    if (Buffer.byteLength(markdown) > DOCUMENT_LIMITS.output) throw new DocumentError('Limite output conversione superato.');
    if (sha256(markdown) === intake.markdownSha256) return { markdown, warnings: [], format: 'text',
      sourceExtension: '.txt', conversionPolicy: 'legacy-text-v1', sourceSha256: sha256(bytes) };
  }
  return convertToMarkdownSync(bytes, fileName);
}

/**
 * Cosa dice Drive della fonte, rispetto alla ricevuta. `diversa` vuole byte E markdown diversi:
 * solo quella e' una fonte nuova. `conversione` = stessi byte, markdown diverso: e' cambiato il nostro
 * convertitore. null = nessuna prova (parser fallito o input non leggibile).
 * @typedef {{esito:'uguale'} | {esito:'diversa', sourceSha256:string, markdownSha256:string}
 *   | {esito:'conversione', markdownSha256:string} | null} Fonte
 * @returns {Fonte}
 */
export function classificaFonte({ bytes, fileName, intake }) {
  let markdown;
  try { ({ markdown } = convertiComeRicevuta({ bytes, fileName, intake })); } catch { return null; }
  const markdownSha256 = sha256(markdown);
  if (markdownSha256 === intake.markdownSha256) return { esito: 'uguale' };
  const sourceSha256 = sha256(bytes);
  return sourceSha256 === intake.sourceSha256 ? { esito: 'conversione', markdownSha256 } : { esito: 'diversa', sourceSha256, markdownSha256 };
}

/** Resolve a historical rendering only when both its original byte and text proofs match. */
export function readReceiptDocumentSync(input) {
  const conversion = convertiComeRicevuta(input);
  if (sha256(conversion.markdown) !== input.intake.markdownSha256) throw new Error('Documento Drive diverso dal sorgente intake.');
  return conversion;
}
export function assertSameDocument(input) {
  return sha256(readReceiptDocumentSync(input).markdown);
}
export const markdownSha256 = markdown => sha256(markdown);

// A separate supervisor owns the parser's process group. On EVERY exit it kills
// stragglers, including grandchildren left by a native reader's timeout.
async function supervise(bytes) {
  return new Promise(resolveResult => {
    const child = spawn(process.execPath, ['--max-old-space-size=256', MODULE_PATH, WORKER], {
      detached: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let failure = null, size = 0;
    const chunks = [];
    const killGroup = () => {
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') failure ??= e.message; }
    };
    const timer = setTimeout(() => { failure = 'Limite tempo conversione superato.'; killGroup(); }, DOCUMENT_LIMITS.timeout);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > DOCUMENT_LIMITS.output * 2) { failure = 'Limite output conversione superato.'; killGroup(); }
      else chunks.push(chunk);
    });
    // Drain stderr with a fixed bound; error details travel through the worker JSON.
    let errors = 0;
    child.stderr.on('data', chunk => { errors += chunk.length; if (errors > DOCUMENT_LIMITS.output) { failure = 'Limite diagnostica conversione superato.'; killGroup(); } });
    child.on('error', error => { failure = error.message; });
    child.stdin.on('error', () => {});
    child.on('exit', killGroup);
    child.on('close', code => {
      clearTimeout(timer); killGroup();
      resolveResult(failure || code !== 0 ? JSON.stringify({ error: failure ?? 'Conversione interrotta/limite memoria.' }) : Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(bytes);
  });
}

if (resolve(process.argv[1] ?? '') === resolve(MODULE_PATH) && process.argv[2] === SUPERVISOR) {
  process.stdout.write(await supervise(readFileSync(0)));
}

if (resolve(process.argv[1] ?? '') === resolve(MODULE_PATH) && process.argv[2] === WORKER) {
  try {
    const output = JSON.stringify(await convertBytes(readFileSync(0)));
    if (Buffer.byteLength(output) > DOCUMENT_LIMITS.output * 2) throw new Error('Limite output conversione superato.');
    process.stdout.write(output);
  }
  catch (error) { process.stdout.write(JSON.stringify({ error: error.message, format: error.format, attachment: error.attachment })); }
}
