import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { salvaProveTentativo } from '../src/run/askai-prove.mjs';

test('prove Ask AI: salva traffico e screenshot anche quando il tentativo e vuoto', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'askai-prove-'));
  try {
    const traffico = [{ f: 'res', m: 'PUT', s: 200, u: 'https://backend.leadconnectorhq.com/workflow/L/W/auto-save', b: '{"ok":true}' }];
    const result = await salvaProveTentativo({
      dirTentativo: dir,
      traffico,
      page: { screenshot: async ({ path }) => { writeFileSync(path, 'png'); } },
    });
    assert.equal(result.traffico, 1);
    assert.equal(result.screenshot, true);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'traffico.json'))), traffico);
    assert.equal(readFileSync(join(dir, 'canvas.png'), 'utf8'), 'png');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
