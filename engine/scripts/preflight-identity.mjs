// Preflight read-only dell'account, location e actor GHL.
// Non crea, modifica, pubblica o cancella nulla.

import { readIdentity, ARTIFACTS, ROOT, LOCATION, COMPANY, USER, ACTOR_EMAIL, ACTOR_ROLE } from '../src/ghl/client.mjs';
import { loadAllowlist, validatePrincipal } from '../src/ghl/guard.mjs';
import { writeArtifactJson } from '../src/run/manifest.mjs';

const first = (...values) => values.find((value) => value !== undefined && value !== null && String(value) !== '');
const normName = (value) => String(value ?? '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '');

try {
  /*
   * `RUN || 'A'` era una trappola: con GHL_MANIFEST_ID nell'ambiente ma RUN assente, una
   * diagnosi sulla run B riscriveva l'artifact sigillato della run A. E' cosi' che il
   * 14/09/2026 il manifest di test-location run-A e' rimasto rotto per una settimana.
   * Questo e' il primo punto utile: gli import ESM sono gia' valutati, ma nessuna chiamata
   * di rete e' ancora partita. `implement` imposta sempre RUN una riga prima di
   * GHL_MANIFEST_ID (implement.mjs:122-124), quindi pretenderla non tocca il percorso vero.
   */
  if (process.env.GHL_MANIFEST_ID && !process.env.RUN) {
    console.error("IDENTITY_FAIL: GHL_MANIFEST_ID e' impostata ma RUN no.");
    console.error("- senza RUN scriverei identity.run-A.json anche per un'altra run, rompendone il sigillo");
    console.error("- per una diagnosi lancia senza GHL_MANIFEST_ID: scrive identity-preflight.json e non tocca il sigillo");
    process.exit(1);
  }
  const allow = loadAllowlist(ROOT);
  const rule = allow[LOCATION];
  if (!rule) throw new Error(`location ${LOCATION} non e' in locations.allow.json`);
  const { location, principal } = await readIdentity();
  const locationId = first(location?.id, location?._id, location?.locationId, location?.location_id);
  const companyId = first(
    location?.companyId,
    location?.company_id,
    location?.company?.id,
    location?.company?.companyId,
  );
  const names = [location?.name, location?.business?.name].filter(Boolean);
  const declared = [rule.client, ...(Array.isArray(rule.clientAliases) ? rule.clientAliases : [])]
    .filter(Boolean)
    .map(normName);
  const errors = [];
  if (locationId !== LOCATION) errors.push(`location id letto ${locationId || '(assente)'}`);
  if (companyId !== COMPANY) errors.push(`companyId letto ${companyId || '(assente)'}`);
  if (!names.some((name) => declared.includes(normName(name)))) errors.push('nome account non combacia con allowlist');
  errors.push(...validatePrincipal(principal, {
    userId: USER,
    email: ACTOR_EMAIL,
    companyId: COMPANY,
    locationId: LOCATION,
    role: ACTOR_ROLE,
  }));
  if (errors.length) {
    console.error('IDENTITY_FAIL');
    for (const error of [...new Set(errors)]) console.error(`- ${error}`);
    process.exit(1);
  }
  const report = {
    status: 'PASS',
    checkedAt: new Date().toISOString(),
    manifestId: process.env.GHL_MANIFEST_ID || null,
    client: process.env.GHL_CLIENT || null,
    locationId,
    locationName: names[0],
    companyId,
    actorId: first(principal?.id, principal?.userId, principal?._id, principal?.uid),
    actorEmail: principal?.email,
    actorType: principal?.type ?? null,
    actorRole: principal?.role ?? null,
    membership: true,
    allowWrite: rule.allowWrite === true,
    allowPublish: rule.allowPublish === true,
    claimLocations: 'not used for authorization',
  };
  /*
   * Dentro `implement` (GHL_MANIFEST_ID presente) questo e' l'artifact della fase
   * `identity`, sigillato nel manifest. Lanciato a mano e' una diagnosi: se scrivesse
   * lo stesso file, il manifest vedrebbe l'impronta cambiata e rifiuterebbe il prossimo
   * implement come manomesso. Successo il 14/09/2026 su bluebird-movers, con un turno perso.
   */
  const file = process.env.GHL_MANIFEST_ID
    ? `${ARTIFACTS}/identity.run-${process.env.RUN}.json`
    : `${ARTIFACTS}/identity-preflight.json`;
  writeArtifactJson(file, report);
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(`IDENTITY_FAIL: ${error?.message || error}`);
  process.exit(1);
}
