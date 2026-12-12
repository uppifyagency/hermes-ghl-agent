import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_TIMING_BYTES = 1024 * 1024;
const CLI = fileURLToPath(import.meta.url);

function size(file) {
  try { return statSync(file).size; }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
}

function tail(file, bytes, maxBytes) {
  const start = Math.max(0, bytes - maxBytes - 1);
  const buffer = Buffer.alloc(bytes - start);
  const fd = openSync(file, 'r');
  try { readSync(fd, buffer, 0, buffer.length, start); }
  finally { closeSync(fd); }
  const first = bytes > maxBytes ? buffer.indexOf(10) + 1 : 0;
  const last = buffer.lastIndexOf(10) + 1;
  return buffer.subarray(first, last);
}

function appendLocked(file, line, maxBytes) {
  if (line.length > maxBytes) throw new Error('timing oltre la dimensione massima');
  const bytes = size(file);
  if (bytes + line.length > maxBytes) {
    writeFileSync(`${file}.1`, tail(file, bytes, maxBytes));
    writeFileSync(file, '');
  } else if (size(`${file}.1`) > maxBytes) {
    writeFileSync(`${file}.1`, tail(`${file}.1`, size(`${file}.1`), maxBytes));
  }
  appendFileSync(file, line);
}

export function appendTiming(file, record, { maxBytes = MAX_TIMING_BYTES } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const result = spawnSync('flock', ['-w', '10', `${file}.lock`, process.execPath, CLI, file, String(maxBytes)], {
    input: JSON.stringify(record) + '\n', encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(result.error?.message || result.stderr || `timing append: ${result.status}`);
}

if (process.argv[1] && resolve(process.argv[1]) === CLI) {
  appendLocked(process.argv[2], readFileSync(0), Number(process.argv[3]));
}
