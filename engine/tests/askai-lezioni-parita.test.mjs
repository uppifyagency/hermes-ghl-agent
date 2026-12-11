import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { classifyAskAi } from '../src/askai/protocol.mjs';
import { confrontaSostanza, lezioniDa, SENZA_RICHIESTA, VERSIONE_CONFRONTO } from '../src/askai/sostanza.mjs';
import { raccogliOsservati, markdownStato, costruisciTabella, sintesi } from '../scripts/parita-askai.mjs';

const fixture = nome => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${nome}.json`, import.meta.url)));
const radice = t => {
  const root = mkdtempSync(join(tmpdir(), 'askai-lezioni-parita-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const scrivi = (root, percorso, value) => {
  const file = join(root, percorso);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value, { mode: 0o600 });
};
const esito = (root, percorso, lezioni, n = 1) => scrivi(root, percorso, JSON.stringify({
  n, nomeRichiesto: `Voce fixture ${n}`, confronto: { versione: VERSIONE_CONFRONTO, lezioni },
}));
const attesa = nome => {
  const f = fixture(nome);
  const confronto = confrontaSostanza(classifyAskAi(f.exchange).expected, f.readback, SENZA_RICHIESTA);
  const lezioni = lezioniDa(confronto).filter(l => l.tipo === 'wait' && l.percorso === 'loopIdentified');
  assert.ok(lezioni.length, `${nome}: la cattura deve contenere la normalizzazione di wait`);
  return lezioni;
};
const riepilogo = extra => ({ generatoIl: '2026-10-28', sintesi: sintesi([]), voci: [], vociSoloCompilatore: [], ...extra });
const rigaWait = oss => (oss.lezioni ?? []).find(l => l.tipo === 'wait' && l.percorso === 'loopIdentified' && l.regola === 'derivato:wait-loopIdentified');

test('U5 parita: due voci reali senza stream mostrano wait loopIdentified true -> false', t => {
  const root = radice(t);
  const percorsi = [
    'artifacts/harbor-bistro/askai/AI1R/06-wait/esito.json',
    'artifacts/oak-street-bakery/askai/AI-bisR/15-wait/esito.json',
  ];
  esito(root, percorsi[0], attesa('antica-wait-loop'), 6);
  esito(root, percorsi[1], attesa('bakery-wait-loop'), 15);
  const oss = raccogliOsservati(root);
  const wait = rigaWait(oss);
  assert.deepEqual(wait ? { tipo: wait.tipo, percorso: wait.percorso, regola: wait.regola, da: wait.da, a: wait.a, voci: wait.voci } : null,
    { tipo: 'wait', percorso: 'loopIdentified', regola: 'derivato:wait-loopIdentified', da: true, a: false, voci: 2 });
  assert.deepEqual(wait.prove.map(p => p.percorso).sort(), percorsi.sort());
  assert.deepEqual(wait.prove.map(p => [p.cliente, p.voce]).sort(), [['harbor-bistro', 6], ['oak-street-bakery', 15]]);
  assert.ok(wait.prove.every(p => typeof p.fonte === 'string' && p.fonte.length > 0));
  const md = markdownStato(riepilogo({ lezioni: oss.lezioni }));
  assert.match(md, /^## Come GHL salva$/m);
  const riga = md.split('\n').find(l => l.includes('loopIdentified') && l.includes('wait'))?.replaceAll('`', '') ?? '';
  assert.match(riga, /true\s*->\s*false/);
  assert.match(riga, /\|\s*2(?: voci)?\s*\|/);
});

test('U5 parita: due wait uguali nella stessa voce e fonti sovrapposte contano una sola voce', t => {
  const root = radice(t);
  const percorso = 'artifacts/northwind-realty/askai/AR/01-voce/esito.json';
  const lezioni = attesa('antica-wait-loop');
  esito(root, percorso, [...lezioni, ...lezioni]);
  const oss = raccogliOsservati(root, [
    { fonte: 'fonte-prima', dir: 'artifacts/northwind-realty/askai', riletto: true },
    { fonte: 'fonte-sovrapposta', dir: 'artifacts/northwind-realty/askai/AR', riletto: true },
  ]);
  const wait = rigaWait(oss);
  assert.equal(wait?.voci, 1);
  assert.deepEqual(wait.prove.map(p => [p.fonte, p.percorso]), [['fonte-prima', percorso]]);
});

test('U5 parita: una lezione candidata resta nella sezione da provare e non diventa forma vera', t => {
  const root = radice(t);
  const f = fixture('bakery-wait-loop');
  const candidato = classifyAskAi(f.exchange).expected;
  const indice = candidato.actions.findIndex(a => a.type === 'wait');
  candidato.actions[indice].attributes.campoNonGovernato = 'chiesto';
  f.readback.templates[indice].attributes.campoNonGovernato = 'diverso';
  const confronto = confrontaSostanza(candidato, f.readback, SENZA_RICHIESTA);
  assert.equal(confronto.esito, 'perdita');
  const lezioni = lezioniDa(confronto).filter(l => l.percorso === 'loopIdentified' || l.percorso === 'campoNonGovernato');
  esito(root, 'artifacts/oak-street-bakery/askai/AI-bisR/15-wait/esito.json', lezioni, 15);
  const oss = raccogliOsservati(root);
  const righe = costruisciTabella({ catalogo: { voci: {} }, osservati: oss, campagna: {}, compilatore: { action: {}, trigger: {} } });
  assert.deepEqual(righe, [], 'le lezioni non promuovono un tipo nel catalogo delle forme vere');
  const md = markdownStato(riepilogo({ lezioni: oss.lezioni }));
  assert.match(md, /^## Da provare per DERIVATI$/m);
  const [salvate, candidate] = md.split('## Da provare per DERIVATI');
  assert.equal(salvate.includes('lezione-candidata:'), false);
  assert.match(salvate, /derivato:wait-loopIdentified/);
  assert.match(candidate, /lezione-candidata:contenuto-cambiato/);
  assert.match(candidate, /campoNonGovernato/);
});

test('U5 parita: un out vecchio senza lezioni resta leggibile', t => {
  const root = radice(t);
  scrivi(root, 'artifacts/cliente-legacy/askai/LR/01-voce/esito.json', JSON.stringify({ n: 1, ok: true }));
  const oss = raccogliOsservati(root);
  assert.deepEqual(oss.lezioni ?? [], []);
  assert.doesNotThrow(() => markdownStato(riepilogo()));
  assert.match(markdownStato(riepilogo()), /^## Stato per voce$/m);
});

test('U5 parita: le lezioni dei nuovi clienti entrano senza allargare le fonti delle azioni', t => {
  const root = radice(t);
  const base = 'artifacts/cliente-nuovo/askai/NR/01-voce';
  esito(root, `${base}/esito.json`, attesa('bakery-wait-loop'));
  const evento = { type: 'data-workflow-event', data: { type: 'workflow:complete', payload: { result: {
    workflow: { actions: [{ type: 'sms', attributes: { body: 'Messaggio fixture' } }], triggers: [] },
  } } } };
  scrivi(root, `${base}/generation.sse.txt`, `data: ${JSON.stringify(evento)}\n\n`);
  const oss = raccogliOsservati(root);
  assert.equal(oss.action.size, 0, 'il nuovo cliente non amplia le catture del catalogo');
  assert.equal(oss.trigger.size, 0);
  assert.equal(rigaWait(oss)?.voci, 1);
});
