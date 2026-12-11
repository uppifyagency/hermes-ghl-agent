import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { assertNoSymlinkComponent } from '../paths.mjs';

export function writeJsonAtomic(path, value, { beforeRename } = {}) {
  const content = JSON.stringify(value, null, 2) + '\n';
  assertNoSymlinkComponent(path, 'stato JSON');
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) throw new Error('stato JSON non puo essere un symlink');
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    writeFileSync(fd, content); fsyncSync(fd); closeSync(fd); fd = undefined;
    beforeRename?.();
    assertNoSymlinkComponent(path, 'stato JSON');
    renameSync(temporary, path);
    const dirFd = openSync(directory, 'r');
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  } finally {
    if (fd !== undefined) closeSync(fd);
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function readJsonState(path, fallback = null) {
  assertNoSymlinkComponent(path, 'stato JSON');
  if (!existsSync(path)) return fallback;
  if (lstatSync(path).isSymbolicLink()) throw new Error('stato JSON non puo essere un symlink');
  return JSON.parse(readFileSync(path, 'utf8'));
}
