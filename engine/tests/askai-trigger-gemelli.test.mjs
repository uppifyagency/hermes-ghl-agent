// Due o piu' trigger dello stesso tipo: GHL li rilegge in un ordine suo. Dati inventati, forme rilette dal server.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location';
const { confrontaSostanza, SENZA_RICHIESTA, descriviPerdite } = await import('../src/askai/sostanza.mjs');

const passi = [{ id: 'a1', type: 'add_notes', name: 'Nota', attributes: { html: 'ciao' } }];
const cambia = (nome, campo, extra = {}) => ({ type: 'contact_changed', name: nome,
  conditions: [{ field: `contact.${campo}`, operator: 'has-changed', title: campo, type: 'input' }], ...extra });
const risposta = (nome, canale, extra = {}) => ({ type: 'customer_reply', name: nome,
  conditions: [{ field: 'message.type', operator: '==', value: canale, title: 'Reply channel', type: 'select' }], ...extra });
/** Come rilegge il server: id del trigger e della condizione suoi, valore vuoto esplicito. */
const riletto = (t, id) => ({ ...structuredClone(t), id, conditions: t.conditions.map((c, i) => ({ value: '', ...c, id: `${id}-c${i}` })) });
const confronta = (chiesti, letti) => confrontaSostanza({ actions: passi, triggers: chiesti },
  { status: 'draft', templates: structuredClone(passi), triggers: letti, settings: {} }, SENZA_RICHIESTA);

test('trigger dello stesso tipo riletti in un altro ordine sono gli stessi trigger', () => {
  const chiesti = [cambia('Telefono nuovo', 'phone'), { type: 'contact_created', name: 'Creato', conditions: [] }, cambia('Email nuova', 'email')];
  const letti = [riletto(chiesti[2], 't2'), riletto(chiesti[1], 't1'), riletto(chiesti[0], 't0')];
  const c = confronta(chiesti, letti);
  assert.equal(c.esito, 'conforme', descriviPerdite(c));

  const canali = [risposta('WhatsApp', 19), risposta('Instagram', 18), risposta('Messenger', 11)];
  const r = confronta(canali, [riletto(canali[2], 'x'), riletto(canali[0], 'y'), riletto(canali[1], 'z')]);
  assert.equal(r.esito, 'conforme', descriviPerdite(r));
});

test('un filtro cambiato davvero resta una perdita, e nomina solo il trigger cambiato', () => {
  const canali = [risposta('WhatsApp', 19), risposta('Instagram', 18), risposta('Messenger', 11)];
  const c = confronta(canali, [riletto(canali[2], 'x'), riletto(risposta('WhatsApp', 19), 'y'), riletto(risposta('Instagram', 5), 'z')]);
  assert.deepEqual(c.differenze.filter(d => d.classe === 'perdita').map(d => [d.regola, (d.candidato ?? d.server).value]),
    [['condizione-persa', 18], ['condizione-aggiunta', 5]]);
});

test('un gemello in meno o in piu\' sul server resta una perdita', () => {
  const due = [cambia('Telefono', 'phone'), cambia('Email', 'email')];
  const regole = c => c.differenze.filter(d => d.classe === 'perdita').map(d => d.regola);
  assert.deepEqual(regole(confronta(due, [riletto(due[1], 'e')])), ['trigger-assente']);
  assert.deepEqual(regole(confronta([due[0]], [riletto(due[1], 'e'), riletto(due[0], 'p')])), ['trigger-non-chiesto']);
  assert.deepEqual(regole(confronta(due, [riletto(due[1], 'e'), riletto(due[1], 'e2')])).filter(r => r !== 'contenuto-cambiato'), ['condizione-persa', 'condizione-aggiunta']);
});

test('con gli id nel candidato, due trigger che si scambiano il filtro sono una perdita: un ramo li cita per id', () => {
  const chiesti = [cambia('Telefono', 'phone', { id: 't0' }), cambia('Email', 'email', { id: 't1' })];
  assert.equal(confronta(chiesti, [riletto(chiesti[1], 't1'), riletto(chiesti[0], 't0')]).esito, 'conforme');
  assert.equal(confronta(chiesti, [riletto(chiesti[1], 't0'), riletto(chiesti[0], 't1')]).esito, 'perdita');
});

test('"has-changed" e\' completa senza valore; una condizione che confronta un valore vuoto no', () => {
  const t = cambia('Telefono', 'phone');
  assert.deepEqual(confronta([t], [riletto(t, 't0')]).daScegliere, []);
  const vuoto = { ...t, conditions: [{ ...t.conditions[0], operator: '==' }] };
  assert.deepEqual(confronta([vuoto], [riletto(vuoto, 't0')]).daScegliere.map(d => d.regola), ['vuoto-sul-server', 'requisito-registro']);
  const senzaCampo = { ...t, conditions: [{ ...t.conditions[0], field: '' }] };
  assert.ok(confronta([senzaCampo], [riletto(senzaCampo, 't0')]).daScegliere.some(d => d.regola === 'requisito-registro'));
});

test('un gemello generico cede la copia a quello che combacia solo con lei', () => {
  const generico = { type: 'customer_reply', conditions: [{ field: 'message.type', operator: '==', title: 'Reply channel', type: 'select' }] };
  const preciso = risposta('WhatsApp', 19);
  const letti = [riletto(preciso, 'a'), riletto(risposta('Instagram', 18), 'b')];
  for (const chiesti of [[generico, preciso], [preciso, generico]]) assert.equal(confronta(chiesti, letti).esito, 'conforme');
  // Catena: ognuno dei primi due si sposta di un posto perche' il terzo ha una copia sola.
  const cond = (campo, valore) => ({ field: campo, operator: '==', value: valore, title: campo, type: 'input' });
  const t = (...conditions) => ({ type: 'customer_reply', conditions });
  const vuoto = c => ({ ...c, value: undefined });
  const srv = [t(cond('a', 1), cond('b', 1)), t(cond('a', 1), cond('b', 2)), t(cond('a', 2), cond('b', 2))].map((x, i) => riletto(x, `s${i}`));
  assert.equal(confronta([t(cond('a', 1), vuoto(cond('b'))), t(vuoto(cond('a')), cond('b', 2)), t(cond('a', 1), cond('b', 1))], srv).esito, 'conforme');
});

test('"has-changed" senza valore vale solo dove e\' catturata: contact_changed', () => {
  const t = { type: 'opportunity_changed', name: 'Pratica', conditions: [{ field: 'opportunity.x', operator: 'has-changed', title: 'X', type: 'input' }] };
  assert.ok(confronta([t], [riletto(t, 't0')]).daScegliere.some(d => d.regola === 'vuoto-sul-server'));
});

test('una copia riconosciuta dall\'id non passa a un gemello: il filtro perso resta una perdita', () => {
  const conId = cambia('Telefono', 'phone', { id: 't0' });
  const letti = [riletto(cambia('Email', 'email'), 't0'), riletto(cambia('Email', 'email'), 't9')];
  assert.equal(confronta([conId, cambia('Email', 'email')], letti).esito, 'perdita');
  const soloTelefono = [riletto(cambia('Email', 'email'), 't0'), riletto(cambia('Telefono', 'phone'), 't9')];
  assert.equal(confronta([conId, cambia('Email', 'email')], soloTelefono).esito, 'perdita');
});
