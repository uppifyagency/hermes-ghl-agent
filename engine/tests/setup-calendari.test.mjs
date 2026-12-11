// Il corpo del calendario che `setup` manda al server, senza toccare il server.
//
// Due campi qui dentro non sono preferenze: sono la differenza fra un calendario che
// prende prenotazioni e uno che non le prende.
//
//   `calendarType`  su 'event' il server SCARTA `teamMembers` rispondendo 201, e il
//                   calendario nasce senza nessuno assegnato (provato il 22/09/2026,
//                   `knowledge/trappole/verdetti-sbagliati.md` §12). Il default e'
//                   `round_robin` per questo.
//   `openHours`     un calendario senza fasce non mostra slot. Il default e' lun-ven 9-18,
//                   ma le ore vanno lette dallo spec, non inventate qui.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Prima dell'import: `client.mjs` legge GHL_LOCATION_ID al caricamento e si rifiuta di
// partire senza. Qui non si parla col server, ma la catena di import ci passa lo stesso.
process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0002';
const { corpoCalendario, orariCalendario } = await import('../src/setup/setup.mjs');

test('lo slug esplicito raggiunge il payload di creazione', () => {
  assert.equal(corpoCalendario({ name: 'Consulenza', slug: 'consulenza-prova' }, []).widgetSlug, 'consulenza-prova');
});

test('il tipo di default e\' round_robin: su event l\'assegnatario sparirebbe', () => {
  const corpo = corpoCalendario({ name: 'Consulenza' }, ['u1']);
  assert.equal(corpo.calendarType, 'round_robin');
  assert.equal(corpo.teamMembers.length, 1);
  assert.equal(corpo.teamMembers[0].userId, 'u1');
  assert.equal(corpo.teamMembers[0].isPrimary, true);
});

test('senza utenti risolti il campo teamMembers non viene proprio inviato', () => {
  const corpo = corpoCalendario({ name: 'Consulenza' }, []);
  assert.ok(!('teamMembers' in corpo), 'un array vuoto verrebbe riletto come 0 e segnalato come differenza');
});

test('la durata dello spec finisce su slot e intervallo', () => {
  const corpo = corpoCalendario({ name: 'Call', duration_minutes: 45 }, []);
  assert.equal(corpo.slotDuration, 45);
  assert.equal(corpo.slotInterval, 45);
  assert.equal(corpo.slotDurationUnit, 'mins');
});

test('l\'intervallo si puo\' staccare dalla durata, il margine e\' zero se non lo chiedi', () => {
  const corpo = corpoCalendario({ name: 'Call', duration_minutes: 30, interval_minutes: 60 }, []);
  assert.equal(corpo.slotInterval, 60);
  assert.equal(corpo.slotBuffer, 0);
});

test('le fasce orarie: un giorno per voce, ore e minuti separati', () => {
  const ore = orariCalendario({ days: [1, 3], from: '08:30', to: '17:00' });
  assert.equal(ore.length, 2);
  assert.deepEqual(ore[0].daysOfTheWeek, [1]);
  assert.deepEqual(ore[0].hours[0], { openHour: 8, openMinute: 30, closeHour: 17, closeMinute: 0 });
  assert.deepEqual(ore[1].daysOfTheWeek, [3]);
});

test('senza fasce dichiarate: lunedi-venerdi 9-18, non un calendario muto', () => {
  const corpo = corpoCalendario({ name: 'Call' }, []);
  assert.equal(corpo.openHours.length, 5);
  assert.equal(corpo.openHours[0].hours[0].openHour, 9);
  assert.equal(corpo.openHours[4].hours[0].closeHour, 18);
  assert.equal(corpo.isActive, true);
});
