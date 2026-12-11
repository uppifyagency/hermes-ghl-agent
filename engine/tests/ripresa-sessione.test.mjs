// Quando un refresh fallito deve diventare un nuovo login, e quando no.
//
// E' la decisione che tiene in piedi l'autonomia: sbagliarla da una parte ferma il cron
// con un consiglio che nessuno puo' seguire ("apri il browser"), sbagliarla dall'altra
// brucia un codice di verifica per una quota che sarebbe passata da sola in un minuto.
import { strict as assert } from 'node:assert';
import test from 'node:test';

// `client.mjs` pretende una location gia' all'import: e' la guardia che impedisce di
// scrivere nel CRM sbagliato, e vale anche qui. L'import deve quindi essere dinamico —
// gli import statici sono issati e girerebbero PRIMA di questa riga.
process.env.GHL_LOCATION_ID = 'fixture-location-per-ripresa-sessione';

const { refreshTokenMorto } = await import('../src/ghl/client.mjs');

test('refresh token morto: invalid_grant e TOKEN_EXPIRED autorizzano un nuovo login', () => {
  assert.equal(refreshTokenMorto('refresh token Firebase fallito (400).\n{"error":"invalid_grant"}'), true);
  assert.equal(refreshTokenMorto('{"error":{"message":"TOKEN_EXPIRED"}}'), true);
  // Google alterna maiuscole e minuscole fra i due campi della stessa risposta.
  assert.equal(refreshTokenMorto('Invalid_Grant'), true);
});

test('quota al minuto: un 429 NON deve rifare il login', () => {
  // Passa da se'. Un login qui consuma un OTP e non risolve niente.
  const quota = 'refresh token Firebase fallito (429).\n'
    + '{"error":{"message":"Quota exceeded for quota metric \'Token exchange\' per minute"}}';
  assert.equal(refreshTokenMorto(quota), false);
});

test('altri guasti restano guasti: non si mascherano con un login', () => {
  assert.equal(refreshTokenMorto('refresh token Firebase fallito (500).'), false);
  assert.equal(refreshTokenMorto('fetch failed: ECONNRESET'), false);
  assert.equal(refreshTokenMorto('refreshToken/apiKey assenti in .ghl-session.json'), false);
});

test('un messaggio assente non e\' un permesso', () => {
  assert.equal(refreshTokenMorto(undefined), false);
  assert.equal(refreshTokenMorto(null), false);
  assert.equal(refreshTokenMorto(''), false);
});
