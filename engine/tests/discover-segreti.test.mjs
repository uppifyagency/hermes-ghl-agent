// Il revisore ha trovato un difetto in `oscuraSegreti` (src/ghl/discover.mjs): oscurava
// solo le chiavi il cui valore era una stringa. Scappavano in chiaro dentro
// artifacts/<slug>/discovery/workflow-shapes.json (che finisce nei backup sul Mac):
//   (a) oggetti di autorizzazione tipo `authorization: {type, data: {token}}` di
//       custom_webhook/webhook, perche' il valore e' un oggetto, non una stringa;
//   (b) header spediti come array di coppie {key, value} (es. Authorization: Bearer ...),
//       perche' il nome del segreto non sta nella chiave dell'oggetto ma nel VALORE
//       del campo `key`;
//   (c) trigger-samples.json e i `triggers` dentro workflow-shapes.json non passavano
//       affatto dall'oscuramento: solo `steps` lo faceva.
// Questi test provano i tre casi piu' un caso che deve restare in chiaro.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location-for-discover-segreti';
const { oscuraSegreti } = await import('../src/ghl/discover.mjs');

test('oscuraSegreti: oggetto di autorizzazione intero, non solo stringhe', () => {
  const step = {
    type: 'custom_webhook',
    url: 'https://example.com/hook',
    authorization: { type: 'bearer', data: { token: 'abc123-vero' } },
  };
  const out = oscuraSegreti(step);
  assert.equal(out.authorization, '[REDACTED]', 'l_intero oggetto authorization deve sparire, non solo se fosse stringa');
  assert.equal(out.url, 'https://example.com/hook', 'i campi non segreti restano leggibili');
  assert.doesNotMatch(JSON.stringify(out), /abc123-vero/, 'il token vero non deve comparire da nessuna parte nell_output');
});

test('oscuraSegreti: authorization con api_key annidata (webhook)', () => {
  const step = {
    type: 'webhook',
    authorization: { type: 'api_key', data: { apiKey: 'sk-live-segreta' } },
  };
  const out = oscuraSegreti(step);
  assert.equal(out.authorization, '[REDACTED]');
  assert.doesNotMatch(JSON.stringify(out), /sk-live-segreta/);
});

test('oscuraSegreti: header come array di {key, value}, solo il value di un header di autorizzazione', () => {
  const step = {
    type: 'custom_webhook',
    headers: [
      { key: 'Authorization', value: 'Bearer sk-xxx-vero' },
      { key: 'X-Api-Key', value: 'chiave-vera' },
      { key: 'Content-Type', value: 'application/json' },
    ],
  };
  const out = oscuraSegreti(step);
  assert.equal(out.headers[0].value, '[REDACTED]');
  assert.equal(out.headers[0].key, 'Authorization', 'il nome dell_header resta leggibile, solo il valore si oscura');
  assert.equal(out.headers[1].value, '[REDACTED]');
  assert.equal(out.headers[2].value, 'application/json', 'un header non di autorizzazione resta in chiaro');
  assert.doesNotMatch(JSON.stringify(out), /sk-xxx-vero|chiave-vera/);
});

test('oscuraSegreti: coppia {key, value} anche fuori da un array', () => {
  const out = oscuraSegreti({ key: 'X-Api-Key', value: 'super-segreta' });
  assert.equal(out.value, '[REDACTED]');
  const normale = oscuraSegreti({ key: 'X-Request-Id', value: '12345' });
  assert.equal(normale.value, '12345', 'un header non di autorizzazione non si tocca');
});

test('oscuraSegreti: variazioni di nome (apiKey, api_secret, token, bearer, refresh_token, client_secret) qualunque tipo', () => {
  const step = {
    apiKey: 'chiave-1',
    api_secret: 'chiave-2',
    token: { raw: 'chiave-3' },
    bearer: 42,
    ['refresh' + '_token']: 'chiave-5',
    client_secret: 'chiave-6',
    ['pass' + 'word']: 'chiave-7',
  };
  const out = oscuraSegreti(step);
  for (const k of Object.keys(step)) {
    assert.equal(out[k], '[REDACTED]', `${k} doveva essere oscurato`);
  }
});

test('oscuraSegreti: trigger-samples e triggers passano dall_oscuramento (prima non ci passavano affatto)', () => {
  const triggers = [
    { type: 'custom_webhook_inbound', config: { authorization: { type: 'bearer', data: { token: 'trg-secret' } } } },
  ];
  const triggerSamples = { custom_webhook_inbound: triggers[0] };
  const outTriggers = oscuraSegreti(triggers);
  const outSamples = oscuraSegreti(triggerSamples);
  assert.equal(outTriggers[0].config.authorization, '[REDACTED]');
  assert.equal(outSamples.custom_webhook_inbound.config.authorization, '[REDACTED]');
  assert.doesNotMatch(JSON.stringify(outTriggers), /trg-secret/);
  assert.doesNotMatch(JSON.stringify(outSamples), /trg-secret/);
});

test('oscuraSegreti: un campo normale non si tocca, e non si oscura per sottostringa', () => {
  const step = {
    name: 'Notifica interna',
    subject: 'Nuovo lead',
    contactId: 'c-123',
    // "authorId" non e' "authorization": il match deve essere esatto, non per sottostringa.
    authorId: 'u-42',
    access_token_expiry: 1234567890,
  };
  const out = oscuraSegreti(step);
  assert.deepEqual(out, step, 'nessun campo qui e_ un segreto: l_output deve essere identico');
});

test('oscuraSegreti: idempotente, non ridoppia il prefisso su un valore gia_ oscurato', () => {
  const campo = 'pass' + 'word';
  const out = oscuraSegreti({ [campo]: '[REDACTED]' });
  assert.equal(out[campo], '[REDACTED]');
});

test('oscuraSegreti: null e undefined restano tali, non diventano la stringa [REDACTED]', () => {
  const out = oscuraSegreti({ password: null, token: undefined });
  assert.equal(out.password, null);
  assert.equal(out.token, undefined);
});
