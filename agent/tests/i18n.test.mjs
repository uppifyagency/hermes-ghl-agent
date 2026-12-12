// Messages people read: English default, Italian with `language: it`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, messageKeys, msg, formatDate } from '../src/i18n.mjs';
import { corpoSlack } from '../src/turno/messaggio-slack.mjs';
import { resolveReviewRecipient } from '../src/turno/notify-review.mjs';
import { ATTESE } from '../src/turno/attese.mjs';

test('every message exists in both languages', () => {
  assert.deepEqual(LANGUAGES, ['en', 'it']);
  assert.deepEqual(messageKeys('en'), messageKeys('it'));
  for (const row of Object.values(ATTESE).filter(r => r.slack)) assert.deepEqual(Object.keys(row.slack).sort(), ['en', 'it']);
});

test('delivery message in English: clean, to check, partial', () => {
  const link = 'https://drive.example/review';
  assert.equal(corpoSlack({ cliente: "Acme Dental's Account" }, { esito: 'pulita', attesi: 1, link }, { lang: 'en' }),
    `Acme Dental: the automation is ready, still off.\n\nStart here (2 minutes): open the review.\n${link}`);
  assert.match(corpoSlack({ cliente: 'Acme Dental' }, { esito: 'da-controllare', stato: '## Stato: 2/3 conformi', attesi: 3, link }, { lang: 'en' }),
    /^Acme Dental: the delivery needs checking\.\nStato: 2\/3 conformi\n\nStart here \(2 minutes\): open the review and read the status at the top\./);
  const handoff = { expected: 3, saved: 2, residui: [{ name: 'Follow-up', attesa: 'drift' }] };
  assert.equal(corpoSlack({ cliente: 'Acme Dental', humanHandoff: handoff }, { esito: 'parziale', attesi: 3, link }, { lang: 'en' }), [
    'Acme Dental: 2 automations of 3 are written to the CRM, still off.', '', 'Start here (2 minutes): open the review and read "Follow-up".', link,
    '', 'This one is missing:', '1. Follow-up: someone changed it after us: we left it as it is.'].join('\n'));
});

test('the same delivery in Italian', () => {
  const handoff = { expected: 3, saved: 2, residui: [{ name: 'Follow-up', attesa: 'drift' }] };
  assert.match(corpoSlack({ cliente: 'Acme Dental', humanHandoff: handoff }, { esito: 'parziale', attesi: 3, link: 'L' }, { lang: 'it' }),
    /^Acme Dental: 2 automazioni su 3 sono scritte nel CRM, ancora spente\.\n\nInizia da qui \(2 minuti\)/);
});

test('review notes follow the language; an English brief names its strategic consultant', async () => {
  const slack = { canWrite: () => true, trovaPersona: async name => ({ persona: { id: 'U1', nome: name, dmChannelId: 'D1' } }) };
  const en = await resolveReviewRecipient({ slack, documento: 'Acme Dental\n\nStrategic consultant: Ada Neri\n', lang: 'en' });
  assert.equal(en.note, 'strategic consultant: Ada Neri (U1). Notified in the delivery channel and by direct message.');
  const it = await resolveReviewRecipient({ slack, documento: 'Consulente strategico: Ada Neri', lang: 'it' });
  assert.match(it.note, /^consulente strategico: Ada Neri \(U1\)\. Notifica nel canale delivery/);
  const open = await resolveReviewRecipient({ slack, documento: 'Strategic consultant: see [Q1]', lang: 'en' });
  assert.equal(open.persona, null, 'an open question is not a person');
});

test('alerts and dates', () => {
  assert.match(msg('alert.tickFailed', { slug: 'acme', errore: 'boom' }, 'en'), /^# Worker: tick failed on `acme`\n\nboom/);
  assert.match(msg('alert.tickFailed', { slug: 'acme', errore: 'boom' }, 'it'), /^# Turno: giro fallito su `acme`/);
  assert.equal(formatDate('2026-12-01T23:30:00Z', { lang: 'en', timeZone: 'Europe/Rome' }), '02/12/2026');
  assert.equal(formatDate('2026-12-01T23:30:00Z', { lang: 'it', timeZone: 'UTC' }), '01/12/2026');
  assert.throws(() => msg('nope', null, 'en'), /missing/);
});
