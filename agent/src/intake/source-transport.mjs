import { DOCUMENT_LIMITS } from './document-containers.mjs';

const TRANSIENT_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);
const DENIED_CODES = new Set(['EACCES', 'EPERM']);
const RETRYABLE = /rateLimitExceeded|Quota exceeded|Too Many Requests|(?:Error|HTTP|status)[:\s]+(?:429|500|502|503|504)\b|i\/o timeout|TLS handshake timeout|connection reset by peer|temporary failure in name resolution/i;
const DENIED = /Unauthorized|Forbidden|invalid_grant|invalid.credentials|permission.?denied|access.?denied|authentication failed/i;

function category(error) {
  if (error?.code === 'ENOBUFS') return 'limit';
  const detail = error?.stderr?.toString() ?? '';
  if (DENIED_CODES.has(error?.code) || DENIED.test(detail)) return 'permanent';
  if (TRANSIENT_CODES.has(error?.code) || RETRYABLE.test(detail)) return 'transient';
  return 'permanent';
}

export class IntakeSourceReadError extends Error {
  constructor(kind, diagnostics, cause) {
    super(`Lettura della sorgente non completata: ${diagnostics.errorCode ?? 'processo terminato'}; ${diagnostics.elapsedMs} ms; ${diagnostics.stdoutBytes} byte ricevuti.`, { cause });
    this.name = 'IntakeSourceReadError';
    this.kind = kind;
    this.diagnostics = diagnostics;
  }
}

/** Classify only the download boundary, never parser or identity failures. */
export function readIntakeSource({ read, maxBytes, now = Date.now, record = () => {} }) {
  if (typeof read !== 'function' || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DOCUMENT_LIMITS.source) {
    throw new TypeError('Reader o limite byte della sorgente non valido.');
  }
  const started = now();
  const publish = diagnostics => { try { record(diagnostics); } catch { /* Diagnostics never retry or alter the read. */ } };
  let bytes;
  try {
    bytes = read();
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new TypeError('Il reader non ha restituito byte.');
    if (bytes.length > maxBytes) throw Object.assign(new Error('Limite byte lettura sorgente superato.'), { code: 'ENOBUFS', stdout: bytes });
  } catch (cause) {
    const kind = category(cause);
    const diagnostics = {
      kind, elapsedMs: Math.max(0, now() - started),
      errorCode: typeof cause?.code === 'string' && /^[A-Z_0-9]+$/.test(cause.code) ? cause.code : null,
      pid: Number.isSafeInteger(cause?.pid) && cause.pid > 0 ? cause.pid : null,
      exitCode: Number.isSafeInteger(cause?.status) ? cause.status : null,
      signal: typeof cause?.signal === 'string' && /^SIG[A-Z0-9]+$/.test(cause.signal) ? cause.signal : null,
      stdoutBytes: Buffer.byteLength(cause?.stdout ?? ''), stderrBytes: Buffer.byteLength(cause?.stderr ?? ''),
    };
    publish(diagnostics);
    throw new IntakeSourceReadError(kind, diagnostics, cause);
  }
  publish({ kind: 'success', elapsedMs: Math.max(0, now() - started), errorCode: null, pid: null, exitCode: 0, signal: null, stdoutBytes: bytes.length, stderrBytes: 0 });
  return bytes;
}
