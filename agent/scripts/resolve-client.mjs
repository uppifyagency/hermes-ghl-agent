// ID-first: GET /locations/{id}; --name confronta l'identità, non sceglie la location.
// --authorize-intake verifica accesso live e registra automaticamente la coda Drive.
// --check resta una verifica read-only dei binding già esistenti.
// Senza ID resta disponibile l'onboarding legacy per nome, non usato dal cron.
// Non scrive la sessione. Solo --authorize-intake aggiorna il registro dopo accesso live.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { readInboxAuthorization, authorizeInboxLocation } from '../src/intake/authorize-location.mjs';
import { assertLocationId, assertResolvedIdentity } from '../src/intake/client-intake.mjs';
import { parseMembership } from '@hermes-ghl-agent/engine';
import { config } from '../src/config.mjs';

// The workspace: the engine's data root, where clients/ and locations.allow.json live.
const ROOT = config().workspace;

const flag = (nome) => {
  const i = process.argv.indexOf(`--${nome}`);
  if (i < 0) return null;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`--${nome} richiede un valore.`);
  }
  if (process.argv.lastIndexOf(`--${nome}`) !== i) throw new Error(`--${nome} duplicato.`);
  return value;
};

const NAME = flag('name');
const SLUG = flag('slug');
const LOCATION_ID = flag('location-id');
const CHECK = process.argv.includes('--check');
const INBOX = process.argv.includes('--authorize-intake');
const ACCESS_ONLY = process.argv.includes('--access-only');
if (ACCESS_ONLY && (!LOCATION_ID || INBOX || CHECK)) throw new Error('--access-only richiede --location-id, senza --check o --authorize-intake.');
if (INBOX && (!LOCATION_ID || !SLUG || CHECK)) throw new Error('--authorize-intake richiede --location-id e --slug, senza --check.');
if (LOCATION_ID !== null) assertLocationId(LOCATION_ID);
if (CHECK && (!LOCATION_ID || !NAME?.trim())) {
  console.error('✗ --check richiede --location-id e --name, oltre a --slug. Nessun onboarding nel cron.');
  process.exit(2);
}
if ((!NAME?.trim() && !LOCATION_ID) || !SLUG) {
  console.error(
    '\nuso: node agent/scripts/resolve-client.mjs --location-id <20 alfanumerici esatti> --slug <slug> [--name "<nome GHL>"]\n' +
    '     --authorize-intake verifica la coda e abilita il draft; --access-only legge senza scrivere.\n' +
    '     --check richiede --location-id, --name e --slug; non scrive alcun file.\n' +
    '     onboarding legacy: --name "<nome GHL>" --slug <slug>\n' +
    '     [--from-name "<mittente>"] [--from-email <indirizzo>]\n'
  );
  process.exit(2);
}
if (!/^[a-z0-9-]+$/.test(SLUG)) {
  console.error(`✗ slug non valido: "${SLUG}". Minuscole, cifre e trattini.`);
  process.exit(2);
}

// Override di percorso per fixture isolate; nessun override di host o di autorizzazione.
const clientsDir = resolve(ROOT, process.env.GHL_RESOLVE_CLIENTS_DIR || 'clients');
const allowFile = resolve(ROOT, process.env.GHL_RESOLVE_ALLOWLIST_FILE || 'locations.allow.json');
const out = join(clientsDir, `${SLUG}.env`);
const normName = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const intake = INBOX ? readInboxAuthorization(resolve(ROOT, process.env.GHL_RESOLVE_INTAKE_ROOT || ROOT), SLUG, LOCATION_ID) : null;
let binding;
let rule;
if (CHECK || (INBOX || ACCESS_ONLY) && existsSync(out)) {
  // Questi cancelli locali vengono prima della sessione e di qualunque richiesta.
  if (!existsSync(out)) throw new Error(`env cliente assente: ${out}`);
  binding = parseEnv(readFileSync(out, 'utf8'));
  if (binding.GHL_LOCATION_ID !== LOCATION_ID) throw new Error('binding GHL_LOCATION_ID diverso dall’ID esatto ricevuto.');
  for (const key of ['GHL_COMPANY_ID', 'GHL_USER_ID', 'GHL_EXPECTED_USER_EMAIL', 'GHL_EXPECTED_USER_ROLE']) {
    if (!binding[key]?.trim()) throw new Error(`binding ${key} mancante nel client env.`);
  }
  if (CHECK) {
    if (!existsSync(allowFile)) throw new Error(`allowlist assente: ${allowFile}`);
    rule = JSON.parse(readFileSync(allowFile, 'utf8'))[LOCATION_ID];
    if (!rule) throw new Error(`Location ${LOCATION_ID} assente nell'allowlist ${allowFile}.`);
    if (rule.allowWrite !== true) throw new Error('allowWrite non è true nella ratifica esistente.');
    if (!normName(NAME) || !Array.isArray(rule.specClients) || !rule.specClients.some((name) => normName(name) === normName(NAME))) {
      throw new Error(`Nome ${JSON.stringify(NAME)} non ratificato in specClients.`);
    }
    if (rule.companyId && rule.companyId !== binding.GHL_COMPANY_ID) throw new Error('company allowlist diversa da GHL_COMPANY_ID del client env.');
  }
} else if (!ACCESS_ONLY && existsSync(out)) {
  console.error(`\n✗ ${out} esiste gia'. Non lo sovrascrivo: contiene valori scelti da una persona. Usa --check per verificarlo.\n`);
  process.exit(1);
}

// La sessione è condivisa fra i clienti di proposito: l'actor admin/service dell'agenzia viene
// aggiunto manualmente alle location. Il claim `locations` è diagnostico; la membership
// autorevole viene letta da roles.locationIds sul record del principal corrente.
const sessionFile = process.env.GHL_SESSION_FILE
  ? resolve(ROOT, process.env.GHL_SESSION_FILE)
  : join(ROOT, '.ghl-session.json');
if (!existsSync(sessionFile)) {
  console.error(`✗ sessione assente: ${sessionFile}\n  node bin/ghl.mjs session --client <un cliente gia' configurato>`);
  process.exit(1);
}
const sess = JSON.parse(readFileSync(sessionFile, 'utf8'));

// Il refresh serve solo se manca un token utilizzabile. L identità e la membership
// vengono sempre rilette live sotto, anche con un token ancora valido.
let idToken = sess['token-id'];
let claim;
try { claim = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()); }
catch { idToken = null; }
if (!Number.isFinite(claim?.exp) || claim.exp * 1000 <= Date.now() + 60_000) idToken = null;
if (!idToken) {
  // Un 429 e' la quota AL MINUTO di Google sul rinnovo: si aspetta e si ritenta, come refresh()
  // in src/ghl/client.mjs. Prima l'intake finiva in BLOCCATO, con un avviso (05/10/2026).
  const passo = Number(process.env.GHL_REFRESH_RETRY_MS) || 15_000;
  let r, tok;
  for (let tentativo = 1; tentativo <= 4; tentativo++) {
    r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${sess.apiKey}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: sess.refreshToken }),
    });
    tok = await r.json().catch(() => ({}));
    if ((r.ok && tok.id_token) || r.status !== 429 || tentativo === 4) break;
    await new Promise((res) => setTimeout(res, tentativo * passo));
  }
  if (!r.ok || !tok.id_token) {
    console.error(r.status === 429
      ? '✗ refresh Firebase fallito (429): quota al minuto di Google sul rinnovo, non la sessione. Ritentato 4 volte.'
      : `✗ refresh Firebase fallito (${r.status}). Rilancia: node bin/ghl.mjs session --client <slug>`);
    process.exit(1);
  }
  idToken = tok.id_token;
  claim = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString());
}
const H = {
  'token-id': idToken,
  channel: 'APP',
  source: 'WEB_USER',
  version: '2021-07-28',
};
const api = async (path) => {
  const q = await fetch(`https://backend.leadconnectorhq.com${path}`, { headers: H });
  const body = await q.json().catch(() => ({}));
  if (!q.ok) throw new Error(`${q.status} su ${path}: ${JSON.stringify(body).slice(0, 200)}`);
  return body;
};

const currentBody = await api('/oauth/2/login/current');
const current = currentBody?.data ?? currentBody ?? {};
const actorId = current.userId ?? current.user_id ?? current.id;
const actorCompanyId = current.companyId ?? current.company_id ?? current.company?.id;
const actorRecord = actorId ? await api(`/users/${actorId}`) : null;
const membro = parseMembership(actorRecord);
const actorEmail = membro.email ?? current.email;
const actorRole = membro.role;
if (!actorId || !actorCompanyId || !actorEmail || !actorRole) {
  console.error('✗ principal actor incompleto: servono userId, companyId, email e ruolo letti live.');
  process.exit(1);
}
const consentite = membro.locationIds || [];

let loc;
if (LOCATION_ID) {
  // Nessuna ricerca né ripiego per nome, neppure se questa GET fallisce.
  const body = await api(`/locations/${LOCATION_ID}`);
  const location = body.location ?? body.data?.location ?? body.data ?? body;
  const identity = assertResolvedIdentity({
    locationId: LOCATION_ID,
    expectedName: CHECK ? undefined : NAME,
    location,
    current,
    actor: actorRecord,
    ...(binding ? { expectedEmail: binding.GHL_EXPECTED_USER_EMAIL } : {}),
  });
  loc = { id: identity.locationId, name: identity.name };
  if (binding) {
    if (identity.companyId !== binding.GHL_COMPANY_ID) throw new Error('company live diversa da GHL_COMPANY_ID del client env.');
    if (identity.actorId !== binding.GHL_USER_ID) throw new Error('actor live diverso da GHL_USER_ID del client env.');
    if (identity.actorRole.toLowerCase() !== binding.GHL_EXPECTED_USER_ROLE.toLowerCase()) throw new Error('ruolo live diverso da GHL_EXPECTED_USER_ROLE del client env.');
  }
  if (CHECK) {
    const names = [rule.client, ...(Array.isArray(rule.clientAliases) ? rule.clientAliases : [])];
    if (!names.some((name) => normName(name) === normName(identity.name))) throw new Error('Nome live diverso dall’identità ratificata in allowlist.');
    console.log(`✓ identità confermata: ${SLUG}, ${loc.name}, ${loc.id}; env e ratifica esistenti, nessun file scritto.`);
    process.exit(0);
  }
  if (ACCESS_ONLY) {
    console.log('LOCATION_ACCESS ' + JSON.stringify(identity));
    process.exit(0);
  }
  if (INBOX) {
    authorizeInboxLocation(allowFile, intake, identity);
    if (binding) {
      console.log('INTAKE_ACCESS ' + JSON.stringify(identity));
      process.exit(0);
    }
  }
} else {
  const cerca = await api(`/locations/search?companyId=${encodeURIComponent(actorCompanyId)}&limit=100`);
  const tutte = (cerca.locations || []).map((l) => ({ id: l._id, name: l.name }));

  // Onboarding legacy: confronto esatto, tollerante solo su spazi e maiuscole.
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const trovate = tutte.filter((l) => norm(l.name) === norm(NAME));
  if (!trovate.length) {
    console.error(`\n✗ nessuna location si chiama "${NAME}".\n`);
    console.error('  location visibili al service user:');
    for (const l of tutte) console.error(`    ${l.id}  ${JSON.stringify(l.name)}`);
    console.error('  Se il cliente è nuovo, verifica che l’utente di servizio sia aggiunto alla location.');
    process.exit(1);
  }
  if (trovate.length > 1) {
    console.error(`\n✗ ${trovate.length} location si chiamano "${NAME}":`);
    for (const l of trovate) console.error(`    ${l.id}`);
    console.error('\n  Usa --location-id per selezionare un ID esplicito.\n');
    process.exit(1);
  }
  loc = trovate[0];
}
if (!consentite.includes(loc.id)) {
  console.error(
    `\n✗ "${loc.name}" (${loc.id}) esiste, ma il service user non e' fra i suoi utenti.\n` +
    `  Aggiungi ${actorEmail} a quella location dal pannello agenzia, poi rilancia.\n`
  );
  process.exit(1);
}

const FROM_NAME = flag('from-name');
const FROM_EMAIL = flag('from-email');

if (existsSync(out)) {
  console.error(`\n✗ ${out} esiste gia'. Non lo sovrascrivo: contiene valori scelti da una persona.\n`);
  process.exit(1);
}

/*
 * GHL_PIT non c'e', e non e' una dimenticanza: verificato il 09/09/2026 che l'API
 * interna legge pipeline, tag e `customFields?model=all` con la sola sessione admin —
 * le tre cose per cui esiste `pit()`. Il PIT resta necessario solo dove il codice lo
 * chiama ancora (`src/setup/setup.mjs` in scrittura): se ti serve, aggiungilo a mano.
 */
const righe = [
  `# Cliente: ${loc.name} (location ${loc.id}).`,
  `# Scritto da scripts/resolve-client.mjs il ${new Date().toISOString().slice(0, 10)}:`,
  `# il location id è confermato da ${LOCATION_ID ? '/locations/{id}' : '/locations/search'}.`,
    `GHL_LOCATION_ID=${loc.id}`,
  `GHL_COMPANY_ID=${actorCompanyId}`,
  `GHL_USER_ID=${actorId}`,
  `GHL_EXPECTED_USER_EMAIL=${actorEmail}`,
  `GHL_EXPECTED_USER_ROLE=${actorRole}`,
    `GHL_APP_ORIGIN=https://${config().app_origin}`,
    '',
    '# Mittente delle email dei workflow. Obbligatorio prima di pubblicare; il draft puo\' lasciarlo vuoto.',
    '# NON e\' derivabile — nessuna API sa quale indirizzo il contatto deve leggere.',
    ...(FROM_NAME ? [`GHL_FROM_NAME=${FROM_NAME}`] : []),
    ...(FROM_EMAIL ? [`GHL_FROM_EMAIL=${FROM_EMAIL}`] : []),
    '',
  ];
writeFileSync(out, righe.join('\n'), { mode: 0o600, flag: 'wx' });

console.log(`\n✓ clients/${SLUG}.env`);
console.log(`  ${loc.name} → ${loc.id}`);
console.log(`  service user: ${actorEmail} (${consentite.length} location)`);
if (!FROM_NAME || !FROM_EMAIL) {
  console.log('\n⚠ mittente assente: il draft puo\' proseguire senza inventarlo; GHL_FROM_NAME e GHL_FROM_EMAIL vanno forniti prima di pubblicare.');
}
if (!claim.locations?.includes(loc.id)) {
  console.log(
    `\nnota: ${loc.id} NON e' nel claim "locations" del token, e va bene.\n` +
    `  Il claim e' vecchio e il refresh non lo aggiorna; l'autorita' e' roles.locationIds,\n` +
    `  che la elenca. Le letture su questa location rispondono 200 — verificato.`
  );
}
if (INBOX) {
  console.log('INTAKE_ACCESS ' + JSON.stringify({ locationId: loc.id, name: loc.name, companyId: actorCompanyId, actorId, actorEmail, actorRole }));
  process.exit(0);
}
console.log('\nManca la ratifica. Riga da aggiungere a locations.allow.json, a mano:\n');
console.log(JSON.stringify({ [loc.id]: {
  client: loc.name,
  note: `Cliente ${loc.name}. Location risolta ${LOCATION_ID ? 'per ID' : 'per nome'} da resolve-client.mjs.`,
  allowWrite: true,
  allowPublish: false,
  // probeAllowed apre sei script che creano e cancellano oggetti veri: mai su un cliente.
  probeAllowed: false,
  // La coda 01-da-implementare autorizza anche la riserva Ask AI in draft.
  laneAskAi: true,
  // soloSetupAllowed lascia passare setup --apply sapendo che la lane non proseguira':
  // e' una scelta di lasciare il cliente a meta', non un ripiego.
  soloSetupAllowed: false,
  specClients: [NAME || loc.name],
} }, null, 2).replace(/^\{\n|\n\}$/g, ''));
console.log('');
