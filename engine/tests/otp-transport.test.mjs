import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('OTP Codex exit 0 senza output produce errore del trasporto senza leggere email', () => {
  const fixture = fileURLToPath(new URL('./fixtures/otp-transport/codex-no-output.sh', import.meta.url));
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import { messaggiViaCodex } from './src/ghl/otp-mail.mjs'; try { messaggiViaCodex({ dopo: new Date('2026-10-02T10:00:00Z') }); } catch (e) { console.log(e.message); process.exitCode = 1; }"],
  { cwd: fileURLToPath(new URL('../', import.meta.url)), env: { ...process.env, GHL_OTP_CODEX_BIN: fixture }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /trasporto OTP Codex senza output strutturato, anche con exit 0/);
});
