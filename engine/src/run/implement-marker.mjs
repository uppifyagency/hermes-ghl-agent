import { existsSync, readFileSync, openSync, writeFileSync, closeSync, unlinkSync } from 'node:fs';

import { avvioCorrisponde } from './locks.mjs';

// Invoked only under flock; the marker identity belongs to the caller, not this helper.
const [action, marker, pid, client, phase, start, identity, token, inheritedPid, inheritedToken] = process.argv.slice(2);
const previous = existsSync(marker) ? readFileSync(marker, 'utf8').split('\n') : null;
if (action === 'release') {
  if (previous?.[5] === token) unlinkSync(marker);
} else if (action === 'take') {
  if (previous) {
    let alive = false;
    try {
      process.kill(Number(previous[0]), 0);
      const stat = readFileSync(`/proc/${previous[0]}/stat`, 'utf8');
      alive = avvioCorrisponde(stat, previous[3], true);
    } catch (error) { alive = error.code !== 'ESRCH' && error.code !== 'ENOENT'; }
    if (alive && previous[0] === inheritedPid && previous[5] && previous[5] === inheritedToken) {
      process.stdout.write('nested');
      process.exit(0);
    }
    if (alive || !/^[1-9][0-9]*$/.test(previous[0])) throw Error('run lock: implement gia in corso o marcatore non valido');
    unlinkSync(marker);
  }
  const fd = openSync(marker, 'wx', 0o600);
  try { writeFileSync(fd, `${pid}\n${client}\n${phase}\n${start}\n${identity}\n${token}\n`); }
  finally { closeSync(fd); }
} else throw Error('invalid marker operation');
