import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// Envelopes: tests/fixtures/askai-v3/bakery-wait-loop.json, readback.templates.
// Evidence of stored shape only: not provider validation or runtime certification.
const decisionAttributes = {
  currentRecipeType: 'CUSTOM', operator: 'and', if: true, version: 2,
  showErrors: false, branchNameError: 'Branch name cannot be empty!',
};
const yesAttributes = { if: false, conditionName: 'Condition', operator: 'and', branches: [] };
const noAttributes = { else: true };
const same = isDeepStrictEqual;

function ancestors(node, byId) {
  const result = []; const seen = new Set([node.id]);
  while (node.parentKey) {
    if (seen.has(node.parentKey)) throw new Error('Router control flow: cyclic parentKey');
    seen.add(node.parentKey);
    node = byId.get(node.parentKey);
    if (!node) throw new Error('Router control flow: missing parentKey target');
    result.push(node);
  }
  return result;
}

/** Inspect containment, not execution edges: multipath does not reset V1 scope. */
export function routerControlFlowProblems(graph) {
  const problems = []; const byId = new Map(graph.map(n => [n.id, n]));
  for (const n of graph) {
    if (n.type === 'goto' || n.type === 'workflow_goal') {
      try {
        if (ancestors(n, byId).some(a => a.type === 'router' && a.nodeType === 'condition-node')) {
          problems.push(`Router V1: ${n.name} (${n.type}) is not allowed inside a Router branch`);
        }
      } catch (error) { problems.push(error.message); }
    }
    if (n.type === 'router' && n.nodeType === 'branch-no') problems.push('Router V1 does not support branch-no');
    if (n.type !== 'if_else') continue;
    const a = n.attributes || {};
    if (n.cat !== 'conditions') problems.push(`If/Else V2 ${n.name}: invalid cat`);
    if (n.nodeType === 'condition-node') {
      const b = a.branches?.[0];
      if (Object.entries(decisionAttributes).some(([k, v]) => !same(a[k], v))
        || typeof a.conditionName !== 'string' || typeof a.noneBranchName !== 'string'
        || a.branches?.length !== 1 || !b || b.operator !== 'and' || b.__irBranchId__ !== b.name
        || !Array.isArray(b.segments) || !b.segments.length
        || b.segments.some(s => !Array.isArray(s.conditions) || !s.conditions.length)
        || !Array.isArray(n.next) || n.next.length !== 2 || n.next[0] !== b?.id || n.next[0] === n.next[1]) {
        problems.push(`If/Else V2 ${n.name}: invalid binary decision`);
        continue;
      }
      for (const [i, id] of n.next.entries()) {
        const child = byId.get(id);
        if (!child || child.type !== 'if_else' || child.nodeType !== (i ? 'branch-no' : 'branch-yes')
          || child.parent !== n.id || child.parentKey !== n.id
          || !same(child.sibling, [n.next[1 - i]])) problems.push(`If/Else V2 ${n.name}: invalid branch linkage`);
      }
    } else if (n.nodeType === 'branch-yes' || n.nodeType === 'branch-no') {
      const expected = n.nodeType === 'branch-yes' ? yesAttributes : noAttributes;
      const parent = byId.get(n.parentKey);
      if (!same(a, expected) || parent?.type !== 'if_else' || parent.nodeType !== 'condition-node'
        || !parent.next?.includes(n.id) || n.parent !== n.parentKey) problems.push(`If/Else V2 ${n.name}: invalid branch envelope`);
    } else problems.push(`If/Else V2 ${n.name}: invalid nodeType`);
  }
  return problems;
}

/** Only goto has a V2 witness. Goal stays fail-closed even if goto would lower it. */
export function lowerRouterControlFlow(graph) {
  // Preserve the pre-existing chain contract when there is no Router control-flow change.
  if (!graph.some(n => n.type === 'router' && n.nodeType === 'condition-node')
    || !graph.some(n => n.type === 'goto' || n.type === 'workflow_goal')) return graph;
  const byId = new Map();
  for (const n of graph) {
    if (byId.has(n.id)) throw new Error(`Router control flow: duplicate node ID ${n.id}`);
    byId.set(n.id, n);
  }
  const selected = new Set();
  for (const n of graph) {
    if (n.type !== 'goto' && n.type !== 'workflow_goal') continue;
    const routers = ancestors(n, byId).filter(a => a.type === 'router' && a.nodeType === 'condition-node');
    if (routers.length && n.type === 'workflow_goal') throw new Error(`Router V1: workflow_goal ${n.name} inside a Router branch is not governed`);
    for (const r of routers) selected.add(r.id);
  }
  if (!selected.size) return graph;
  const used = new Set(byId.keys());
  const derivedId = (routerId, role) => {
    // Stable across producer/review calls; never consume fresh random IDs here.
    const h = createHash('sha256').update(JSON.stringify(['router-v2-ladder', routerId, role])).digest('hex');
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    if (used.has(id)) throw new Error(`Router control flow: generated ID collision ${id}`);
    used.add(id); return id;
  };
  let result = graph;
  for (const id of selected) {
    const router = byId.get(id); const branches = router.attributes?.branches;
    if (router.attributes?.version !== 1 || !branches?.length) throw new Error('Router control flow: invalid V1 decision');
    const decisions = branches.map((b, i) => i ? derivedId(id, `decision:${i}`) : id);
    const noIds = branches.map((b, i) => derivedId(id, `no:${i}`));
    const replacement = [];
    for (const [i, b] of branches.entries()) {
      const original = byId.get(b.id);
      if (original?.type !== 'router' || original.nodeType !== 'branch-yes' || original.parentKey !== id
        || b.operator !== 'and' || !b.segments?.length || b.segments.some(s => !s.conditions?.length)) {
        throw new Error('Router control flow: invalid V1 branch');
      }
      const name = i ? b.name : router.name;
      const noneBranchName = i === branches.length - 1 ? router.attributes.noneBranchName : 'Altrimenti';
      replacement.push({
        id: decisions[i], type: 'if_else', cat: 'conditions', name, nodeType: 'condition-node',
        attributes: { ...decisionAttributes, conditionName: i ? name : router.attributes.conditionName, noneBranchName,
          branches: [{ id: b.id, name: b.name, operator: b.operator, segments: structuredClone(b.segments), __irBranchId__: b.name }] },
        parentKey: i ? noIds[i - 1] : router.parentKey, next: [b.id, noIds[i]],
      }, {
        id: b.id, type: 'if_else', cat: 'conditions', name: b.name, nodeType: 'branch-yes',
        attributes: structuredClone(yesAttributes), parent: decisions[i], parentKey: decisions[i], sibling: [noIds[i]],
        ...(original.next ? { next: original.next } : {}),
      }, {
        id: noIds[i], type: 'if_else', cat: 'conditions', name: noneBranchName, nodeType: 'branch-no',
        attributes: structuredClone(noAttributes), parent: decisions[i], parentKey: decisions[i], sibling: [b.id],
        ...(i + 1 < branches.length ? { next: decisions[i + 1] } : {}),
      });
    }
    const removed = new Set(branches.map(b => b.id));
    result = result.flatMap(n => n.id === id ? replacement : removed.has(n.id) ? [] : [n]);
  }
  result = result.map((n, order) => ({ ...n, order }));
  const problems = routerControlFlowProblems(result);
  if (problems.length) throw new Error(problems.join('; '));
  return result;
}

export function findCompiledGoal(steps) {
  for (const s of steps) {
    if (s.type === 'workflow_goal') return s;
    for (const branch of [...(s.rami || []), ...(s.percorsi || [])]) {
      const found = findCompiledGoal(branch.passi || []);
      if (found) return found;
    }
  }
  return null;
}

export function normalizeControlFlowGraph(templates) {
  const ids = new Map();
  // Ogni id/__id con forma UUID e' identita' rigenerata dal compilatore a ogni compilazione
  // (operatori di math_operation, uscite di wait_condition), mai contenuto: conta la posizione.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const definition = (path, value) => /^steps\[\d+\]\.id$/.test(path)
    || /^steps\[\d+\]\.attributes\.branches\[\d+\](?:\.segments\[\d+\])?(?:\.conditions\[\d+\])?\.id$/.test(path)
    || (/\.(?:id|__id)$/.test(path) && typeof value === 'string' && UUID.test(value));
  const visit = (value, path, leaf) => {
    if (Array.isArray(value)) return value.map((item, i) => visit(item, `${path}[${i}]`, leaf));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, visit(item, `${path}.${key}`, leaf)]));
    return leaf(value, path);
  };
  templates.forEach((step, i) => {
    if (typeof step.id !== 'string' || ids.has(step.id)) throw new Error('selective reuse missing or duplicate node ID');
    ids.set(step.id, `steps[${i}].id`);
  });
  visit(templates, 'steps', (value, path) => {
    if (definition(path, value) && typeof value === 'string') {
      if (!ids.has(value)) ids.set(value, path);
    }
    return value;
  });
  // Un id generato puo' essere anche una chiave (weightDistribution di workflow_split).
  const keys = value => Array.isArray(value) ? value.map(keys)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [ids.has(key) ? `#${ids.get(key)}` : key, keys(item)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;
  return keys(visit(templates, 'steps', (value, path) => {
    const edge = /^steps\[\d+\]\.(?:next(?:\[\d+\])?|parentKey|parent|sibling\[\d+\])$/.test(path)
      || /^steps\[\d+\]\.attributes\.(?:targetNodeId|transitions\[\d+\]\.id)$/.test(path);
    return (definition(path, value) || edge) && ids.has(value) ? { generatedGraphId: ids.get(value) } : value;
  }));
}
