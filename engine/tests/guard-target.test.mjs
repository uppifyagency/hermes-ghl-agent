import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertWriteAllowed, assertPublishAllowed, assertProbeAllowed, assertBrowserMutationAllowed,
  assertLaneCanFinish, assertUiReadTarget, assertCdpTarget } from '../src/ghl/guard.mjs';

const ROOT = mkdtempSync(join(tmpdir(), 'guard-target-'));
const EXPECTED = 'aBcDeFgHiJkLmNoPqRsT';
const OTHER = 'zYxWvUtSrQpOnMlKjIhG';
const WORKFLOW = 'workflow-id-long-but-not-a-location';
const TRIGGER = 'trigger-id-long-but-not-a-location';

writeFileSync(join(ROOT, 'locations.allow.json'), JSON.stringify({
  [EXPECTED]: { client: 'Acme Sailing', allowWrite: true, probeAllowed: true, laneAskAi: true },
  [OTHER]: { client: 'Altro Cliente', allowWrite: true },
}, null, 2));

const backend = 'https://backend.leadconnectorhq.com';
const services = 'https://services.leadconnectorhq.com';

function assertBlocked(fn, pattern) {
  assert.throws(fn, (error) => {
    assert.match(error.message, pattern);
    return true;
  });
}

test('un workflow/trigger id lungo non viene scambiato per una location', () => {
  assert.doesNotThrow(() => assertWriteAllowed(
    ROOT,
    'POST',
    `${backend}/workflow/${EXPECTED}/trigger/${TRIGGER}?workflowId=${WORKFLOW}`,
    EXPECTED,
  ));
});

test('location diversa nel path viene bloccata anche se è allowlisted', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'PUT', `${backend}/workflow/${OTHER}/${WORKFLOW}`, EXPECTED),
    /target location incoerente.*path segment workflow=.*zYxWvUtSrQpOnMlKjIhG/,
  );
});

test('location sconosciuta nel path viene bloccata prima della richiesta', () => {
  const unknown = 'UNLISTED_LOCATION_1234567890';
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'DELETE', `${backend}/locations/${unknown}/tags/123`, EXPECTED),
    /target location incoerente.*path segment locations=.*UNLISTED_LOCATION_1234567890/,
  );
});

test('location diversa in locationId query viene bloccata', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `${services}/opportunities/lost-reason?locationId=${OTHER}`, EXPECTED),
    /target location incoerente.*query locationId=.*zYxWvUtSrQpOnMlKjIhG/,
  );
});

test('location diversa in altId con altType location viene bloccata', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `${services}/payments/orders?altId=${OTHER}&altType=location`, EXPECTED),
    /target location incoerente.*query altId=.*zYxWvUtSrQpOnMlKjIhG/,
  );
});

test('location diversa in body annidato viene bloccata', () => {
  assertBlocked(
    () => assertWriteAllowed(
      ROOT,
      'PUT',
      `${backend}/workflow/${EXPECTED}/${WORKFLOW}`,
      EXPECTED,
      { payload: { location_id: OTHER } },
    ),
    /target location incoerente.*body \$\.payload\.location_id=.*zYxWvUtSrQpOnMlKjIhG/,
  );
});

test('raw mutation non può pubblicare workflow o attivare trigger', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'PUT', `${backend}/workflow/${EXPECTED}/${WORKFLOW}`, EXPECTED, { status: 'published' }),
    /status=published/,
  );
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `${backend}/workflow/${EXPECTED}/${WORKFLOW}/triggers`, EXPECTED, { active: true }),
    /attivare un trigger/,
  );
});

test('mutation senza target location esplicito viene bloccata', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `${backend}/global-mutation`, EXPECTED, { value: 'x' }),
    /senza target location esplicito/,
  );
});

test('locationIds nel body sono target espliciti', () => {
  assert.doesNotThrow(() => assertWriteAllowed(
    ROOT,
    'PUT',
    `${backend}/users/user-id`,
    EXPECTED,
    { locationIds: [EXPECTED] },
  ));
});

test('host non GHL viene bloccato per le mutazioni', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `https://evil.example/${EXPECTED}/write`, EXPECTED),
    /host non autorizzato/,
  );
});

test('company diversa in query o body viene bloccata', () => {
  assertBlocked(
    () => assertWriteAllowed(
      ROOT,
      'POST',
      `${backend}/workflow/${EXPECTED}?companyId=other-company`,
      EXPECTED,
      undefined,
      'company-test',
    ),
    /target company incoerente.*query companyId=.*other-company/,
  );
  assertBlocked(
    () => assertWriteAllowed(
      ROOT,
      'POST',
      `${backend}/workflow/${EXPECTED}`,
      EXPECTED,
      { context: { company_id: 'other-company' } },
      'company-test',
    ),
    /target company incoerente.*body \$\.context\.company_id=.*other-company/,
  );
});

test('UI read-only verifica origine HTTPS e location esatta', () => {
  assert.doesNotThrow(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://app.gohighlevel.com/v2/location/${EXPECTED}/automation/workflows`));
  assertBlocked(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://app.gohighlevel.com/v2/location/${OTHER}/automation/workflows`), /location/);
  assert.doesNotThrow(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://client-app-automation-workflows.leadconnectorhq.com/v2/location/${EXPECTED}/automation/workflows`));
  assertBlocked(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://evil.leadconnectorhq.com/v2/location/${EXPECTED}/automation/workflows`), /origine/);
  assertBlocked(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://app.gohighlevel.com/v2/location/${EXPECTED}/settings`), /pagina/);
  assertBlocked(() => assertUiReadTarget(EXPECTED, 'https://app.gohighlevel.com', `https://app.gohighlevel.com/v2/location/${EXPECTED}/automation/workflow/null`), /pagina/);
});

test('CDP resta confinato al loopback', () => {
  assert.doesNotThrow(() => assertCdpTarget('http://127.0.0.1:9222'));
  assert.doesNotThrow(() => assertCdpTarget('http://localhost:9222'));
  assertBlocked(() => assertCdpTarget('https://remote.example:9222'), /CDP BLOCCATO/);
});

test('publish resta bloccato finche allowPublish non e ratificato', () => {
  assertBlocked(
    () => assertPublishAllowed(ROOT, EXPECTED),
    /PUBBLICAZIONE BLOCCATA.*allowWrite=true e allowPublish=true/,
  );
});

test('probe richiede una ratifica esplicita della location di test', () => {
  assert.doesNotThrow(() => assertProbeAllowed(ROOT, EXPECTED));
  assertBlocked(() => assertProbeAllowed(ROOT, OTHER), /PROBE BLOCCATO/);
});

test('UI mutante: lane e probe chiedono campi diversi', () => {
  const file = join(ROOT, 'locations.allow.json');
  const lane = { scopo: 'lane' };
  const probe = { scopo: 'probe' };
  assert.doesNotThrow(() => assertBrowserMutationAllowed(ROOT, EXPECTED, lane));
  assert.doesNotThrow(() => assertBrowserMutationAllowed(ROOT, EXPECTED, probe));

  // laneAskAi apre la lane e NON i probe
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: true, laneAskAi: true } }));
  assert.doesNotThrow(() => assertBrowserMutationAllowed(ROOT, EXPECTED, lane));
  assertBlocked(() => assertBrowserMutationAllowed(ROOT, EXPECTED, probe), /UI MUTANTE BLOCCATA/);

  // e probeAllowed apre i probe e NON la lane: erano lo stesso campo fino al 21/09/2026,
  // e ratificarlo per far girare la lane su un cliente gli apriva anche sei script che
  // creano e cancellano oggetti veri sul suo CRM
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: true, probeAllowed: true } }));
  assert.doesNotThrow(() => assertBrowserMutationAllowed(ROOT, EXPECTED, probe));
  assertBlocked(() => assertBrowserMutationAllowed(ROOT, EXPECTED, lane), /UI MUTANTE BLOCCATA/);

  // senza allowWrite non passa nessuno dei due
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: false, laneAskAi: true, probeAllowed: true } }));
  assertBlocked(() => assertBrowserMutationAllowed(ROOT, EXPECTED, lane), /UI MUTANTE BLOCCATA/);
  assertBlocked(() => assertBrowserMutationAllowed(ROOT, EXPECTED, probe), /UI MUTANTE BLOCCATA/);

  // e chi non dichiara lo scopo ottiene il permesso piu' ristretto, non quello del cliente
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: true, laneAskAi: true } }));
  assertBlocked(() => assertBrowserMutationAllowed(ROOT, EXPECTED), /probeAllowed=true/);
});

test('la revoca allowWrite su disco vale dalla chiamata successiva', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-revocation-'));
  const file = join(dir, 'locations.allow.json');
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: true } }));
  assert.doesNotThrow(() => assertWriteAllowed(dir, 'POST', `${backend}/workflow/${EXPECTED}`, EXPECTED));
  writeFileSync(file, JSON.stringify({ [EXPECTED]: { client: 'Acme Sailing', allowWrite: false } }));
  assertBlocked(() => assertWriteAllowed(dir, 'POST', `${backend}/workflow/${EXPECTED}`, EXPECTED), /allowWrite non e' true/);
});

test('porta non standard viene bloccata per le mutazioni', () => {
  assertBlocked(
    () => assertWriteAllowed(ROOT, 'POST', `https://backend.leadconnectorhq.com:8443/workflow/${EXPECTED}`, EXPECTED),
    /host non autorizzato/,
  );
});

test('GET resta read-only ma resta confinata agli host GHL', () => {
  assert.doesNotThrow(() => assertWriteAllowed(ROOT, 'GET', `${backend}/read`, EXPECTED));
  assertBlocked(() => assertWriteAllowed(ROOT, 'GET', 'https://evil.example/read', EXPECTED), /host non autorizzato/);
});

/*
 * Il 21/09/2026 si e' visto che `setup --apply` poteva mutare il CRM di un cliente vero
 * e poi fermarsi, perche' il passo dopo pretende probeAllowed=true e nessun cliente vero
 * ce l'ha. Il cliente restava con pipeline e campi nuovi e zero automazioni, e i tag non
 * si cancellano. Questi test tengono chiuso quel cancello.
 */
test('setup a meta: senza laneAskAi la coppia non parte', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({
    LOC_VERA: { client: 'Cliente Vero', allowWrite: true, laneAskAi: false },
    LOC_TEST: { client: 'test', allowWrite: true, laneAskAi: true },
  }));
  // la location di prova completa la lane: passa
  assert.doesNotThrow(() => assertLaneCanFinish(dir, 'LOC_TEST'));
  // il cliente vero no: si ferma PRIMA di scrivere
  assertBlocked(() => assertLaneCanFinish(dir, 'LOC_VERA'), /SETUP A META' BLOCCATO/);
  // il messaggio deve dire come uscirne per la via legittima
  assert.throws(() => assertLaneCanFinish(dir, 'LOC_VERA'), /laneAskAi=true in locations.allow.json/);
  /*
   * E non deve nominare `--solo-setup`. Il flag esiste, ma un cancello che pubblicizza
   * il proprio bypass insegna ad aggirarlo. Il flag non esiste piu': la via d'uscita e'
   * il campo soloSetupAllowed, che sta nel file e non in process.argv.
   */
  assert.throws(() => assertLaneCanFinish(dir, 'LOC_VERA'), (e) => {
    assert.doesNotMatch(e.message, /--solo-setup/, 'il messaggio non deve insegnare il bypass');
    return true;
  });
});

test('setup a meta: una location sconosciuta e bloccata, non ignorata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-ignota-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({}));
  assertBlocked(() => assertLaneCanFinish(dir, 'MAI_VISTA'), /SETUP A META' BLOCCATO/);
});

test('setup a meta: allowWrite da solo non basta, e nemmeno probeAllowed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-write-'));
  const file = join(dir, 'locations.allow.json');
  writeFileSync(file, JSON.stringify({ LOC: { client: 'C', allowWrite: true } }));
  assertBlocked(() => assertLaneCanFinish(dir, 'LOC'), /SETUP A META' BLOCCATO/);
  writeFileSync(file, JSON.stringify({ LOC: { client: 'C', allowWrite: true, probeAllowed: true } }));
  assertBlocked(() => assertLaneCanFinish(dir, 'LOC'), /SETUP A META' BLOCCATO/);
});

test('setup a meta: soloSetupAllowed e la via d\'uscita, e sta nel file non in argv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-solo-'));
  const file = join(dir, 'locations.allow.json');
  writeFileSync(file, JSON.stringify({ LOC: { client: 'C', allowWrite: true, laneAskAi: false, soloSetupAllowed: true } }));
  /*
   * Prima era il flag `--solo-setup`. process.argv e' la superficie che un agent
   * controlla da solo; locations.allow.json e' hashato dal monitor del cron, quindi
   * ratificarlo lascia traccia e sveglia il turno.
   */
  assert.doesNotThrow(() => assertLaneCanFinish(dir, 'LOC'));
});

/*
 * Dal 24/09/2026: Hermes torna sulla lane API (`implement --apply`, che scrive i
 * workflow via `ghl()`/allowWrite, non via UI). Anche se un cliente autorizzato dalla
 * coda ha `laneAskAi: true`, il setup sceglie esplicitamente la lane API: `lane: 'api'`
 * dice al cancello quale coppia sta per seguire.
 */
test('setup a meta, lane api: allowWrite basta, laneAskAi non serve', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-api-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({
    LOC: { client: 'Cliente Nuovo', allowWrite: true, laneAskAi: false },
  }));
  // la lane askai (il default della funzione) si ferma ancora: nessuna regressione.
  assertBlocked(() => assertLaneCanFinish(dir, 'LOC'), /SETUP A META' BLOCCATO/);
  // la lane api invece passa: il passo dopo scrive via API, non via UI.
  assert.doesNotThrow(() => assertLaneCanFinish(dir, 'LOC', { lane: 'api' }));
});

test('setup a meta, lane api: senza allowWrite si ferma comunque, e nomina il passo giusto', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-api-write-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({
    LOC: { client: 'C', allowWrite: false, laneAskAi: false },
  }));
  assertBlocked(() => assertLaneCanFinish(dir, 'LOC', { lane: 'api' }), /SETUP A META' BLOCCATO/);
  assert.throws(() => assertLaneCanFinish(dir, 'LOC', { lane: 'api' }), /passo dopo \(implement/);
  assert.throws(() => assertLaneCanFinish(dir, 'LOC', { lane: 'api' }), /allowWrite=true in locations\.allow\.json/);
});

test('setup a meta, lane api: una location sconosciuta e bloccata, non ignorata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-api-ignota-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({}));
  assertBlocked(() => assertLaneCanFinish(dir, 'MAI_VISTA', { lane: 'api' }), /SETUP A META' BLOCCATO/);
});

test('setup a meta, lane api: soloSetupAllowed resta la via d\'uscita', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lane-api-solo-'));
  writeFileSync(join(dir, 'locations.allow.json'), JSON.stringify({
    LOC: { client: 'C', allowWrite: false, soloSetupAllowed: true },
  }));
  assert.doesNotThrow(() => assertLaneCanFinish(dir, 'LOC', { lane: 'api' }));
});

test('wallet: la ricarica della location passa, quella di un altra location e il wallet agency no', () => {
  const wallet = `${services}/saas_wallet_service/location-wallet`;
  const body = { autoRechargeAmount: 50, rechargeThresholdBalance: 0, isAutoRechargeEnabled: true };
  assert.doesNotThrow(() => assertWriteAllowed(ROOT, 'POST', `${wallet}/${EXPECTED}`, EXPECTED, body));
  assertBlocked(() => assertWriteAllowed(ROOT, 'POST', `${wallet}/${OTHER}`, EXPECTED, body), /target location incoerente/);
  assertBlocked(() => assertWriteAllowed(ROOT, 'PUT', `${services}/saas_service/company-wallet/LOC00000000000000004`, EXPECTED,
    { autoRechargeAmount: 50, rechargeThresholdBalance: 0 }), /senza target location esplicito/);
});

test('opportunita multiple: il PUT su services /locations/{id} della location passa, quello di un altra no', () => {
  const body = { allowDuplicateOpportunity: true };
  assert.doesNotThrow(() => assertWriteAllowed(ROOT, 'PUT', `${services}/locations/${EXPECTED}`, EXPECTED, body));
  assertBlocked(() => assertWriteAllowed(ROOT, 'PUT', `${services}/locations/${OTHER}`, EXPECTED, body), /target location incoerente/);
});
