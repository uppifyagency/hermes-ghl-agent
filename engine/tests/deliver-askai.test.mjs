// Verifica che la consegna Ask AI non possa piu' dire «pronto» quando ci sono gusci,
// e che nessun testo fisso di un cliente (numeri, nomi di persona, nomi di pipeline)
// possa finire nella consegna di un altro. Il 23/09/2026 `componi()` aveva un elenco
// statico di frasi scritte per Northwind Realty ("correggi i 16 nomi non conformi", "scelto
// Marzia Monti come destinatario", pipeline "Post-Firma") che sarebbero uscite pari
// pari anche nella delivery del cliente successivo, a prescindere da cosa diceva il
// suo referto.
//
// Fixture:
//   - `tests/fixtures/askai/northwind-realty.applied.run-AI1.json`: referto reale della run
//     Northwind Realty del 22/09/2026 (artifacts/northwind-realty/applied.run-AI1.json, campi non
//     necessari alla logica di stato rimossi). 9 dei 18 workflow sono gusci
//     "New Workflow : <ts>" a 0 step: e' il caso che la consegna del 22/09 ha chiamato
//     «PRONTO PER REVISIONE UMANA» per errore.
//   - `tests/fixtures/askai/acme-test.applied.run-B1.json`: cliente fittizio (5 prompt,
//     nessuna Marzia, nessuna pipeline ERA) che prova che l'output non porta ne' le
//     stringhe di ERA ne' i suoi conteggi.
//
// Queste funzioni sono pure (nessuna chiamata di rete): operano solo sull'oggetto
// "referto" gia' letto dal server, come vuole la regola 8 di AGENTS.md. Non chiamano
// `deliverAskai`/`completaReferto`, che invece fanno letture live (`inventory()`) e,
// se trova differenze da riparare, scritture (`setTriggers`) — non sicure da eseguire
// in un test offline contro un cliente reale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

process.env.GHL_CLIENT = 'northwind-realty';
process.env.GHL_LOCATION_ID = 'LOC00000000000000008';

const {
  statoConsegna, motivoVuoto, isVuoto, componi, componiSlack,
  todoWorkflow, risolviIdMancante, idDaHistory,
} = await import('../src/run/deliver-askai.mjs');

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const fixtureFile = join(ROOT, 'tests/fixtures/askai/northwind-realty.applied.run-AI1.json');
const incompleto = () => JSON.parse(readFileSync(fixtureFile, 'utf8'));

const fixtureFittizia = join(ROOT, 'tests/fixtures/askai/acme-test.applied.run-B1.json');
const fittizio = () => JSON.parse(readFileSync(fixtureFittizia, 'utf8'));

const GUSCI_N = [4, 6, 7, 8, 9, 10, 13, 14, 18];

// Stringhe che non devono MAI comparire nella consegna o nel testo Slack di un
// cliente diverso da Northwind Realty: nomi di persona, pipeline e conteggi che erano
// scritti fissi in `componi()` prima della generalizzazione del 23/09/2026.
const STRINGHE_ERA = ['ERA', 'Marzia', 'Post-Firma', 'Attivazione onboarding', 'Acquisizione', 'Agenzie', 'Terzo colloquio', 'canale auguri', 'Condizioni di sollecito'];

/** Stessa run, ma con ogni guscio materializzato: e' il caso 18/18 che deve tornare
 * a dire PRONTO. Costruita a partire dalla fixture reale, non da un fantoccio a se'. */
function completo18su18() {
  const referto = incompleto();
  for (const w of referto.workflows) {
    if (!GUSCI_N.includes(w.n)) continue;
    w.ok = true;
    w.steps = 4;
    w.stepTypes = ['sms'];
    w.nomeDalBuilder = `Workflow ${w.n} rigenerato`;
    delete w.errore;
  }
  referto.riusciti = 18;
  referto.falliti = 0;
  referto.stepGenerati = referto.workflows.reduce((s, w) => s + (w.steps || 0), 0);
  return referto;
}

test('statoConsegna: la run reale Northwind Realty (9 gusci su 18) e INCOMPLETA', () => {
  const stato = statoConsegna(incompleto());
  assert.equal(stato.completo, false);
  assert.equal(stato.N, 9);
  assert.equal(stato.M, 18);
  assert.deepEqual(stato.vuoti.map((v) => v.n), GUSCI_N);
});

test('statoConsegna: 18/18 con passi e COMPLETA', () => {
  const stato = statoConsegna(completo18su18());
  assert.equal(stato.completo, true);
  assert.equal(stato.N, 18);
  assert.equal(stato.M, 18);
  assert.equal(stato.vuoti.length, 0);
});

test('motivoVuoto/isVuoto: guscio, manca, e workflow con passi veri', () => {
  const guscio = { id: 'x', nomeDalBuilder: 'New Workflow : 1790110924081', ok: false, steps: 0 };
  assert.match(motivoVuoto(guscio), /guscio vuoto/);
  assert.equal(isVuoto(guscio), true);

  const manca = { ok: false, errore: 'nessun readback del workflow: generazione non provata fino alla rilettura' };
  assert.equal(motivoVuoto(manca), manca.errore);
  assert.equal(isVuoto(manca), true);

  const pieno = { id: 'y', nomeDalBuilder: 'Nuovo Lead Acquisizione', ok: true, steps: 2 };
  assert.equal(motivoVuoto(pieno), null);
  assert.equal(isVuoto(pieno), false);
});

test('componi: documento INCOMPLETO non dice "pronto" ne' + ' "non richiede altri retry", ed elenca i vuoti in cima', () => {
  const testo = componi(incompleto());
  assert.match(testo, /Stato: INCOMPLETO: 9\/18 workflow con passi\./);
  assert.doesNotMatch(testo, /PRONTO PER REVISIONE UMANA/);
  assert.doesNotMatch(testo, /Non richiede altri prompt, altri retry/);
  assert.match(testo, /### Prompt vuoti/);
  for (const n of GUSCI_N) {
    assert.match(testo, new RegExp(`- ${String(n).padStart(2, '0')}\\. `));
  }
});

test('componi: documento 18/18 torna a dire PRONTO PER REVISIONE UMANA', () => {
  const testo = componi(completo18su18());
  assert.match(testo, /Stato: PRONTO PER REVISIONE UMANA — 18\/18 workflow verificati in draft alla rilettura; nessun publish\./);
  assert.doesNotMatch(testo, /stato corrente non verificato/);
  assert.match(testo, /Non richiede altri prompt, altri retry o domande all.AI\./);
  assert.doesNotMatch(testo, /Stato: INCOMPLETO/);
});

test('componiSlack: caso INCOMPLETO, niente check verde, elenca i vuoti', () => {
  const testo = componiSlack(incompleto(), { outFile: 'artifacts/northwind-realty/delivery.run-AI1.md' });
  assert.match(testo, /^⚠️ INCOMPLETO · northwind-realty \(run AI1\)/);
  assert.doesNotMatch(testo, /✅/);
  assert.match(testo, /Workflow: 9\/18 in draft con passi/);
  assert.match(testo, /Documento: artifacts\/northwind-realty\/delivery\.run-AI1\.md/);
  assert.match(testo, /Vuoti:/);
  for (const n of GUSCI_N) {
    assert.match(testo, new RegExp(`- ${String(n).padStart(2, '0')}\\. `));
  }
});

test('componiSlack: caso completo, check verde in testa, niente lista vuoti', () => {
  const testo = componiSlack(completo18su18(), { outFile: 'artifacts/northwind-realty/delivery.run-AI1.md' });
  assert.match(testo, /^✅ Consegna · northwind-realty \(run AI1\)/);
  assert.match(testo, /Workflow: 18\/18 in draft con passi/);
  assert.doesNotMatch(testo, /Vuoti:/);
  assert.doesNotMatch(testo, /INCOMPLETO/);
});

test('componi: il conteggio dei nomi non conformi e\' quello letto da QUESTO referto, non 16 fisso', () => {
  const testo = componi(incompleto());
  // Sui dati reali di Northwind Realty i nomi non conformi sono 17 (17 workflow su 18 con
  // id hanno un nome diverso da quello richiesto), non i 16 che il testo statico
  // portava: il vecchio numero era gia' sbagliato anche per il cliente per cui era
  // stato scritto.
  assert.match(testo, /correggi i 17 nomi non conformi al nome richiesto/);
  assert.doesNotMatch(testo, /correggi i 16 nomi/);
});

test('cliente fittizio (5 prompt, nessuna Marzia): nessuna stringa di ERA nella delivery ne\' nel testo Slack', () => {
  const referto = fittizio();
  const stato = statoConsegna(referto);
  // 3 workflow con passi veri (n. 1, 2, 5): n. 3 e\' un guscio, n. 4 non ha readback.
  assert.equal(stato.N, 3);
  assert.equal(stato.M, 5);
  assert.equal(stato.completo, false);

  const delivery = componi(referto);
  const slack = componiSlack(referto, { outFile: 'artifacts/acme-test/delivery.run-B1.md' });
  for (const stringa of STRINGHE_ERA) {
    assert.doesNotMatch(delivery, new RegExp(stringa), `"${stringa}" non deve comparire nella delivery del cliente fittizio`);
    assert.doesNotMatch(slack, new RegExp(stringa), `"${stringa}" non deve comparire nel testo Slack del cliente fittizio`);
  }
  // Il conteggio dei nomi non conformi (2: workflow 2 e 3, entrambi con id e nome non
  // rispettato) viene dal referto di questo cliente, non da quello di ERA.
  assert.match(delivery, /correggi i 2 nomi non conformi al nome richiesto/);
  // La scelta dell'AI dichiarata nel referto (form.id risolti) compare per intero;
  // non e' sostituita da un elenco fisso.
  assert.match(delivery, /Form: risolti e scritti 2 valori form\.id dall'inventory live\./);
});

test('--drive-url: la riga Drive compare solo se passata, in delivery e in Slack', () => {
  const referto = fittizio();
  const senzaLink = componi(referto);
  assert.doesNotMatch(senzaLink, /Cartella Drive:/);
  const conLink = componi(referto, { driveUrl: 'https://drive.google.com/drive/folders/FAKE123' });
  assert.match(conLink, /Cartella Drive: https:\/\/drive\.google\.com\/drive\/folders\/FAKE123/);

  const slackSenzaLink = componiSlack(referto, { outFile: 'x' });
  assert.doesNotMatch(slackSenzaLink, /Drive:/);
  const slackConLink = componiSlack(referto, { outFile: 'x', driveUrl: 'https://drive.google.com/drive/folders/FAKE123' });
  assert.match(slackConLink, /Drive: https:\/\/drive\.google\.com\/drive\/folders\/FAKE123/);
});

// --- 23/09/2026: tolta la riparazione che scriveva sui trigger (FASI_DA_PROMPT,
// faseLive, split legato a prompt.n === 5), tolta l'adozione per esclusione, e
// corretto motivoVuoto per non confondere una rinomina fallita con un guscio vuoto.
// I test seguenti coprono i tre punti offline: nessuno chiama la rete.

test('todoWorkflow: pipeline_stage_updated senza filtro di fase e\' checklist, non una scrittura', () => {
  const w = {
    ok: true, steps: 3, nomeRispettato: true, stepTypes: [],
    triggers: [{ type: 'pipeline_stage_updated', conditions: [] }],
  };
  const todo = todoWorkflow(w).map((t) => t.testo);
  assert.ok(todo.some((t) => /Controllare il filtro di fase del trigger `pipeline_stage_updated`/.test(t)));
});

test('todoWorkflow: pipeline_stage_updated CON il filtro non genera la voce', () => {
  const w = {
    ok: true, steps: 3, nomeRispettato: true, stepTypes: [],
    triggers: [{ type: 'pipeline_stage_updated', conditions: [{ field: 'opportunity.pipelineStageId', value: 'x' }] }],
  };
  const todo = todoWorkflow(w).map((t) => t.testo);
  assert.ok(!todo.some((t) => /filtro di fase/.test(t)));
});

test('todoWorkflow: due calendari nella stessa condizione (AND impossibile) e\' checklist, non piu\' uno split scritto a scatola chiusa sul prompt 5', () => {
  const w = {
    ok: true, steps: 3, nomeRispettato: true, stepTypes: [],
    triggers: [{
      type: 'appointment',
      conditions: [
        { field: 'calendar.id', value: 'calA' },
        { field: 'calendar.id', value: 'calB' },
      ],
    }],
  };
  const todo = todoWorkflow(w).map((t) => t.testo);
  assert.ok(todo.some((t) => /piu' di un calendario nella stessa condizione/.test(t)));
});

test('risolviIdMancante: NIENTE adozione per esclusione, un id live "senza padrone" non basta', () => {
  // Prima del 23/09/2026 un solo prompt senza readback + un solo workflow live non
  // assegnato ad altri prompt bastava per adottarlo. Quel workflow poteva essere
  // stato creato a mano da una persona: senza una fonte che lo lega A QUESTO prompt
  // (readback/traffico/history), ora resta irrisolto.
  const id = risolviIdMancante({
    existingId: null,
    liveIds: new Set(['workflow-orfano-live']),
    trafficId: null,
    historyId: null,
  });
  assert.equal(id, null);
});

test('risolviIdMancante: accetta existingId, trafficId o historyId, ma solo se ancora vivi', () => {
  const live = new Set(['E1', 'T1', 'H1']);
  assert.equal(risolviIdMancante({ existingId: 'E1', liveIds: live, trafficId: 'T1', historyId: 'H1' }), 'E1');
  assert.equal(risolviIdMancante({ existingId: null, liveIds: live, trafficId: 'T1', historyId: 'H1' }), 'T1');
  assert.equal(risolviIdMancante({ existingId: null, liveIds: live, trafficId: null, historyId: 'H1' }), 'H1');
  // Un candidato che non e' (piu') nella lista live non si accetta, da nessuna fonte.
  assert.equal(risolviIdMancante({ existingId: 'sparito', liveIds: live, trafficId: null, historyId: null }), null);
});

test('idDaHistory: legge un id da history/<tentativo>/readback.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deliver-askai-history-'));
  try {
    const attempt = join(dir, 'history', '2026-09-20T10-00-00');
    mkdirSync(attempt, { recursive: true });
    writeFileSync(join(attempt, 'readback.json'), JSON.stringify({ id: 'wf-storico-1' }));
    assert.equal(idDaHistory(dir), 'wf-storico-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idDaHistory: due tentativi con id diversi sono ambigui, resta irrisolto', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deliver-askai-history-'));
  try {
    const a = join(dir, 'history', 'tentativo-a');
    const b = join(dir, 'history', 'tentativo-b');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    writeFileSync(join(a, 'readback.json'), JSON.stringify({ id: 'wf-a' }));
    writeFileSync(join(b, 'readback.json'), JSON.stringify({ id: 'wf-b' }));
    assert.equal(idDaHistory(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idDaHistory: senza cartella history/ (o senza dir) torna null, non lancia', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deliver-askai-history-'));
  try {
    assert.equal(idDaHistory(dir), null);
    assert.equal(idDaHistory(null), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('motivoVuoto: passi veri ma nome di default (rinomina fallita) NON e\' un guscio vuoto', () => {
  // Il builder ha materializzato il workflow (steps > 0, ok true) ma la rinomina al
  // nome richiesto e' fallita ed e' rimasto sul nome di default del builder. E' un
  // problema di nome, non un contenitore vuoto: non deve entrare fra i "vuoti".
  const w = {
    id: 'wf-rinomina-fallita',
    ok: true,
    steps: 5,
    nomeDalBuilder: 'New Workflow : 1699999999999',
    nomeRispettato: false,
  };
  assert.equal(motivoVuoto(w), null);
  assert.equal(isVuoto(w), false);
});

test('statoConsegna + componi: il workflow con nome di default ma passi veri conta "con passi", non fra i vuoti, e finisce nel conteggio nomi', () => {
  const referto = {
    client: 'acme-test', run: 'B2', locationId: 'FAKE', promptsFile: 'x',
    promptTotali: 1, riusciti: 1, stepGenerati: 5, scarti: [], scelteAI: [],
    workflows: [{
      n: 1, nomeRichiesto: 'Notifica pagamento', id: 'wf1',
      nomeDalBuilder: 'New Workflow : 1699999999999',
      nomeRispettato: false, ok: true, steps: 5, stepTypes: ['email'], triggers: [],
    }],
  };
  const stato = statoConsegna(referto);
  assert.equal(stato.completo, true);
  assert.equal(stato.N, 1);
  assert.equal(stato.vuoti.length, 0);

  const testo = componi(referto);
  assert.doesNotMatch(testo, /### Prompt vuoti/);
  assert.match(testo, /correggi i 1 nomi non conformi al nome richiesto/);
  assert.match(testo, /Correggere il nome CRM da `New Workflow : 1699999999999` a `Notifica pagamento`/);
});
