import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location-for-run';
process.env.GHL_FROM_NAME = 'Fixture';
process.env.GHL_FROM_EMAIL = 'fixture@example.invalid';
const { tipiMancanti, tipiInPiu } = await import('../src/run/run.mjs');

const attesi = [{ type: 'contact_tag' }, { type: 'payment_received' }, { type: 'contact_tag' }];

test('trigger multiset: duplicati, mancanti ed extra sono distinti', () => {
  assert.deepEqual(tipiMancanti(attesi, [
    { type: 'contact_tag' },
    { type: 'contact_tag' },
    { type: 'wrong' },
  ]), ['payment_received']);
  assert.deepEqual(tipiInPiu(attesi, [
    { type: 'contact_tag' },
    { type: 'contact_tag' },
    { type: 'wrong' },
  ]), ['wrong']);
  assert.deepEqual(tipiMancanti(attesi, attesi), []);
  assert.deepEqual(tipiInPiu(attesi, attesi), []);
});
