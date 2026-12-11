// bin/ghl.mjs raccoglie il referto learning dopo le fasi che scrivono la run, mai dopo un piano
// di prova: su una run gia' applicata descriverebbe il plan.run vecchio come fallimento suo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const PROJECT = resolve(import.meta.dirname, '..');

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-learning-dopo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['bin', 'src/run', 'clients', 'specs']) mkdirSync(join(root, dir), { recursive: true });
  cpSync(join(PROJECT, 'bin/ghl.mjs'), join(root, 'bin/ghl.mjs'));
  cpSync(join(PROJECT, 'src/paths.mjs'), join(root, 'src/paths.mjs'));
  const traccia = name => `import { appendFileSync } from 'node:fs'; appendFileSync('chiamate.log', '${name} ' + process.argv.slice(2).join(' ') + '\\n');`;
  for (const name of ['run', 'implement', 'learning']) writeFileSync(join(root, `src/run/${name}.mjs`), traccia(name));
  writeFileSync(join(root, 'clients/fixture.env'), 'GHL_LOCATION_ID=LOCATION_FIXTURE\n');
  writeFileSync(join(root, 'identity.env'), '');
  writeFileSync(join(root, 'specs/fixture.json'), JSON.stringify({ client: 'Fixture', run: 'A', workflows: [] }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_')));
  env.AGENT_IDENTITY_FILE = join(root, 'identity.env');
  const ghl = (...args) => {
    const result = spawnSync(process.execPath, ['bin/ghl.mjs', ...args.slice(0, 1), '--client', 'fixture', '--spec', 'specs/fixture.json', ...args.slice(1)],
      { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const log = join(root, 'chiamate.log');
    const righe = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    rmSync(log, { force: true });
    return righe.map(riga => riga.split(' ')[0]);
  };
  return { ghl };
}

for (const [nome, args, attese] of [
  ['plan', ['plan'], ['run']],
  ['implement senza --apply', ['implement'], ['implement']],
  ['implement --apply', ['implement', '--apply'], ['implement', 'learning']],
  ['apply', ['apply'], ['run', 'learning']],
]) {
  test(`learning dopo ${nome}: ${attese.includes('learning') ? 'si raccoglie' : 'nessun referto'}`, t => {
    assert.deepEqual(sandbox(t).ghl(...args), attese);
  });
}
