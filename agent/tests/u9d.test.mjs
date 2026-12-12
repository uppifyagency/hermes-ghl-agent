import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runTurnoWorker } from '../scripts/turno-worker.mjs';
import { ENGINE } from './helpers/workspace.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-u9d-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts/customer'), { recursive: true });
  return root;
}

test('R1 worker attraversa ghl del turno e launcher vero fino a implement', async t => {
  const root = fixture(t);
  for (const dir of ['bin', 'src', 'knowledge']) cpSync(join(ENGINE, dir), join(root, dir), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'clients'));
  mkdirSync(join(root, 'specs'));
  writeFileSync(join(root, 'clients/customer.env'), 'GHL_LOCATION_ID=L\n');
  const owner = 'u9d-offline';
  const packet = { path: join(root, 'artifacts/customer/authoring.run-B.md'), specPath: join(root, 'specs/customer.run-B.json'), sourceSha256: 'source' };
  writeFileSync(packet.path, 'offline');
  writeFileSync(join(root, 'artifacts/customer/turno.json'), JSON.stringify({ slug: 'customer', owner, run: 'B', intake: { markdownSha256: 'source' }, fasi: {} }));
  const turno = readFileSync('scripts/turno.mjs', 'utf8');
  const ghl = turno.slice(turno.indexOf('function ghl('), turno.indexOf('\n}', turno.indexOf('function ghl(')) + 2);
  writeFileSync(join(root, 'scripts/turno.mjs'), `import { spawnSync } from 'node:child_process';
    import { openSync, readFileSync, closeSync, mkdirSync, appendFileSync } from 'node:fs';
    import { join } from 'node:path';
    const ROOT = process.cwd(), OWNER = process.env.GHL_CRON_OWNER, ora = () => new Date().toISOString();
    const CHILD_NODE = process.execPath;
    ${ghl}
    if (process.argv.includes('prepara')) console.log('SCRIVI_SPEC ' + ${JSON.stringify(JSON.stringify({ slug: 'customer', owner, packet }))});
    else { const r = ghl('implement', 'customer'); console.log(r.testo); process.exit(r.code); }
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GHL_') && !k.startsWith('HERMES_')));
  env.AGENT_IDENTITY_FILE = join(root, 'no-identity.env');
  const result = await runTurnoWorker({ root, owner, env, lock: () => ({ code: 0 }), releaseOwned() {}, beat() {}, author: async () => {}, turnoScript: join(root, 'scripts/turno.mjs') });
  assert.ok(existsSync(join(root, 'artifacts/customer/turno.log')), JSON.stringify(result));
  const output = readFileSync(join(root, 'artifacts/customer/turno.log'), 'utf8');
  assert.match(output, /manca --spec/, 'implement reale raggiunto, fermo prima di qualunque servizio');
  assert.doesNotMatch(output, /non dichiarata/);
  assert.equal(result.code, 1, 'il worker conserva il fallimento offline previsto');
});
