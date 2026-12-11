// L'aggancio dei segreti della famiglia 3 (apiKeyEnv/apiSecretEnv): il valore vero entra
// solo nel corpo delle PUT di saveWorkflow; review, prova-voce e l'harvest di discover
// vedono il segnaposto o [REDACTED].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inv = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inv.location.id;
const { compilaCaso } = await import(join(ROOT, 'src/compile/casi-voce.mjs'));
const { risolviSegreti, mascheraRiletto } = await import(join(ROOT, 'src/compile/azioni/famiglia3-strumenti.mjs'));
const { segretiNonRisolti } = await import(join(ROOT, 'src/run/review.mjs'));
const { oscuraSegreti } = await import(join(ROOT, 'src/ghl/discover.mjs'));

// composto a runtime: scritto per intero, scan-sensitive fermerebbe questo file
const FINTO = ['sk', 'test', 'finto', 'aggancio', '000'].join('-');
const chatgpt = () => compilaCaso({
  voce: 'chatgpt', tipo: 'azione', passi: [{ type: 'chatgpt', name: 'Riassunto', prompt: 'p', apiKeyEnv: 'OPENAI_API_KEY_AGGANCIO' }],
}, inv).templates[0];

test('il ciclo di salvataggio risolve i segreti prima della prima PUT e li manda solo nel corpo', () => {
  const src = readFileSync(join(ROOT, 'src/ghl/wf.mjs'), 'utf8');
  const funzione = (firma) => {
    const inizio = src.indexOf(firma);
    assert.ok(inizio > 0, firma);
    return src.slice(inizio, src.indexOf('\n}\n', inizio));
  };
  assert.ok(funzione('async function corpoConSegreti(').includes('risolviSegreti(templates, envCliente)'));
  assert.ok(!src.includes('risolviSegreti(templates, process.env)'), 'i segreti vengono solo da clients/<slug>.env, non dall ambiente del processo');
  for (const firma of ['export async function scriviWorkflow(', 'export async function saveWorkflow(']) {
    const corpo = funzione(firma);
    const risolve = corpo.indexOf('await corpoConSegreti(templates)');
    assert.ok(risolve > 0 && risolve < corpo.indexOf('await eseguiPiano('), `${firma}: segreti risolti prima della prima scrittura`);
    assert.ok(!/(templates|save): \{?[^}]*\bcorpo\b/.test(corpo.replace(/\{ esistente, triggerOsservati, cancellabili, publish, corpo \}/, '')), `${firma}: al chiamante (e agli artifact) torna la copia col segnaposto`);
  }
  const passi = funzione('function passiDelSalvataggio(');
  assert.equal((passi.match(/workflowData: \{ templates: corpo \}/g) || []).length, 1, 'un solo corpo, col valore risolto');
  assert.equal((passi.match(/corpoSalvataggio\(s\.versioneAttesa, s\)/g) || []).length, 2, 'PUT e auto-save portano il corpo risolto');
  assert.equal((src.match(/workflowData: \{ templates \}/g) || []).length, 0, 'nessuna PUT col segnaposto');
});

test('review: il riletto mascherato non porta il valore, e un segnaposto riletto e\' una differenza', () => {
  const mandato = chatgpt();
  const [scritto] = risolviSegreti([mandato], { OPENAI_API_KEY_AGGANCIO: FINTO });
  assert.deepEqual(segretiNonRisolti(mandato, scritto), []);
  assert.ok(!JSON.stringify(mascheraRiletto(mandato, scritto)).includes(FINTO));
  const nonRisolto = segretiNonRisolti(mandato, mandato, 'steps[0]');
  assert.equal(nonRisolto.length, 1);
  assert.equal(nonRisolto[0].percorso, 'steps[0].attributes.apiKey');
  const vuoto = segretiNonRisolti(mandato, { ...scritto, attributes: { ...scritto.attributes, apiKey: '' } });
  assert.equal(vuoto.length, 1);
  assert.ok(!JSON.stringify([...nonRisolto, ...vuoto]).includes(FINTO));
});

test('discover: l\'harvest dei workflow oscura i campi segreti per nome', () => {
  const out = oscuraSegreti([{ type: 'chatgpt', attributes: { apiKey: FINTO, prompt: 'p', nested: { api_secret: 'x-y', authorization: 'Bearer z' } } },
    { type: 'x', attributes: { apiKey: '', api_key: '[REDACTED:env:A_B_C]' } }]);
  assert.ok(!JSON.stringify(out).includes(FINTO));
  assert.equal(out[0].attributes.prompt, 'p');
  assert.equal(out[0].attributes.nested.api_secret, '[REDACTED]');
  assert.equal(out[0].attributes.nested.authorization, '[REDACTED]');
  assert.equal(out[1].attributes.apiKey, '', 'un campo vuoto resta vuoto');
  assert.equal(out[1].attributes.api_key, '[REDACTED:env:A_B_C]');
});
