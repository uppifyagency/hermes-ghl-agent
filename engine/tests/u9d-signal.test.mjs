import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

function alive(pid) {
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ')[2] !== 'Z'; } catch { return false; }
}

test('R3 SIGTERM al padre attende il writer anche con un handler di uscita immediata', async t => {
  const root = mkdtempSync(join(tmpdir(), 'u9d-signal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactsDir = join(root, 'artifacts/customer');
  mkdirSync(artifactsDir, { recursive: true });
  const spec = { askai_reserve: [{ name: 'Offline', source_section: '1', reason: 'capability', prompt: 'Trigger: inserimento manuale.' }] };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ L: { allowWrite: true, laneAskAi: true } }));
  const options = { root, artifactsDir, client: 'customer', locationId: 'L', run: 'B', spec, specPath };
  const parent = spawn(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import { executeReserve } from './src/run/askai-reserve.mjs';
    const options = JSON.parse(process.env.U9_OPTIONS);
    process.on('SIGTERM', () => process.exit(143));
    let child, closed;
    const stopWriter = async signal => {
      child.kill(signal);
      await closed;
    };
    await executeReserve({ ...options, stopWriter }, async () => {
      child = spawn(process.execPath, ['--input-type=module', '-e', 'process.send({ ready: true }); setInterval(() => {}, 1000);'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      closed = new Promise(resolve => child.once('close', resolve));
      child.once('message', () => process.send({ writer: child.pid }));
      await closed;
      return 143;
    });
  `], { cwd: process.cwd(), env: { ...process.env, U9_OPTIONS: JSON.stringify(options) }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let writer;
  t.after(() => { for (const pid of [parent.pid, writer]) if (pid && alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {} });
  const [ready] = await once(parent, 'message');
  writer = ready.writer;
  const exited = once(parent, 'close');
  parent.kill('SIGTERM');
  const [code] = await exited;
  assert.equal(code, 143);
  assert.equal(alive(writer), false, 'writer posseduto fermo prima della chiusura del padre');
  const reserve = JSON.parse(readFileSync(join(artifactsDir, 'askai-reserve.run-B.json')));
  assert.equal(reserve.status, 'partial');
  assert.equal(reserve.interrupted.signal, 'SIGTERM');
});

test('R3 controller reale ferma il gruppo quando il launcher esce prima del discendente', async t => {
  const root = mkdtempSync(join(tmpdir(), 'u9d-group-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifactsDir = join(root, 'artifacts/customer');
  mkdirSync(artifactsDir, { recursive: true });
  const spec = { askai_reserve: [{ name: 'Offline', source_section: '1', reason: 'capability', prompt: 'Trigger: inserimento manuale.' }] };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ L: { allowWrite: true, laneAskAi: true } }));
  const options = { root, artifactsDir, client: 'customer', locationId: 'L', run: 'B', spec, specPath };
  const descendantSource = "process.on('SIGTERM', () => {}); process.send(process.pid); setInterval(() => {}, 1000);";
  const launcherSource = `import { spawn } from 'node:child_process'; const descendant = spawn(process.execPath, ['-e', ${JSON.stringify(descendantSource)}], {stdio: ['ignore','ignore','ignore','ipc']}); descendant.once('message', pid => console.log(pid)); setInterval(() => {}, 1000);`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', `
    import { executeReserve } from './src/run/askai-reserve.mjs';
    import { createReserveExecutor } from './src/run/askai-process.mjs';
    const options = JSON.parse(process.env.U9_OPTIONS);
    const executor = createReserveExecutor({ cwd: process.cwd(), env: process.env });
    process.on('SIGTERM', () => process.exit(143));
    await executeReserve({ ...options, stopWriter: signal => executor.stop(signal) }, async () => executor.run(['--input-type=module', '-e', ${JSON.stringify(launcherSource)}]));
  `], { cwd: process.cwd(), env: { ...process.env, U9_OPTIONS: JSON.stringify(options) }, stdio: ['ignore', 'pipe', 'pipe'] });
  const { createInterface } = await import('node:readline');
  const lines = createInterface({ input: parent.stdout });
  const [line] = await once(lines, 'line');
  const descendant = Number(line);
  t.after(() => { lines.close(); for (const pid of [parent.pid, descendant]) if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch {} });
  assert.ok(descendant > 0);
  const exited = once(parent, 'close');
  const watchdog = setTimeout(() => parent.kill('SIGKILL'), 2000);
  t.after(() => clearTimeout(watchdog));
  parent.kill('SIGTERM');
  const [code, signal] = await exited;
  clearTimeout(watchdog);
  assert.equal(signal, null, 'il padre chiude prima del SIGKILL del watchdog');
  assert.equal(code, 143);
  assert.equal(alive(descendant), false, 'il discendente che ignora SIGTERM viene fermato prima del checkpoint');
  const reserve = JSON.parse(readFileSync(join(artifactsDir, 'askai-reserve.run-B.json')));
  assert.equal(reserve.status, 'partial');
  assert.ok(reserve.finishedAt);
});
