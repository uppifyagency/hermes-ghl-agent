import test from 'node:test';
import assert from 'node:assert/strict';
import { A, chain, condizioneTag } from '../src/ghl/wf-schema.mjs';
import { routerControlFlowProblems, lowerRouterControlFlow, normalizeControlFlowGraph } from '../src/ghl/wf-router-control-flow.mjs';
import { readFileSync } from 'node:fs';

process.env.GHL_LOCATION_ID = 'fixture-location';
const { controllaCatena, expectedReuseTemplates } = await import('../src/run/review.mjs');
const { compile } = await import('../src/compile/compile.mjs');
const { erroriContestoOpportunita } = await import('../src/compile/trigger/contesto-opportunita.mjs');
const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url)));
const compileSteps = (steps, kind = 'manual') => compile({ client: 'fixture', run: 'CF', workflows: [{ name: 'Control flow', trigger: { kind }, steps }] }, inventory);

const jump = to => ({ id: 'jump', type: 'goto', name: 'Torna', attributes: {}, _gotoTo: to });
const router = (name, steps) => A.ramifica({ name, rami: [
  { nome: 'sì', condizioni: [condizioneTag('x')], passi: steps },
  { nome: 'no', condizioni: [condizioneTag('x', { negato: true })], passi: [] },
] });
const multi = steps => ({ id: 'multi', name: 'Multipath', type: 'wait', attributes: { startAfter: { value: 15, type: 'days' } }, percorsi: [
  { nodo: { id: 'timeout', type: 'transition', name: 'Timeout', attributes: {} }, passi: steps },
] });
const ancestors = (graph, id) => {
  const map = new Map(graph.map(n => [n.id, n])); const out = []; let n = map.get(id);
  while (n?.parentKey) { n = map.get(n.parentKey); if (n) out.push(n); }
  return out;
};

test('chain lowers every V1 ancestor of a nested goto, deterministically and without mutation', () => {
  const tree = [A.wait({ name: 'Target', value: 15 }), router('Esterno', [router('Interno', [multi([jump('Target')])])])];
  const snapshot = structuredClone(tree); const graph = chain(tree);
  assert.equal(ancestors(graph, 'jump').filter(n => n.type === 'router').length, 0);
  assert.equal(graph.filter(n => n.type === 'if_else' && n.nodeType === 'condition-node').length, 4);
  assert.deepEqual(chain(tree), graph); assert.deepEqual(tree, snapshot);
  assert.equal(graph.find(n => n.id === 'jump').attributes.targetNodeId, tree[0].id);
});

test('review validates captured V2 envelopes independent of JSON key order', () => {
  const graph = chain([A.wait({ name: 'Target', value: 15 }), router('Decisione', [multi([jump('Target')])])]);
  assert.deepEqual(controllaCatena(graph), []);
  const reordered = graph.map(n => ({ ...n, attributes: Object.fromEntries(Object.entries(n.attributes).reverse()) }));
  assert.deepEqual(controllaCatena(reordered), []);
});

test('V2 envelopes derive from the readback witness, not Router flags', () => {
  const witness = JSON.parse(readFileSync(new URL('./fixtures/askai-v3/bakery-wait-loop.json', import.meta.url))).readback.templates;
  const graph = chain([A.wait({ name: 'Target', value: 15 }), router('Decisione', [multi([jump('Target')])])]);
  for (const kind of ['branch-yes', 'branch-no']) {
    assert.deepEqual(graph.find(n => n.nodeType === kind).attributes, witness.find(n => n.type === 'if_else' && n.nodeType === kind).attributes);
  }
  const actual = graph.find(n => n.nodeType === 'condition-node').attributes;
  const source = witness.find(n => n.type === 'if_else' && n.nodeType === 'condition-node').attributes;
  for (const key of ['currentRecipeType', 'operator', 'if', 'version', 'showErrors', 'branchNameError']) assert.deepEqual(actual[key], source[key]);
});

test('review rejects malformed V2 and does not relax V1', () => {
  const graph = chain([A.wait({ name: 'Target', value: 15 }), router('Decisione', [multi([jump('Target')])])]);
  for (const change of [
    g => { g.find(n => n.nodeType === 'condition-node').attributes.version = 1; },
    g => { g.find(n => n.nodeType === 'condition-node').next.reverse(); },
    g => { g.find(n => n.nodeType === 'condition-node').attributes.branches.push({}); },
    g => { g.find(n => n.nodeType === 'branch-no').attributes = { routerBranch: true }; },
    g => { g.find(n => n.nodeType === 'branch-yes').attributes.if = true; },
    g => { g.find(n => n.nodeType === 'branch-no').sibling = []; },
    g => { g.find(n => n.nodeType === 'branch-no').parent = 'missing'; },
    g => { g.find(n => n.nodeType === 'branch-no').type = 'router'; },
    g => { g.find(n => n.nodeType === 'condition-node').attributes.branches[0].segments[0].conditions = []; },
  ]) {
    const broken = structuredClone(graph); change(broken); assert.ok(controllaCatena(broken).length);
  }
  const v1 = chain([router('V1', [])]);
  v1.find(n => n.nodeType === 'branch-yes').nodeType = 'branch-no';
  assert.ok(controllaCatena(v1).some(s => /V1/.test(s)));
  const v1MissingMarker = chain([router('V1', [])]);
  delete v1MissingMarker.find(n => n.nodeType === 'branch-yes').attributes.routerBranch;
  assert.ok(controllaCatena(v1MissingMarker).some(s => /routerBranch/.test(s)));
});

test('recursive Goal remains fail-closed, including when goto would lower the ancestor', () => {
  const goal = A.goal({ name: 'Goal', tag: 'x', azione: 'continue' });
  assert.throws(() => chain([router('R', [multi([goal])])]), /workflow_goal.*Router branch/);
  const r = router('R', [multi([jump('Target')])]); r.rami[1].passi = [goal];
  assert.throws(() => chain([A.wait({ name: 'Target', value: 15 }), r]), /workflow_goal.*Router branch/);
  assert.equal(chain([goal])[0].type, 'workflow_goal');
});

test('all V1 ancestors are converted at arbitrary containment depth; unrelated routers stay V1', () => {
  for (let depth = 1; depth <= 12; depth++) {
    let steps = [multi([jump('Target')])];
    for (let i = 0; i < depth; i++) steps = [router(`R${i}`, steps)];
    const tree = [A.wait({ name: 'Target', value: 15 }), ...steps];
    const graph = chain(tree);
    assert.equal(graph.some(n => n.type === 'router'), false);
    assert.equal(graph.filter(n => n.nodeType === 'condition-node').length, depth * 2);
    assert.deepEqual(controllaCatena(graph), []);
  }
  const r = router('Outer', [multi([jump('Target')])]);
  r.rami[1].passi = [router('Unrelated', [])];
  const graph = chain([A.wait({ name: 'Target', value: 15 }), r]);
  assert.equal(graph.find(n => n.name === 'Unrelated').type, 'router');
});

test('multi-segment predicate IDs, operators and literal values are copied byte-for-byte', () => {
  const r = router('R', [multi([jump('Target')])]);
  r.rami[0].segmenti = [
    { id: 'segment-one', operator: 'or', conditions: [{ id: 'condition-id', operator: 'or', conditionType: 'opportunities', conditionSubType: 'pipelineStageId', conditionOperator: '!=', conditionValue: 'literal-stage-ID' }] },
    { id: 'segment-two', operator: 'and', conditions: [{ id: 'condition-two', operator: 'and', conditionType: 'contact_detail', conditionSubType: 'custom_fields.F', conditionOperator: 'has_value', conditionValue: ['literal', 'values'] }] },
  ];
  const tree = [A.wait({ name: 'Target', value: 15 }), r];
  const graph = chain(tree);
  assert.deepEqual(graph.find(n => n.id === r.id).attributes.branches[0].segments, r.rami[0].segmenti);
  assert.deepEqual(controllaCatena(graph), []);
});

test('no violation is an identity no-op, including plain multipath/goto and stepIndex', () => {
  const tree = [A.customCode({ name: 'Code', code: 'return 1' }), A.wait({ name: 'Target', value: 15 }), multi([jump('Target')])];
  const graph = chain(tree);
  assert.equal(lowerRouterControlFlow(graph), graph);
  assert.equal(graph[0].stepIndex, 1);
  const plain = chain([router('R', [A.sms({ body: 'hello' })])]);
  assert.equal(lowerRouterControlFlow(plain), plain);
});

test('goto resolution retains backward-only, duplicate nearest, terminal and wait-cycle contracts', () => {
  assert.throws(() => chain([router('R', [jump('Later')]), A.wait({ name: 'Later', value: 1 })]), /biforca/);
  assert.throws(() => chain([router('R', [jump('Missing')])]), /nessun passo/);
  const r = router('R', [jump('R')]);
  assert.throws(() => chain([r]), /ciclo stretto/);
  r.rami[0].passi.unshift(A.wait({ value: 15 }));
  const graph = chain([r]);
  assert.equal(graph.find(n => n.id === 'jump').attributes.targetNodeId, r.id);
  assert.equal(Object.hasOwn(graph.find(n => n.id === 'jump'), 'next'), false);
  const first = A.wait({ name: 'Duplicate', value: 1 });
  const nearest = A.wait({ name: 'Duplicate', value: 15 });
  assert.equal(chain([first, nearest, router('R', [jump('Duplicate')])]).find(n => n.id === 'jump').attributes.targetNodeId, nearest.id);
  assert.throws(() => chain([A.wait({ name: 'Target', value: 1 }), router('R', [jump('Target'), A.sms({ body: 'unreachable' })])]), /non e' l'ultimo/);
});

function reminderTree() {
  const condition = (field, op, value) => ({ id: `predicate:${field}:${op}`, operator: 'and', conditionType: 'opportunities', conditionSubType: field, conditionOperator: op, conditionValue: value });
  const wait = (id, timeoutSteps) => ({ id, name: id, type: 'wait', attributes: {
    type: 'condition', startAfter: { type: 'days', value: 15, when: 'after' },
    transitions: [{ id: `${id}:met`, condition: 'primary' }, { id: `${id}:timeout`, condition: 'timeout' }],
  }, percorsi: [
    { nodo: { id: `${id}:met`, name: 'Met', type: 'transition', attributes: {} }, passi: [] },
    { nodo: { id: `${id}:timeout`, name: 'Timeout', type: 'transition', attributes: {} }, passi: timeoutSteps },
  ] });
  const decision = A.ramifica({ name: 'Ricontrolla', rami: [
    { nome: 'Ancora in attesa', condizioni: [condition('pipelineStageId', '==', 'stage-id'), condition('status', '==', 'open')], passi: [A.sms({ name: 'Chiedi data', body: 'Data?' }), wait('next-wait', [jump('Ricontrolla')])] },
    { nome: 'Non aperta', condizioni: [condition('status', '!=', 'open')], passi: [] },
    { nome: 'Altra fase', condizioni: [condition('pipelineStageId', '!=', 'stage-id')], passi: [] },
  ] });
  return [A.sms({ name: 'Conferma', body: 'Confermato' }), wait('first-wait', [decision])];
}

function rawReminder(tree) {
  const copy = structuredClone(tree);
  const last = copy[1].percorsi[1].passi[0].rami[0].passi[1].percorsi[1].passi[0];
  last.type = 'add_notes';
  const graph = chain(copy);
  const jumpNode = graph.find(n => n.id === 'jump');
  jumpNode.type = 'goto'; delete jumpNode._gotoTo;
  jumpNode.attributes = { targetNodeId: graph.find(n => n.name === 'Ricontrolla').id };
  return graph;
}

// Offline model, with explicitly met-before-timeout tie handling; not a GHL firing claim.
function trace(graph, events, horizon = 91) {
  const map = new Map(graph.map(n => [n.id, n]));
  const state = at => Object.assign({ pipelineStageId: 'stage-id', status: 'open', date: false }, ...events.filter(e => e.t <= at).map(e => e.state));
  const matches = (b, s) => b.segments.some(segment => segment.conditions.every(c => c.conditionOperator === '!=' ? s[c.conditionSubType] !== c.conditionValue : s[c.conditionSubType] === c.conditionValue));
  let n = graph.find(n => !n.parentKey), time = 0, budget = 1000; const sends = [];
  while (n && time <= horizon && budget--) {
    let next = n.next;
    if (n.type === 'sms') sends.push([time, n.name]);
    if (n.type === 'wait') {
      const deadline = time + n.attributes.startAfter.value;
      const hit = state(time).date ? time : events.find(e => e.t >= time && e.t <= deadline && state(e.t).date)?.t;
      time = hit ?? deadline;
      next = n.attributes.transitions.find(t => t.condition === (hit === undefined ? 'timeout' : 'primary')).id;
    } else if (n.nodeType === 'condition-node') {
      next = n.attributes.branches.find(b => matches(b, state(time)))?.id || (n.type === 'if_else' ? n.next[1] : undefined);
    } else if (n.type === 'goto') next = n.attributes.targetNodeId;
    n = map.get(next);
  }
  assert.ok(budget > 0, 'cycle without temporal progress');
  return sends.filter(([t]) => t <= horizon);
}

test('15-day reminders, predicate bytes, terminal branches and target survive the ladder', () => {
  const tree = reminderTree(); const before = rawReminder(tree); const after = chain(tree);
  assert.ok(routerControlFlowProblems(before).length);
  assert.deepEqual(routerControlFlowProblems(after), []);
  assert.deepEqual(controllaCatena(after), []);
  assert.deepEqual(lowerRouterControlFlow(before), after);
  const original = before.find(n => n.nodeType === 'condition-node');
  assert.deepEqual(after.filter(n => n.nodeType === 'condition-node').map(n => n.attributes.branches[0].id), original.attributes.branches.map(b => b.id));
  for (const branch of original.attributes.branches) {
    assert.deepEqual(after.find(n => n.nodeType === 'condition-node' && n.attributes.branches[0].id === branch.id).attributes.branches[0].segments, branch.segments);
    if (!before.find(n => n.id === branch.id).next) assert.equal(Object.hasOwn(after.find(n => n.id === branch.id), 'next'), false);
  }
  for (const n of before.filter(n => ['sms', 'wait', 'goto', 'transition'].includes(n.type))) assert.deepEqual(after.find(x => x.id === n.id).attributes, n.attributes);
  assert.deepEqual(trace(after, []).filter(([, n]) => n === 'Chiedi data').map(([day]) => day), [15, 30, 45, 60, 75, 90]);
  for (const t of [0, 1, 14, 15, 16, 29, 30, 31, 44, 45, 60, 90]) {
    for (const state of [{ date: true }, { pipelineStageId: 'other' }, { status: 'won' }, { status: 'lost' }, { pipelineStageId: 'other', status: 'lost' }]) {
      assert.deepEqual(trace(after, [{ t, state }]), trace(before, [{ t, state }]));
    }
  }
  assert.equal(trace(after, [{ t: 14, state: { date: true } }]).filter(([, n]) => n === 'Chiedi data').length, 0);
});

test('later nonterminal branches are kept, with overlapping predicates in original order', () => {
  const tree = reminderTree();
  const r = tree[1].percorsi[1].passi[0];
  r.rami[1].passi = [A.sms({ name: 'Second branch', body: 'Second' })];
  r.rami[2].passi = [A.sms({ name: 'Third branch', body: 'Third' })];
  const before = rawReminder(tree); const after = chain(tree);
  for (const state of [{ status: 'lost' }, { pipelineStageId: 'other' }, { status: 'lost', pipelineStageId: 'other' }]) {
    assert.deepEqual(trace(after, [{ t: 1, state }]), trace(before, [{ t: 1, state }]));
  }
  assert.deepEqual(trace(after, [{ t: 1, state: { status: 'lost', pipelineStageId: 'other' } }]).at(-1), [15, 'Second branch']);
});

test('untouched graphs remain identity no-ops before generated-ID validation', () => {
  const raw = [{ type: 'create_opportunity' }, { type: 'internal_update_opportunity' }];
  assert.equal(lowerRouterControlFlow(raw), raw);
});

const specRouter = steps => ({ type: 'if_else', name: 'Guard', branches: [
  { name: 'Tagged', hasTag: inventory.tags[0], steps },
  { name: 'Other', notHasTag: inventory.tags[0], steps: [] },
] });

test('real compiler admits direct/nested goto but rejects nested Goal recursively', () => {
  for (const tail of [
    [{ type: 'goto', name: 'Jump', to: 'Target' }],
    [{ type: 'wait_condition', name: 'Wait data', allowEmptyExit: true, tag: inventory.tags[0], timeout: { value: 15, unit: 'days' }, branches: [{ when: 'met', steps: [] }, { when: 'timeout', steps: [{ type: 'goto', name: 'Jump', to: 'Target' }] }] }],
  ]) {
    const result = compileSteps([{ type: 'wait', name: 'Target', value: 15, unit: 'days' }, specRouter(tail)]);
    assert.deepEqual(result.errors, []);
    const graph = chain(result.plan[0].steps);
    assert.equal(ancestors(graph, graph.find(n => n.type === 'goto').id).some(n => n.type === 'router'), false);
    assert.deepEqual(controllaCatena(graph), []);
  }
  const bad = compileSteps([specRouter([{ type: 'find_opportunity', name: 'Find', branches: [{ when: 'found', steps: [{ type: 'goal', name: 'Goal', tag: inventory.tags[0], whenUnmet: 'continue' }] }, { when: 'not_found', steps: [] }] }])]);
  assert.equal(bad.plan.length, 0);
  assert.ok(bad.errors.some(e => /workflow_goal.*non si puo/.test(e)), bad.errors.join('\n'));
});

test('V2 containment cannot grant opportunity selection; event and executed Find still can', () => {
  const update = A.updateOpportunity({ name: 'Update', status: 'won' });
  const r = router('Guard', [update, A.wait({ value: 15 }), jump('Guard')]);
  const tree = [r]; const templates = chain(tree);
  assert.deepEqual(erroriContestoOpportunita(tree, { triggerKind: 'opportunity_changed', templates }), []);
  assert.ok(erroriContestoOpportunita(tree, { triggerKind: 'manual', templates }).length);
  const find = { id: 'find', type: 'find_opportunity', name: 'Find', attributes: {}, percorsi: [
    { nodo: { id: 'found', type: 'transition', name: 'Opportunity Found' }, passi: tree },
    { nodo: { id: 'notfound', type: 'transition', name: 'Opportunity Not Found' }, passi: [{ ...jump('Guard'), id: 'bypass' }] },
  ] };
  assert.ok(erroriContestoOpportunita([find], { triggerKind: 'manual' }).some(e => /percorso next\/goto/.test(e)));
  find.percorsi[1].passi = [];
  assert.deepEqual(erroriContestoOpportunita([find], { triggerKind: 'manual' }), []);
});

test('saved-graph normalization compares current chain and exact historical V1 without relowering history', () => {
  const a = reminderTree(), b = reminderTree();
  const original = rawReminder(a);
  const current = normalizeControlFlowGraph(chain(a));
  assert.deepEqual(current, normalizeControlFlowGraph(chain(b)));
  assert.notDeepEqual(current, normalizeControlFlowGraph(original));
  const changed = structuredClone(a); changed[1].attributes.startAfter.value = 16;
  assert.notDeepEqual(current, normalizeControlFlowGraph(chain(changed)));
});

test('real selective-reuse review compares V2 payloads across recompilation and rejects V1/semantic drift', () => {
  const current = { name: 'Same', steps: reminderTree(), triggers: [] };
  const saved = chain(reminderTree());
  const row = templates => ({ save: { templates, autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } });
  assert.equal(expectedReuseTemplates(current, row(saved)), saved);
  assert.throws(() => expectedReuseTemplates(current, row(rawReminder(current.steps))), /differ/);
  for (const change of [
    g => { g.find(n => n.nodeType === 'condition-node').attributes.branches[0].segments[0].conditions[0].conditionValue = 'renamed-stage'; },
    g => { g.find(n => n.type === 'wait').attributes.startAfter.value = 16; },
    g => { g.find(n => n.type === 'goto').attributes.targetNodeId = g[0].id; },
    g => { g.find(n => n.nodeType === 'branch-no').next = g[0].id; },
  ]) {
    const drifted = structuredClone(saved); change(drifted);
    assert.throws(() => expectedReuseTemplates(current, row(drifted)), /differ/);
  }
});
