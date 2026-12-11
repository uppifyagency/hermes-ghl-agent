import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { destinatariAmmessiDaVoce } from '../askai/destinatari.mjs';
import { assertExistingPathInside } from '../paths.mjs';
import { loadManifest, manifestFile } from './manifest.mjs';

export function destinatariVoceAskai({ root, artifactsDir, client, locationId, receipt = null, inventory, testo, servizio = null }) {
  if (receipt && (receipt.client !== client || receipt.locationId !== locationId)) throw new Error('destinatari Ask AI: ricevuta di un altro cliente o location');
  const inventoryFile = join(artifactsDir, 'discovery', 'inventory.json');
  inventory ??= existsSync(inventoryFile) ? JSON.parse(readFileSync(inventoryFile, 'utf8')) : null;
  let userMap = {};
  if (receipt?.specSha256) {
    const base = loadManifest(manifestFile(artifactsDir, receipt.run));
    if (base) {
      if (base.client !== client || base.locationId !== locationId || base.run !== receipt.run
        || base.specSha256 !== receipt.specSha256 || !base.specPath) throw new Error('spec della riserva con binding diverso');
      const specFile = assertExistingPathInside(root, resolve(root, base.specPath), 'spec della riserva');
      const contenuto = readFileSync(specFile);
      if (createHash('sha256').update(contenuto).digest('hex') !== receipt.specSha256) throw new Error('spec della riserva cambiato dopo il binding');
      userMap = JSON.parse(contenuto).setup?.user_map ?? {};
    }
  }
  const { ammessi, scartati } = destinatariAmmessiDaVoce({ testo, utenti: inventory?.users ?? [], userMap, servizio });
  return { destinatariAmmessi: ammessi, servizio, scartati };
}
