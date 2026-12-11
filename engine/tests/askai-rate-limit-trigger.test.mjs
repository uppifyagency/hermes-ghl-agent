// I tre difetti della run Northwind Realty del 23/09/2026, senza rete:
//   1. il rate limit di build-workflow (50/giorno) scambiato per `timeout`, con tre
//      tentativi da 300 s su ogni prompt rimasto;
//   2. i prompt in un fence con etichetta (```text) ignorati;
//   3. un workflow con passi e 0 trigger (prompt 09) contato come riuscito.
// Fixture vere in `tests/fixtures/askai-stream/`: `rate-limit.11.sse.txt` e
// `traffico-rate-limit.11.json` (prompt 11, 14:17), `readback-senza-trigger.09.json`
// e `prompt-senza-trigger.09.txt` (prompt 09).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.GHL_LOCATION_ID = 'fixture-location';

const {
  rateLimitDaStream, rateLimitDalTraffico, causaVuoto, causaRitentabile, eseguiTentativi, eseguiLista,
  rigaRiepilogo, estraiPrompt, richiedeTrigger, codiceUscita, USCITA, fondiReferto, oraItaliana,
} = await import('../src/run/askai-esito.mjs');

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'askai-stream');
const leggi = (f) => readFileSync(join(DIR, f), 'utf8');
/** Il corpo della risposta, com'era nel traffico: `generation.sse.txt` aggiunge solo le righe di commento. */
const corpoSse = (f) => leggi(f).split('\n').filter((r) => !r.startsWith(':')).join('\n');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

// ---- 1. rate limit ---------------------------------------------------------

test('rate limit: riconosciuto nel corpo vero dello stream (senza status) e nel traffico vero (429)', () => {
  const t = Date.parse('2026-09-23T12:17:00Z');
  const dalCorpo = rateLimitDaStream([{ b: corpoSse('rate-limit.11.sse.txt'), t }]);
  assert.equal(dalCorpo.messaggio, 'Rate limit reached for build-workflow (50/day). Resets in 24 hours.');
  assert.equal(dalCorpo.quota, '50/giorno');
  assert.equal(dalCorpo.ripresa, '2026-09-24T12:17:00.000Z');
  assert.equal(oraItaliana(dalCorpo.ripresa), '2026-09-24 14:17');

  const traffico = JSON.parse(leggi('traffico-rate-limit.11.json'));
  const dalTraffico = rateLimitDalTraffico(traffico);
  assert.equal(dalTraffico.status, 429);
  assert.equal(dalTraffico.quota, '50/giorno');
  assert.ok(dalTraffico.ripresa, 'la durata "Resets in 24 hours" da un\'ora di ripresa');
});

// prova-quota-askai, test-location, 27/10/2026 17:41 UTC: lo stream v3 vero con il rifiuto
// dentro l'uscita di author-workflow, status 200, che la lane chiamava domanda-testuale.
test('rate limit v3: RATE_LIMITED nell\'uscita di author-workflow ferma la lane e classifica rate-limit', async () => {
  const corpo = corpoSse('rate-limited-author-workflow.v3.sse.txt');
  const t = Date.parse('2026-10-27T17:41:50Z');
  const visto = rateLimitDaStream([{ s: 200, b: corpo, t }]);
  assert.equal(visto.messaggio, 'Rate limit reached for author-workflow (50/day). Resets in 24 hours.');
  assert.equal(visto.quota, '50/giorno');
  assert.equal(visto.ripresa, '2026-10-28T17:41:50.000Z');
  assert.equal(rigaRiepilogo([{ n: 1, ok: false }], { fermato: visto }), 'esito askai: 0/1 con passi; vuoti: 01; FERMATO: rate limit Ask AI (50/giorno), riprendere dopo le 2026-10-28 18:41 (ora italiana)');
  const { classifyAskAi } = await import('../src/askai/protocol.mjs');
  assert.equal(classifyAskAi({ response: { status: 200, complete: true, body: corpo } }).kind, 'rate-limit');

  const altroErrore = 'data: {"type":"tool-output-available","toolCallId":"c","output":{"success":false,"message":"Workflow not found","error":"NOT_FOUND"}}';
  assert.equal(rateLimitDaStream([{ s: 200, b: altroErrore }]), null, 'un altro rifiuto dello strumento non e\' la quota');
});

test('rate limit senza messaggio: il riepilogo non inventa un endpoint', () => {
  const fermato = rateLimitDaStream([{ s: 429, b: '' }]);
  assert.equal(rigaRiepilogo([{ n: 1, ok: false }], { fermato }), 'esito askai: 0/1 con passi; vuoti: 01; FERMATO: rate limit Ask AI, riprendere dopo 24h');
});

test('rate limit: varianti ragionevoli, e niente falsi positivi', () => {
  assert.ok(rateLimitDaStream([{ s: 429, b: '' }]), 'status 429 senza corpo');
  assert.ok(rateLimitDaStream([{ s: 503, b: 'Too many requests: rate limit exceeded' }]), 'non 2xx con "rate limit" nel corpo');
  assert.ok(rateLimitDaStream([{ s: 200, b: 'data: {"type":"error","data":{"type":"workflow:error","payload":{"message":"Rate limit reached, try later"}}}' }]), 'evento di errore SSE');
  const senzaDurata = rateLimitDaStream([{ s: 429, b: '{"message":"rate limit"}' }]);
  assert.equal(senzaDurata.ripresa, null);
  assert.equal(rigaRiepilogo([{ n: 1, ok: false }], { fermato: senzaDurata }), 'esito askai: 0/1 con passi; vuoti: 01; FERMATO: rate limit Ask AI, riprendere dopo 24h');

  const costruzione = leggi('costruzione-completa.17.sse.txt');
  assert.equal(rateLimitDaStream([{ s: 200, b: costruzione }]), null, 'una costruzione riuscita non e\' un rate limit');
  assert.equal(rateLimitDaStream([{ s: 200, b: 'data: {"type":"message","data":"{\\"type\\":\\"workflow:thinking\\",\\"payload\\":{\\"text\\":\\"gestire il rate limit delle email\\"}}"}' }]), null, 'testo libero che parla di rate limit');
});

test('rate limit: causa `rate-limit`, non `timeout`, e non si ritenta', () => {
  const stream = [{ s: 429, b: corpoSse('rate-limit.11.sse.txt') }];
  assert.equal(causaVuoto({ workflowNato: true, stream, errore: 'rate limit di build-workflow: ...' }), 'rate-limit');
  assert.equal(causaVuoto({ workflowNato: true, stream: [{ s: 200, b: '' }] }), 'timeout', 'il caso vecchio resta timeout');
  assert.equal(causaRitentabile('rate-limit'), false);
  assert.equal(causaRitentabile('senza-trigger'), true);
});

/*
 * Il ramo "fermati su rate limit" con la finta pagina: ogni prompt passa da
 * `eseguiTentativi` con un tentativo finto che legge lo stream (vero per il prompt
 * che incontra il limite) e calcola la causa come la lane.
 */
test('rate limit al prompt 3 di 5: guscio cancellato, un solo tentativo, run FERMATA, 4 e 5 mai inviati', async () => {
  const inviati = [];
  const cancellati = [];
  const lista = [1, 2, 3, 4, 5].map((n) => ({ n, nomeRichiesto: `P${n}`, testo: `Crea un workflow chiamato "P${n}"` }));
  const ids = { 1: A, 2: B, 3: C };
  const eseguiPrompt = async (p) => {
    const { finale, tentativi, rateLimit } = await eseguiTentativi({
      tentativiMax: 3,
      tentativo: async (k) => {
        inviati.push(`${p.n}.${k}`);
        const stream = p.n === 3
          ? [{ s: 429, b: corpoSse('rate-limit.11.sse.txt'), t: Date.parse('2026-09-23T12:17:00Z') }]
          : [{ s: 200, b: leggi('costruzione-completa.17.sse.txt') }];
        const ok = p.n !== 3;
        const t = { k, ok, id: ok ? ids[p.n] : null, idNuovi: [ids[p.n]], idNostri: [ids[p.n]], steps: ok ? 3 : 0 };
        if (!ok) {
          t.causa = causaVuoto({ workflowNato: true, stream });
          t.rateLimit = rateLimitDaStream(stream);
        }
        return t;
      },
      cancellaGuscio: async (id) => { cancellati.push(id); },
    });
    return {
      n: p.n, nomeRichiesto: p.nomeRichiesto, ok: finale.ok, esito: finale.ok ? 'ok' : 'vuoto',
      causa: finale.ok ? null : finale.causa, tentativi: tentativi.length, ...(rateLimit ? { rateLimit } : {}),
    };
  };
  const righe = [];
  const { esiti, fermato } = await eseguiLista({ lista, eseguiPrompt, log: (r) => righe.push(r) });

  assert.deepEqual(inviati, ['1.1', '2.1', '3.1'], 'un solo tentativo sul prompt 3, niente sui successivi');
  assert.deepEqual(cancellati, [C], 'il guscio del tentativo col rate limit si cancella');
  assert.equal(esiti.length, 5);
  assert.deepEqual(esiti.map((e) => e.causa), [null, null, 'rate-limit', 'rate-limit-non-tentato', 'rate-limit-non-tentato']);
  assert.deepEqual(esiti.slice(3).map((e) => [e.esito, e.tentativi, e.ok]), [['vuoto', 0, false], ['vuoto', 0, false]]);
  assert.deepEqual(esiti.slice(3).map((e) => e.attempted), [false, false]);
  assert.equal(fermato.n, 3);
  assert.match(righe.join('\n'), /FERMATO al prompt 03: .*Non tentati: 04,05/);

  const riga = rigaRiepilogo(esiti, { fermato });
  assert.equal(riga, 'esito askai: 2/5 con passi; vuoti: 03,04,05; FERMATO: rate limit Ask AI (50/giorno), riprendere dopo le 2026-09-24 14:17 (ora italiana)');
  assert.equal(codiceUscita({ eseguiti: 5, riusciti: 2, fermato }), USCITA.rateLimit);
  assert.equal(USCITA.rateLimit, 4);
  assert.equal(codiceUscita({ eseguiti: 5, riusciti: 2, fermato: null }), 1);
  assert.equal(codiceUscita({ eseguiti: 5, riusciti: 5, fermato: null }), 0);
});

test('referto: un prompt non tentato non cancella l\'esito che il referto aveva gia\'', () => {
  const base = { client: 'era', run: 'AI1', generatore: 'ask-ai', promptsFile: 'p.md' };
  const fermato = { n: 1, messaggio: 'Rate limit', quota: '50/giorno', ripresa: null };
  const r = fondiReferto({ ...base, workflows: [{ n: 2, ok: true, esito: 'ok', steps: 4 }] }, {
    ...base,
    ultimaEsecuzione: { fermato },
    workflows: [
      { n: 1, ok: false, esito: 'vuoto', causa: 'rate-limit' },
      { n: 2, ok: false, esito: 'vuoto', causa: 'rate-limit-non-tentato' },
      { n: 3, ok: false, esito: 'vuoto', causa: 'rate-limit-non-tentato' },
    ],
  });
  assert.deepEqual(r.workflows.map((w) => [w.n, w.esito]), [[1, 'vuoto'], [2, 'ok'], [3, 'vuoto']]);
  assert.deepEqual(r.fusione.tenuti, [2]);
  assert.equal(r.riepilogo, 'esito askai: 1/3 con passi; vuoti: 01,03; FERMATO: rate limit Ask AI (50/giorno), riprendere dopo 24h');
});

// ---- 2. fence con etichetta -----------------------------------------------

test('prompt: fence senza etichetta e con etichetta (text, markdown, md) contano uguale', () => {
  const blocco = (label, n) => `\`\`\`${label}\nCrea un workflow chiamato "W${n}".\n\nTrigger: Form Submitted, form "F".\n\n1. Attendi 1 giorno.\n\`\`\``;
  const testo = [
    '# Prompt', '', blocco('', 1), '', 'testo fra i blocchi', '', blocco('text', 2), '', blocco('markdown', 3), '', blocco('md', 4),
    '', '```json\n{"non":"un prompt"}\n```', '',
  ].join('\n');
  const prompt = estraiPrompt(testo);
  assert.deepEqual(prompt.map((p) => [p.n, p.nomeRichiesto]), [[1, 'W1'], [2, 'W2'], [3, 'W3'], [4, 'W4']]);
  assert.equal(prompt[1].testo, 'Crea un workflow chiamato "W2".\n\nTrigger: Form Submitted, form "F".\n\n1. Attendi 1 giorno.', 'il testo resta invariato, etichetta esclusa');
  assert.ok(prompt.every((p) => p.richiedeTrigger));
});

test('prompt: il file di ERA senza etichetta da gli stessi prompt di prima', () => {
  const vecchio = (t) => [...t.matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => m[1].trim()).filter((b) => /^Crea un workflow chiamato/.test(b));
  const testo = ['```', leggi('prompt-senza-trigger.09.txt').trim(), '```', '', '```', 'Crea un workflow chiamato "X".\n1. Attendi.', '```'].join('\n');
  assert.deepEqual(estraiPrompt(testo).map((p) => p.testo), vecchio(testo));
  assert.deepEqual(estraiPrompt(testo).map((p) => p.richiedeTrigger), [true, false], 'senza riga Trigger: non si applica');
});

// ---- 3. passi ma 0 trigger -------------------------------------------------

test('prompt 09 di ERA: il prompt chiede un trigger, il readback ha 4 passi e 0 trigger', () => {
  const back = JSON.parse(leggi('readback-senza-trigger.09.json'));
  assert.equal(richiedeTrigger(leggi('prompt-senza-trigger.09.txt')), true);
  assert.equal(back.steps, 4);
  assert.equal(back.triggers.length, 0);
});

const back09 = JSON.parse(leggi('readback-senza-trigger.09.json'));
const senzaTrigger = (k, id) => ({ k, ok: false, id, back: { ...back09, id }, steps: 4, idNuovi: [id], idNostri: [id], causa: 'senza-trigger' });

test('senza trigger: si ritenta; il workflow resta finche\' un tentativo non lo sostituisce', async () => {
  const cancellati = [];
  const giri = [];
  const { tentativi, finale } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k) => {
      giri.push({ k, cancellatiPrima: [...cancellati] });
      return [senzaTrigger(1, A), { k: 2, ok: true, id: B, idNuovi: [B], idNostri: [B], steps: 4 }][k - 1];
    },
    cancellaGuscio: async (id, t) => { cancellati.push([id, t.k]); },
  });
  assert.equal(tentativi.length, 2);
  assert.deepEqual(giri[1].cancellatiPrima, [], 'al secondo tentativo il workflow con passi del primo e\' ancora li\'');
  assert.deepEqual(cancellati, [[A, 1]], 'cancellato dopo il sostituto riuscito, col SUO tentativo (primaIds, impronta)');
  assert.equal(finale.id, B);
});

test('senza trigger dopo l\'ultimo tentativo: non si cancella, e\' il finale (incompleto)', async () => {
  const cancellati = [];
  const { finale, tentativi } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k) => [
      senzaTrigger(1, A),
      senzaTrigger(2, B),
      { k: 3, ok: false, id: C, idNuovi: [C], idNostri: [C], steps: 0, causa: 'domanda-non-risolta' },
    ][k - 1],
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.equal(tentativi.length, 3);
  assert.deepEqual(cancellati, [A, C], 'il piu\' vecchio sostituito dal piu\' recente, il guscio vuoto del terzo cancellato');
  assert.equal(finale.id, B);
  assert.equal(finale.causa, 'senza-trigger');
  assert.equal((finale.gusciCancellati || []).includes(B), false);
});

test('senza trigger e poi rate limit: resta il candidato, e la run si ferma', async () => {
  const cancellati = [];
  const stream = [{ s: 429, b: corpoSse('rate-limit.11.sse.txt') }];
  const { finale, rateLimit, tentativi } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k) => [
      senzaTrigger(1, A),
      { k: 2, ok: false, id: null, idNuovi: [B], idNostri: [B], steps: 0, causa: causaVuoto({ workflowNato: true, stream }), rateLimit: rateLimitDaStream(stream) },
    ][k - 1],
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.equal(tentativi.length, 2);
  assert.deepEqual(cancellati, [B]);
  assert.equal(finale.id, A);
  assert.equal(rateLimit.quota, '50/giorno');
});

test('riepilogo: gli incompleti hanno la loro coda, non stanno fra i vuoti', () => {
  const esiti = [
    { n: 8, ok: true, esito: 'ok' },
    { n: 9, ok: false, esito: 'incompleto', causa: 'senza-trigger', steps: 4 },
    { n: 10, ok: false, esito: 'vuoto', causa: 'timeout' },
  ];
  assert.equal(rigaRiepilogo(esiti), 'esito askai: 1/3 con passi; vuoti: 10; incompleti (senza trigger): 09');
  const conDialogo = [...esiti, { n: 11, ok: false, esito: 'incompleto', causa: 'dialogo-aperto', steps: 11 }];
  assert.equal(rigaRiepilogo(conDialogo), 'esito askai: 1/4 con passi; vuoti: 10; incompleti (senza trigger): 09; incompleti (dialogo aperto): 11');
});
