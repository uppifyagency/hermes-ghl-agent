import { test } from 'node:test';
import assert from 'node:assert/strict';
import { senderConfig } from '../src/run/sender.mjs';

test('sender draft: mittente completo viene conservato', () => {
  const result = senderConfig({
    fromName: 'Bluebird-movers',
    fromEmail: 'info@example.com',
    client: 'bluebird-movers',
  });
  assert.deepEqual(result.missing, []);
  assert.equal(result.fromName, 'Bluebird-movers');
  assert.equal(result.fromEmail, 'info@example.com');
  assert.deepEqual(result.questions, []);
});

test('sender draft: dati mancanti vengono omessi e diventano domande', () => {
  const result = senderConfig({ client: 'bluebird-movers' });
  assert.deepEqual(result.missing, ['GHL_FROM_NAME', 'GHL_FROM_EMAIL']);
  assert.equal(result.fromName, undefined);
  assert.equal(result.fromEmail, undefined);
  assert.equal(result.questions.length, 2);
  assert.match(result.questions[1], /GHL_FROM_EMAIL/);
});

test('sender draft: marker DA CONFERMARE non viene trattato come indirizzo reale', () => {
  const result = senderConfig({
    fromName: 'Bluebird-movers',
    fromEmail: '[[DA CONFERMARE: indirizzo mittente di Bluebird-movers]]',
    client: 'bluebird-movers',
  });
  assert.deepEqual(result.missing, ['GHL_FROM_EMAIL']);
  assert.equal(result.fromEmail, undefined);
});