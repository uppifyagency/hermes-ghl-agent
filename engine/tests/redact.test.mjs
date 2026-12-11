import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactBrowserBody, redactBrowserUrl } from '../src/redact.mjs';

test('browser redaction: query, token JSON, fileUrl e email non restano nell artifact', () => {
  assert.equal(redactBrowserUrl('https://app.gohighlevel.com/v2/location/loc/automation/workflows?token-id=secret&foo=bar'), 'https://app.gohighlevel.com/v2/location/loc/automation/workflows');
  const body = redactBrowserBody('{"token-id":"secret","id_token":"secret2","token":{"value":"secret3"},"fileUrl":"https://storage.test/blob?token=secret4","code":"abc","state":"xyz","email":"person@example.test","nested":{"password":"pw"}}');
  assert.doesNotMatch(body, /secret|secret2|secret3|person@example\.test|"pw"|abc|xyz/);
  assert.match(body, /REDACTED|EMAIL/);
});

test('browser redaction: keep lascia intatto uno state oggetto, non uno state stringa', () => {
  const body = JSON.parse(redactBrowserBody(
    '{"sessionId":"v3-x","state":{"actionConfigs":{"custom_code":{"type":"custom_code"},"update_affiliate":{"attributes":{"affiliate_state":"active"}}},"mail":"a@b.it"}}',
    Infinity,
    { keep: ['state'] },
  ));
  assert.equal(body.sessionId, '[REDACTED]');
  assert.deepEqual(body.state.actionConfigs.custom_code, { type: 'custom_code' });
  assert.equal(body.state.actionConfigs.update_affiliate.attributes.affiliate_state, 'active');
  assert.equal(body.state.mail, '[EMAIL]');
  assert.equal(JSON.parse(redactBrowserBody('{"state":"xyz"}', Infinity, { keep: ['state'] })).state, '[REDACTED]');
});
