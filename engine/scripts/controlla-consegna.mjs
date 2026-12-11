// Cosa e' cambiato sul CRM dopo la consegna di una run, in sola lettura (solo GET).
//
//   node bin/ghl.mjs controlla-consegna --client <slug> [--run <RUN>]
//
// Confronta la ricevuta di apply con il server: workflow modificati, cancellati, pubblicati;
// condizioni su valori che il campo custom non offre piu'; destinatari provvisori la cui
// persona ora c'e' fra gli utenti. Scrive artifacts/<slug>/controllo-consegna.run-<RUN>.{md,json}.
// Esce con 0 se tutto e' come alla consegna, 1 se qualcosa e' cambiato, 2 se non ha potuto leggere.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ARTIFACTS, CLIENT, LOCATION, ROOT, ghl, pit } from '../src/ghl/client.mjs';
import { inventory } from '../src/ghl/discover.mjs';
import { loadManifest } from '../src/run/manifest.mjs';
import { memoriaPrecedente } from '../src/run/rirun.mjs';
import { codiceUscita, controllaConsegna, refertoMarkdown } from '../src/run/controllo-consegna.mjs';

const ferma = (messaggio) => { console.error(`controlla-consegna: ${messaggio}`); process.exit(2); };

// Ogni lettura fallita (sessione, lista, inventario) e' «non ho potuto leggere», mai «e' cambiato».
try {
  const i = process.argv.indexOf('--run');
  const runs = existsSync(ARTIFACTS) ? readdirSync(ARTIFACTS).flatMap((f) => f.match(/^applied\.run-(.+)\.json$/)?.[1] ?? []) : [];
  const run = i >= 0 ? process.argv[i + 1] : runs.length === 1 ? runs[0] : null;
  if (!run) ferma(`serve --run <RUN>; ricevute di apply in ${ARTIFACTS}: ${runs.join(', ') || 'nessuna'}`);

  const manifest = loadManifest(join(ARTIFACTS, `run-manifest.run-${run}.json`));
  if (!manifest) ferma(`manifest della run ${run} assente`);
  if (manifest.locationId !== LOCATION) ferma(`la run ${run} e' della location ${manifest.locationId}, il cliente ${CLIENT} punta a ${LOCATION}`);
  // La stessa memoria del cancello della ri-run: una ricevuta toccata a mano o senza manifest valido non vale.
  const ricordi = memoriaPrecedente(ARTIFACTS, run);
  if (!ricordi.size) ferma(`nessuna ricevuta di apply valida per la run ${run} (applied o manifest mancanti, o impronte che non tornano)`);

  const specPath = manifest.specPath ? resolve(ROOT, manifest.specPath) : null;
  const spec = specPath && existsSync(specPath) ? JSON.parse(readFileSync(specPath, 'utf8')) : null;
  const risoluzioniPath = join(ARTIFACTS, `recipient-resolution.run-${run}.json`);
  const risoluzioni = existsSync(risoluzioniPath) ? JSON.parse(readFileSync(risoluzioniPath, 'utf8')) : null;
  if (risoluzioni && (risoluzioni.run !== run || risoluzioni.locationId !== LOCATION)) ferma(`${risoluzioniPath} non e' della run ${run} su ${LOCATION}`);

  const lettoIl = new Date().toISOString();
  // L'inventario si legge e basta: quello della run resta com'era.
  const inventario = await inventory({ read: pit, saveInventory: () => {} });
  const referto = await controllaConsegna({
    chiama: ghl, location: LOCATION, attesi: manifest.expectedWorkflowNames || [...ricordi.keys()], ricordi, inventario, risoluzioni,
    userMap: spec?.setup?.user_map || {}, policy: risoluzioni?.policy || spec?.recipient_policy || {}, nomiSpec: (spec?.workflows || []).map((w) => w?.name),
  });
  const codice = codiceUscita(referto);
  const md = refertoMarkdown(referto, { client: CLIENT, run, spec: manifest.specPath, lettoIl });
  const base = join(ARTIFACTS, `controllo-consegna.run-${run}`);
  writeFileSync(`${base}.json`, `${JSON.stringify({ client: CLIENT, locationId: LOCATION, run, lettoIl, codice, ...referto }, null, 2)}\n`);
  writeFileSync(`${base}.md`, `${md}\n`);
  console.log(md);
  console.log(`\n→ ${base}.md`);
  process.exit(codice);
} catch (error) {
  ferma(`lettura fallita: ${error?.message || error}`);
}
