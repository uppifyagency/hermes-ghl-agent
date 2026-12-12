// The action a recovery plan asks for, read from the plan alone.
//
// A plan that waits on workflows whose wait can only end by skipping that workflow, with at
// least one workflow read back equal to our write, is delivered as partial instead of waiting.
// The wait codes listed here are the ones whose exit is "skip the workflow"; the agent's queue
// table (agent/src/turno/attese.mjs, ATTESE) must agree, and a test in agent/ checks it.
export const SALTA_WORKFLOW = new Set([
  'protected', 'drift', 'ownership_unproved', 'execution_cycle_unsafe', 'compiler_not_applicable',
  'budget_exhausted', 'askai_non_chiusa', 'askai_da_completare', 'riaperto_senza_riscrittura', 'semantic_blocked',
]);

export function azionePiano(plan) {
  if (plan.action !== 'wait') return plan.action;
  if (plan.ripresaAskAi?.riprendi) return 'resume_askai';
  const saltabili = [...plan.blocked, ...(plan.riserva ?? []).filter(r => r.attesa)].every(d => SALTA_WORKFLOW.has(d.attesa));
  return saltabili && plan.decisions.some(d => d.action === 'reuse') ? 'deliver_partial' : 'wait';
}
