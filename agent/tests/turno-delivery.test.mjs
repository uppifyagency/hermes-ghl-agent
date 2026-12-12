import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic, readJsonState } from '../../engine/src/runtime/state.mjs';
import { tecnico, notaDestinatarioReview } from '../src/turno/testi.mjs';
import { notifyReview, resolveReviewRecipient } from '../src/turno/notify-review.mjs';


test('technician must be explicit and unique, consultant is not a fallback', () => {
  assert.equal(tecnico('Consulente strategico: Luca Rossi'), null);
  assert.equal(tecnico('**Tecnico incaricato:** Giulia Rossi'), 'Giulia Rossi');
  assert.equal(tecnico('Responsabile tecnico: U12345'), 'U12345');
  assert.equal(tecnico('Tecnico: Giulia Rossi\nTechnical reviewer: Marco Bianchi'), null);
  assert.equal(tecnico('Tecnico: Giulia Rossi\nResponsabile tecnico: giulia rossi'), 'Giulia Rossi');
  const note = notaDestinatarioReview(notaDestinatarioReview('# Review\n', 'manca'), 'risolto');
  assert.equal(note.split('## Destinatario della review').length, 2);
  assert.match(note, /risolto/);
  assert.doesNotMatch(note, /manca/);
});

test('missing reviewer yields review-channel fallback without a user search', async () => {
  const result = await resolveReviewRecipient({ slack: { trovaPersona() { throw new Error('must not search without a name'); } }, documento: 'Documento senza destinatario' });
  assert.equal(result.persona, null);
  assert.match(result.note, /Destinatario non indicato/);
});

test('strategic consultant receives authorized review when technician absent', async () => {
  const calls = [];
  const slack = { canWrite: () => true, trovaPersona: async name => { calls.push(name); return { persona: { id: 'U123', nome: name, dmChannelId: 'DTEST' } }; } };
  const result = await resolveReviewRecipient({ slack, documento: 'Consulente strategico: Jordan Reed' });
  assert.deepEqual(calls, ['Jordan Reed']);
  assert.equal(result.role, 'consulente strategico');
  assert.equal(result.persona.id, 'U123');
});

test('ambiguous explicit technician cannot fall back to consultant', async () => {
  const result = await resolveReviewRecipient({ slack: { trovaPersona() { throw new Error('must not search'); } },
    documento: 'Tecnico: Giulia Rossi\nTecnico: Marco Bianchi\nConsulente strategico: Jordan Reed' });
  assert.equal(result.persona, null);
});

test('explicit reviewer in NOTE is resolved instead of the consultant', async () => {
  const calls = [];
  const slack = { canWrite: () => true, trovaPersona: async name => { calls.push(name); return { persona: { id: 'U123', nome: name, dmChannelId: 'DTEST' } }; } };
  const result = await resolveReviewRecipient({ slack, documento: 'Consulente strategico: Luca Rossi', note: 'Tecnico incaricato: Giulia Rossi' });
  assert.deepEqual(calls, ['Giulia Rossi']);
  assert.equal(result.persona.id, 'U123');
});

test('conflicting reviewers between NOTE and document are never guessed', async () => {
  const result = await resolveReviewRecipient({ slack: { trovaPersona() { throw new Error('must not search'); } },
    documento: 'Tecnico: Marco Bianchi', note: 'Tecnico: Giulia Rossi' });
  assert.equal(result.persona, null);
  assert.match(result.note, /univoco/);
});

test('atomic state retains prior full JSON when rename is interrupted', () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-state-test-'));
  try {
    const path = join(dir, 'turno.json');
    writeJsonAtomic(path, { phase: 'apply_done' });
    assert.throws(() => writeJsonAtomic(path, { phase: 'slack_done' }, { beforeRename() { throw new Error('crash'); } }), /crash/);
    assert.deepEqual(readJsonState(path), { phase: 'apply_done' });
    assert.deepEqual(readdirSync(dir), ['turno.json']);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const linked = join(dir, 'linked.json'); symlinkSync(path, linked);
    assert.throws(() => writeJsonAtomic(linked, {}), /symlink/);
    assert.match(readFileSync(path, 'utf8'), /apply_done/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const recipient = { persona: { id: 'U123', nome: 'Giulia Rossi', dmChannelId: 'DTEST' }, note: 'tecnico identificato' };
const args = { corpo: 'Test client: la consegna è da controllare.\nhttps://drive.google.com/drive/folders/TEST', recipient, key: 'test-source-hash', canale: 'CTEST' };

test('sent channel and DM checkpoints converge with zero duplicate writes', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async (channel, text) => { writes.push({ channel, text }); return '123.456'; } };
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'sent');
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'sent');
  assert.deepEqual(writes.map((w) => w.channel), ['CTEST', 'DTEST']);
  assert.equal(state.messages.channel.status, 'sent');
  assert.equal(state.messages.dm.status, 'sent');
});

test('DM failure preserves sent channel and reconciles before any retry', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async (channel) => { writes.push(channel); if (channel === 'DTEST') throw new Error('response lost'); return '123.456'; }, riconcilia: async () => ({ ts: '123.457' }) };
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'uncertain');
  assert.equal(state.messages.channel.status, 'sent');
  assert.equal(state.messages.dm.status, 'uncertain');
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'sent');
  assert.deepEqual(writes, ['CTEST', 'DTEST']);
  assert.equal(state.messages.dm.ts, '123.457');
  assert.equal(state.messages.dm.reconciled, true);
});

test('unproven send remains uncertain without blind resend', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async (channel) => { writes.push(channel); throw new Error('timeout'); }, riconcilia: async () => null };
  await notifyReview({ ...args, slack, state, save() {} });
  const result = await notifyReview({ ...args, slack, state, save() {} });
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(writes, ['CTEST']);
});

test('un invio a meta prima di un deploy si chiude col marker salvato anche se il testo di oggi e diverso', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async channel => { writes.push(channel); throw new Error('timeout'); }, riconcilia: async () => null };
  await notifyReview({ ...args, recipient: { persona: null }, slack, state, save() {} });
  assert.equal(state.messages.channel.status, 'uncertain');
  const inviato = state.messages.channel.textSha256;
  const riletto = { ...slack, riconcilia: async (channel, marker) => marker === state.messages.channel.marker ? { ts: '9.9' } : null };
  const result = await notifyReview({ ...args, corpo: 'Testo del deploy nuovo', recipient: { persona: null }, slack: riletto, state, save() {} });
  assert.equal(state.messages.channel.status, 'sent');
  assert.equal(state.messages.channel.ts, '9.9');
  assert.equal(state.messages.channel.textSha256, inviato, 'il checkpoint resta quello del testo su Slack');
  assert.equal(result.status, 'partial');
  assert.deepEqual(writes, ['CTEST']);
});

test('un reinvio dopo un fallimento con il testo cambiato si ferma invece di mandare un testo diverso dal checkpoint', async () => {
  const state = {}, writes = [];
  let ammesso = false;
  const slack = { canWrite: () => ammesso, scrivi: async channel => { writes.push(channel); return '1.1'; } };
  await notifyReview({ ...args, slack, state, save() {} });
  assert.equal(state.messages.channel.status, 'failed');
  ammesso = true;
  await assert.rejects(notifyReview({ ...args, corpo: 'Testo del deploy nuovo', slack, state, save() {} }), /contenuto cambiato prima di un reinvio Slack/);
  assert.deepEqual(writes, []);
});

test('DM outside policy is retryable after policy change without reposting channel', async () => {
  const state = {}, writes = [];
  let allowDm = false;
  const slack = { canWrite: (channel) => channel === 'CTEST' || allowDm, scrivi: async (channel) => { writes.push(channel); return '123.456'; } };
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'partial');
  assert.equal(state.messages.dm.status, 'failed');
  allowDm = true;
  assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'sent');
  assert.deepEqual(writes, ['CTEST', 'DTEST']);
});

test('missing technician sends channel once and remains visible as partial', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async (channel) => { writes.push(channel); return '123.456'; } };
  const input = { ...args, recipient: { persona: null, note: 'Tecnico non indicato' }, slack, state, save() {} };
  assert.equal((await notifyReview(input)).status, 'partial');
  assert.equal((await notifyReview(input)).status, 'partial');
  assert.deepEqual(writes, ['CTEST']);
  assert.equal(state.note, 'Tecnico non indicato');
});

test('recipient added after channel-only review receives DM without duplicate channel post', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async channel => { writes.push(channel); return '123.456'; } };
  await notifyReview({ ...args, recipient: { persona: null, note: 'Destinatario da risolvere' }, slack, state, save() {} });
  const result = await notifyReview({ ...args, recipient, slack, state, save() {} });
  assert.equal(result.status, 'sent');
  assert.deepEqual(writes, ['CTEST', 'DTEST']);
});

test('new authorized recipient receives new DM while sent channel receipt is retained', async () => {
  const state = {}, writes = [];
  const slack = { canWrite: () => true, scrivi: async channel => { writes.push(channel); return '123.456'; } };
  await notifyReview({ ...args, slack, state, save() {} });
  const next = { persona: { id: 'U456', nome: 'Marco Bianchi', dmChannelId: 'DNEW' }, note: 'Destinatario aggiornato' };
  const result = await notifyReview({ ...args, recipient: next, slack, state, save() {} });
  assert.equal(result.status, 'sent');
  assert.deepEqual(writes, ['CTEST', 'DTEST', 'DNEW']);
  assert.equal(state.recipientHistory[0].recipient.id, 'U123');
});


for (const altro of [null, { id: 'U456', dmChannelId: 'DALTRO' }]) {
  test(`il DM provato viene riusato quando il tecnico ritorna dopo ${altro ? 'un altro tecnico' : 'una risoluzione vuota'}`, async () => {
    const canali = [];
    const slack = { canWrite: () => true, scrivi: async channel => { canali.push(channel); return `12.${canali.length}`; } };
    const state = {};
    const invia = (persona, s = state) => notifyReview({ ...args, recipient: { persona }, slack, state: s, save() {} });
    await invia(recipient.persona);
    const ricevuta = structuredClone(state.messages.dm);
    await invia(altro);

    // Ripartenza dal formato recipientHistory già scritto dal turno prima della correzione.
    const salvato = JSON.parse(JSON.stringify(state));
    assert.equal((await invia(recipient.persona, salvato)).status, 'sent');
    assert.deepEqual(salvato.messages.dm, ricevuta);
    assert.deepEqual(canali, altro ? ['CTEST', 'DTEST', 'DALTRO'] : ['CTEST', 'DTEST']);
  });
}

test('un DM archiviato per un altro canale o una diversa consegna non prova il DM corrente', async () => {
  const canali = [];
  const slack = { canWrite: () => true, scrivi: async channel => { canali.push(channel); return `12.${canali.length}`; } };
  const state = {};
  await notifyReview({ ...args, slack, state, save() {} });
  await notifyReview({ ...args, recipient: { persona: null }, slack, state, save() {} });
  const archivio = structuredClone(state.recipientHistory);
  const nuova = { ...recipient.persona, dmChannelId: 'DNUOVO' };
  await notifyReview({ ...args, recipient: { persona: nuova }, slack, state, save() {} });
  assert.equal(state.messages.dm.channel, 'DNUOVO');
  await assert.rejects(notifyReview({ ...args, key: 'altra-consegna', slack, state, save() {} }), /consegna diversa/);
  const altroStato = { recipientHistory: archivio };
  await notifyReview({ ...args, key: 'altra-consegna', slack, state: altroStato, save() {} });
  assert.notEqual(altroStato.messages.dm.marker, archivio[0].message.marker);
  assert.deepEqual(canali, ['CTEST', 'DTEST', 'DNUOVO', 'CTEST', 'DTEST']);
});

for (const status of ['sending', 'uncertain']) {
  test(`la risoluzione vuota conserva il DM ${status} per la riconciliazione al ritorno del tecnico`, async () => {
    const canali = [], ricerche = [];
    const slack = { canWrite: () => true, scrivi: async channel => { canali.push(channel); return '12.1'; },
      riconcilia: async (channel, marker) => { ricerche.push([channel, marker]); return { ts: '12.2' }; } };
    const state = {};
    await notifyReview({ ...args, slack, state, save() {} });
    const marker = state.messages.dm.marker;
    Object.assign(state.messages.dm, { status, ts: null });
    await assert.rejects(notifyReview({ ...args, recipient: { persona: null }, slack, state, save() {} }), /DM precedente incerto/);
    assert.equal((await notifyReview({ ...args, slack, state, save() {} })).status, 'sent');
    assert.equal(state.messages.dm.ts, '12.2');
    assert.deepEqual(ricerche, [['DTEST', marker]]);
    assert.deepEqual(canali, ['CTEST', 'DTEST']);
  });
}
