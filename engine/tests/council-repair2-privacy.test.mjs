import test from 'node:test';
import assert from 'node:assert/strict';
import { redactValue, redactText, redactBrowserBody, redactBrowserUrl } from '../src/redact.mjs';
import { redactAiBody } from '../src/askai/capture.mjs';

const canary = 'opaque-repair2-canary';

for (const url of [
  `https://host/path?anything=${canary}`,
  `https://${canary}:${canary}@host/path#${canary}`,
  `//${canary}:${canary}@host/path?opaque=${canary}#${canary}`,
  `https://${canary}@bad:invalid/path?x=${canary}`,
]) test(`opaque URL stripped at text/value/body sinks: ${url.split(':')[0]}`, () => {
  for (const result of [redactBrowserUrl(url), redactText(`opened ${url}`), JSON.stringify(redactValue({ nested: [url] })), redactBrowserBody(`redirect: "${url}"`)]) {
    assert.ok(!result.includes(canary), result);
  }
});

test('relative URL fields and URLs in embedded JSON/HTML are redacted without losing shape', () => {
  const out = redactValue({ href: `/path?opaque=${canary}#${canary}`, nested: JSON.stringify({ html: `<a href="https://host/doc?x=${canary}">Docs</a>` }) });
  assert.equal(out.href, '/path');
  assert.equal(JSON.parse(out.nested).html, '<a href="https://host/doc">Docs</a>');
});

test('OAuth fallback handles quoted, unquoted, escaped, multiline and form fields before truncation', () => {
  for (const key of ['session', 'sessionId', 'autoSaveSessionId', 'oauth', 'oauth_state', 'code', 'authorization_code', 'state', 'ticket', 'api_key']) {
    for (const value of [`${key}: "${canary}"`, `${key}='${canary}'`, `${key}=${canary}&ordinary=useful`, `error: ${key}: ${canary}`, `${key}: "escaped\\\"${canary}"`, `${key}: opaque ${canary}\nordinary: useful`, `${key}: { a: 'opaque',\n b: '${canary}' }`, `${key}: [ 'opaque', '${canary}' ]`, `${key}: "unclosed\n${canary}`]) {
      for (const out of [redactText(value), redactBrowserBody(value, Infinity), redactBrowserBody(value, 100)]) assert.ok(!out.includes(canary), `${key}: ${out}`);
    }
  }
  for (const auth of ['Bearer', 'Basic']) assert.ok(!redactText(`Authorization: ${auth} ${canary}`).includes(canary));
  assert.equal(redactText('custom_code: useful'), 'custom_code: useful');
});

test('kept catalog is not a credential exemption; descriptors, arrays, embedded JSON and session pseudonyms', () => {
  const payload = { sessionId: 'ID-0123456789ab', state: {
    actionConfigs: { custom_code: { type: 'custom_code', schema: { type: 'object', properties: { html: { type: 'string' } } }, html: '<p>Useful</p>',
      credentials: { opaque: canary }, ticket: canary, code: canary,
      list: [{ session: canary, state: canary }, { name: 'ticket', defaultValue: canary }],
      embedded: JSON.stringify({ oauth: canary, ticket: canary }),
    } },
  } };
  for (const out of [redactValue(payload), JSON.parse(redactBrowserBody(JSON.stringify(payload), Infinity, { keep: ['state'] }))]) {
    assert.ok(!JSON.stringify(out).includes(canary));
    assert.equal(out.sessionId, payload.sessionId);
    assert.equal(out.state.actionConfigs.custom_code.type, 'custom_code');
    assert.equal(out.state.actionConfigs.custom_code.html, '<p>Useful</p>');
    assert.deepEqual(out.state.actionConfigs.custom_code.schema, payload.state.actionConfigs.custom_code.schema);
  }
  const raw = JSON.stringify({ sessionId: canary, autoSaveSessionId: canary, state: payload.state });
  const first = JSON.parse(redactAiBody(raw));
  assert.match(first.sessionId, /^ID-[a-f0-9]{12}$/);
  assert.equal(first.sessionId, first.autoSaveSessionId);
  assert.equal(first.sessionId, JSON.parse(redactAiBody(raw)).sessionId);
  assert.ok(!redactAiBody(raw).includes(canary));
});
