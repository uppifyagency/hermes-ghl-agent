import { confrontaSostanza, SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyAskAi } from '../src/askai/protocol.mjs';
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));
const live = () => fixture('parent-transition-readback');

test('rilettura Accademia con parent transition conserva il candidato senza mutarlo', () => {
  const { expected, readback } = live();
  const before = structuredClone({ expected, readback });
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'conforme');
  assert.deepEqual({ expected, readback }, before);
});

test('fixture indipendente if_else prova parent owner e parentKey precedente', () => {
  const { exchange, readback } = fixture('partial-unsupported-only');
  const expected = classifyAskAi(exchange).expected;
  const sms = expected.actions.find(n => n.type === 'sms');
  const actual = readback.templates.find(n => n.id === sms.id);
  assert.notEqual(actual.parent, actual.parentKey);
  assert.equal(readback.templates.find(n => n.id === actual.parent).nodeType, 'branch-yes');
  sms.parent = sms.parentKey;
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'conforme');
});

const reject = (name, change) => test(name, () => {
  const pair = live();
  change(pair.expected, pair.readback);
  assert.equal(confrontaSostanza(pair.expected, pair.readback, SENZA_RICHIESTA).esito, 'perdita');
});
reject('parent ramo fratello resta diverso', (e, r) => { r.templates[8].parent = e.actions[5].id; });
reject('parent owner esterno resta diverso', (e, r) => { r.templates[13].parent = e.actions[6].id; });
reject('parent inesistente resta diverso', (e, r) => { r.templates[8].parent = 'missing'; });
reject('parent candidato diverso dal precedente resta diverso', (e) => { e.actions[8].parent = e.actions[4].id; });
reject('parentKey cambiato resta diverso', (e, r) => { r.templates[8].parentKey = e.actions[5].id; });
reject('next cambiato resta diverso', (e, r) => { r.templates[7].next = e.actions[9].id; });
reject('arco reciproco spezzato in entrambi i grafi non prova owner', (e, r) => { delete e.actions[7].next; delete r.templates[7].next; });
reject('transition non dichiarata in entrambi i grafi non prova owner', (e, r) => { e.actions[4].attributes.transitions = []; r.templates[4].attributes.transitions = []; });
reject('ciclo oltre owner non prova radice', (e, r) => { for (const nodes of [e.actions, r.templates]) { nodes[0].parentKey = nodes[8].id; nodes[8].next = nodes[0].id; } });
reject('antenato inesistente in entrambi i grafi non prova radice', (e, r) => { e.actions[0].parentKey = 'missing'; r.templates[0].parentKey = 'missing'; });
reject('ID duplicati non provano owner', (e, r) => { e.actions.push(structuredClone(e.actions[0])); r.templates.push(structuredClone(r.templates[0])); });
reject('attributi diversi restano diversi', (e, r) => { r.templates[8].attributes.subject = 'drift'; });
reject('settings diversi restano diversi', (e, r) => { r.settings.allowMultiple = false; });
reject('trigger diverso resta diverso', (e, r) => { r.triggers[0].type = 'contact_changed'; });
reject('sibling diverso resta diverso', (e, r) => { r.templates[8].sibling = ['missing']; });
reject('parent transition resta rigoroso', (e, r) => { r.templates[6].parent = e.actions[0].id; });

test('uguaglianza parent conserva il confronto legacy senza validazione globale del grafo', () => {
  const node = { id: 'legacy', type: 'goto', parent: 'external', parentKey: 'external', next: 'legacy' };
  assert.equal(confrontaSostanza({ actions: [node] }, { status: 'draft', templates: [structuredClone(node)], triggers: [] }, SENZA_RICHIESTA).esito, 'conforme');
});

test('rilettura Accademia if_else reale con tre parent espliciti precedenti', () => {
  const { expected, readback } = fixture('parent-ifelse-readback');
  assert.deepEqual(expected.actions.flatMap((node, index) => node.parent !== undefined && node.parent !== readback.templates[index].parent ? [index] : []), [4, 5, 6]);
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'conforme');
});

for (const [label, change] of [
  ['owner fratello', (e, r) => { r.templates[4].parent = e.actions.at(-1).id; }],
  ['branch parent diverso', (e, r) => { r.templates[2].parent = e.actions[0].id; }],
  ['branch non dichiarata', (e, r) => { e.actions[1].attributes.branches = []; r.templates[1].attributes.branches = []; }],
  ['condition-node assente', (e, r) => { delete e.actions[1].nodeType; delete r.templates[1].nodeType; }],
]) test(`if_else ${label} resta parziale`, () => {
  const { expected, readback } = fixture('parent-ifelse-readback');
  change(expected, readback);
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'perdita');
});

test('branch-no usa solo la forma else dichiarata dalla UI', () => {
  const { expected, readback } = fixture('parent-ifelse-readback');
  const branch = expected.actions.find(node => node.nodeType === 'branch-no');
  const actualBranch = readback.templates.find(node => node.id === branch.id);
  const first = { id: 'else-sms', type: 'sms', attributes: { body: 'Promemoria' }, parent: branch.id, parentKey: branch.id, next: 'else-email' };
  const last = { id: 'else-email', type: 'email', attributes: { subject: 'Promemoria', html: '<p>Richiamare il contatto</p>' }, parent: first.id, parentKey: first.id };
  branch.next = first.id;
  actualBranch.next = first.id;
  expected.actions.push(first, last);
  readback.templates.push(structuredClone(first), { ...last, parent: branch.id });
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'conforme');
  delete branch.attributes.else;
  delete actualBranch.attributes.else;
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'perdita');
});
