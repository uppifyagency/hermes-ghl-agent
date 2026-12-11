import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { classifyAskAi } from '../../src/askai/protocol.mjs';
import { osserva, generazioniDi } from '../../src/askai/dialogo.mjs';
import { destinatariAmmessiDaVoce } from '../../src/askai/destinatari.mjs';
import { trafficFromExchanges } from '../../src/askai/traffic.mjs';
import { estraiPrompt } from '../../src/run/askai-esito.mjs';
import { registraGenerazione } from '../../src/run/askai-current.mjs';
import { initializeManifest } from '../../src/run/manifest.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const slug = value => value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// I frame e il giornale sono ricostruzioni di test dai candidati/finalizzazioni ridotti.
// Non sono catture originali del browser. Location e utenti sono input espliciti del test.
export function fixtureRivalutazione(t, nome, { client = 'customer', baseRun = 'B' } = {}) {
  const fonte = JSON.parse(readFileSync(new URL(`../fixtures/askai/sostanza/${nome}.json`, import.meta.url)));
  const root = mkdtempSync(join(tmpdir(), 'askai-rivalutazione-sostanza-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = `${baseRun}R`;
  const artifactsDir = join(root, 'artifacts', client);
  const locationId = 'location-fixture-u4';
  const servizio = 'LOC00000000000000003';
  const inventory = { location: { id: locationId, name: 'Location fixture' }, users: [
    { id: servizio, name: 'Automation Acme Agency' },
    { id: 'FkwBTCA4s2Xes665ThBY', name: 'Oak Street Bakery' },
    { id: 'utente-aggiunto-fixture', name: 'Mario Rossi' },
  ] };
  const inventoryFile = join(artifactsDir, 'discovery', 'inventory.json');
  const scriviJson = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  };
  scriviJson(inventoryFile, inventory);
  const promptsText = `\`\`\`text\n${fonte.prompt}\n\`\`\`\n`;
  const prompt = estraiPrompt(promptsText)[0];
  assert.equal(prompt.nomeRichiesto, fonte.readback.name);
  const promptsFile = join(artifactsDir, 'prompts', 'rivalutazione-fixture.md');
  mkdirSync(dirname(promptsFile), { recursive: true });
  writeFileSync(promptsFile, promptsText, { mode: 0o600 });
  const spec = { client, run: baseRun, setup: { user_map: {} }, workflows: [] };
  const specPath = join(root, 'specs', `${client}.json`);
  scriviJson(specPath, spec);
  initializeManifest({ root, artifactsDir, client, location: locationId, run: baseRun, spec, specPath, workflowNames: [] });
  const receiptFile = join(artifactsDir, `askai-reserve.run-${baseRun}.json`);
  const receipt = { schemaVersion: 1, client, locationId, run: baseRun, reserveRun: run,
    specSha256: sha(readFileSync(specPath)), promptSha256: sha(promptsText), promptsPath: relative(root, promptsFile),
    items: [{ name: prompt.nomeRichiesto }] };
  scriviJson(receiptFile, receipt);
  const { ammessi, scartati } = destinatariAmmessiDaVoce({ testo: prompt.testo, utenti: inventory.users, userMap: spec.setup.user_map, servizio });
  const destinatari = { destinatariAmmessi: ammessi, servizio, scartati };
  const readback = { ...structuredClone(fonte.readback), locationId, parentId: null, listParentId: null,
    scopeBinding: 'canonical-location-request-v1', steps: fonte.readback.templates.length,
    stepTypes: fonte.readback.templates.map(a => a.type), triggerIds: fonte.readback.triggers.map(tr => tr.id),
    impronta: createHash('md5').update(JSON.stringify({ templates: fonte.readback.templates, triggers: fonte.readback.triggers })).digest('hex') };
  const exchanges = fonte.giri.map((g, i) => {
    const finalization = { ...structuredClone(g.finalizzazione), contractVersion: 'workflow-authoring-result-v2',
      target: { ...g.finalizzazione.target, locationId },
      candidate: { ...g.candidato.settings, name: g.candidato.name,
        workflowData: { templates: structuredClone(g.candidato.actions) }, triggers: structuredClone(g.candidato.triggers) } };
    const frames = [
      { type: 'tool-input-start', toolCallId: `final-${i}`, toolName: 'finalizeWorkflow' },
      { type: 'tool-output-available', toolCallId: `final-${i}`, output: finalization },
      { type: 'finish', finishReason: 'stop' },
    ];
    return { id: i + 1, method: 'POST', url: `https://fixture/workflow/${locationId}/v3/ai/message`,
      requestBody: JSON.stringify({ trigger: 'submit-message', state: { chatOnly: false } }),
      response: { status: 200, complete: true, body: frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n' } };
  });
  const protocol = classifyAskAi(exchanges.at(-1));
  const giri = [{ n: 1, osservazione: null, mossa: { kind: 'prompt' }, stato: 'inviata', a: '2026-10-28T18:00:00.000Z' }];
  exchanges.forEach((exchange, i) => {
    const osservazione = osserva({ exchange, readback, richiesta: { ...destinatari, passiVisti: [] } });
    delete osservazione.sostanza;
    delete osservazione.passi;
    delete osservazione.candidato;
    delete osservazione.verifica;
    osservazione.conforme = i === exchanges.length - 1 && ['bakery-06', 'bakery-07'].includes(nome);
    giri.push({ n: giri.length + 1, osservazione,
      mossa: i === exchanges.length - 1 ? { kind: 'chiudi', perche: 'chiusura legacy di test' } : { kind: 'scrivi', testo: 'Riproduzione del giro successivo della fixture.' },
      stato: 'inviata', a: '2026-10-28T18:01:00.000Z' });
  });
  const journal = { schema: 1, voce: { n: prompt.n, nome: prompt.nomeRichiesto, richiedeTrigger: prompt.richiedeTrigger },
    workflowId: readback.id, fine: { motivo: 'chiudi', at: '2026-10-28T18:02:00.000Z' }, inizioPassaggio: 0, giri };
  const statoStorico = { 'bakery-06': 'chiusa-con-pendenze', 'bakery-07': 'chiusa' }[nome]
    ?? (readback.steps ? 'incompleta' : 'vuota');
  const dialogo = { stato: statoStorico, pendenze: giri.at(-1).osservazione.finalizzazione.pendenze,
    perche: ['chiusa', 'chiusa-con-pendenze'].includes(statoStorico) ? null : 'rilettura diversa dal candidato nel confronto legacy di test',
    motivo: journal.fine.motivo, workflowId: readback.id, lettura: giri.at(-1).osservazione.lettura,
    generazioni: generazioniDi(journal, false), giri: journal.giri.length, domandeViste: 0, domandeRisposte: 0 };
  const ok = ['chiusa', 'chiusa-con-pendenze'].includes(dialogo.stato);
  const row = registraGenerazione({ captureFormatVersion: 3, n: prompt.n, nomeRichiesto: prompt.nomeRichiesto,
    id: readback.id, attempted: true, nonTentata: false, ok, esito: ok ? 'ok' : 'incompleto', causa: ok ? null : 'rilettura-difforme',
    nomeDalBuilder: readback.name, nomeRispettato: true, status: 'draft', steps: readback.steps,
    stepTypes: readback.stepTypes, triggers: readback.triggers, triggerIds: readback.triggerIds,
    finalization: protocol.finalization, protocol, pendenze: dialogo.pendenze, dialogo }, 'fixture-legacy-ridotta');
  const dir = join(artifactsDir, 'askai', run, `${String(prompt.n).padStart(2, '0')}-${slug(prompt.nomeRichiesto)}`);
  const put = (name, value) => scriviJson(join(dir, name), value);
  put('readback.json', readback);
  put('dialogo.json', journal);
  put('esito.json', row);
  put('protocol.json', protocol);
  put('traffic.json', exchanges);
  const traffic = trafficFromExchanges(exchanges);
  put('traffico.json', traffic);
  let letture = 0;
  const opts = { root, dir, client, locationId, run, receiptFile, prompt, row, destinatari,
    readWorkflow: async id => { assert.equal(id, readback.id); letture++; return structuredClone(readback); } };
  return { root, dir, opts, row, journal, readback, receiptFile, receipt, prompt, protocol,
    artifactsDir, run, baseRun, client, locationId, inventory, inventoryFile, servizio, destinatari,
    spec, specPath, promptsFile, promptsText, fonte, exchanges, exchange: exchanges.at(-1), traffic, put, reads: () => letture };
}
