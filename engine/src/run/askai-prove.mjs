import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Prove locali di un tentativo Ask AI. Va chiamata prima di chiudere la pagina:
 * anche un errore dopo `workflow:complete` deve lasciare traffico e schermata.
 */
export async function salvaProveTentativo({ page, dirTentativo, traffico, protocol = null, readback = null }) {
  const screenshot = join(dirTentativo, 'canvas.png');
  try { await page.screenshot({ path: screenshot }); } catch {}
  if (existsSync(screenshot)) chmodSync(screenshot, 0o600);

  const trafficoFile = join(dirTentativo, 'traffico.json');
  writeFileSync(trafficoFile, JSON.stringify(traffico, null, 2));
  chmodSync(trafficoFile, 0o600);
  for (const [name, value] of [['protocol.json', protocol], ['readback.json', readback]]) {
    if (value) writeFileSync(join(dirTentativo, name), JSON.stringify(value, null, 2), { mode: 0o600 });
  }
  const format = { formatVersion: 3, exchanges: [...new Set(traffico.map(record => record.exchangeId).filter(id => id != null))] };
  writeFileSync(join(dirTentativo, 'capture-format.json'), JSON.stringify(format, null, 2), { mode: 0o600 });
  return { screenshot: existsSync(screenshot), traffico: traffico.length };
}
