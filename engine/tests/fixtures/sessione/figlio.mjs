// Un worker finto: aspetta il via comune, poi fa una lettura GHL che ha bisogno della sessione.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { ghl } = await import(pathToFileURL(join(process.env.SESSIONE_RADICE, 'src/ghl/client.mjs')).href);
await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(process.env.SESSIONE_VIA) - Date.now())));
await ghl('GET', '/locations/fixture');
console.log('LETTURA_OK');
