// Perche' un workflow non parte o un requisito non arriva in consegna. La disposizione resta
// 'semantic-blocked': una nuova finirebbe fra gli engineering non implementati.
export const SEMANTIC_CAUSES = {
  'requisito-bloccato': 'requisito bloccato dalla review',
  'chiama-bloccato': 'chiama un workflow bloccato',
  'workflow-condiviso': 'workflow condiviso con un requisito bloccato',
  'omesso': 'requisito omesso dallo spec',
};
// Il titolo della sezione con questi residui, nella consegna, nella review parziale e nel primo passo su Slack.
export const TITOLO_REQUISITI_SORGENTE = 'Requisiti sorgente non implementati';
// Source declarations are obligations, never execution receipts.
export function sourceResiduals(spec = {}, manifest = {}) {
  const ledger = (spec.authoring_progress?.items ?? []).filter(item => item.disposition === 'engineering-gap');
  const legacy = Array.isArray(spec.engineering_gaps) ? spec.engineering_gaps : spec.engineering_gaps ? [spec.engineering_gaps] : [];
  const rows = [...ledger, ...legacy].map((item, index) => {
    const row = item && typeof item === 'object' ? item : { text: String(item) };
    return { id: row.id ?? `engineering-gap-${index + 1}`, text: row.text ?? row.requirement ?? row.required ?? row.missing_mechanism ?? row.mechanism ?? row.name ?? row.reason ?? JSON.stringify(row),
      index: row.index ?? null, workflow: row.workflow ?? null,
      name: row.name ?? null, evidence: row.evidence ?? row.verified_evidence ?? null, acceptance: row.acceptance ?? row.closure_criteria ?? null,
      source_lines: row.source_lines ?? null, source_section: row.source_section ?? null,
      reason: row.reason ?? row.prerequisite ?? null, refs: row.refs ?? [],
      manualChecklist: spec.manual_checklist ?? [], openQuestions: spec.open_questions ?? [],
      sourceDoc: spec.source_doc ?? manifest.sourceDoc ?? null, sourceSha256: spec.source_sha256 ?? manifest.sourceSha256 ?? null,
      disposition: 'engineering-gap' };
  });
  // Retain obligations recorded before serialization, even if a caller supplies no ledger.
  const all = [...(manifest.phases?.plan?.semanticExecution?.residuals ?? []), ...(manifest.sourceResiduals ?? []), ...(manifest.phases?.delivery?.sourceResiduals ?? []), ...rows];
  return [...new Map(all.map(row => [JSON.stringify(row), row])).values()];
}

export function sourceResidualText(row) {
  const legacy = row.workflow !== null && row.workflow !== undefined || row.index !== null && row.index !== undefined
    ? ` | Riferimento legacy: ${row.workflow ?? 'workflow non indicato'}${row.index !== null && row.index !== undefined ? `, indice ${row.index}` : ''}` : '';
  return `${row.disposition === 'semantic-blocked' ? `Rilievo semantico${row.cause ? ` (${SEMANTIC_CAUSES[row.cause]})` : ''}: ` : ''}${row.text} | Fonte: ${row.sourceDoc ?? 'non indicata'}${row.source_lines ? `, righe ${row.source_lines.join('-')}` : row.source_section ? `, ${row.source_section}` : ', righe non dichiarate'}${legacy}${row.reason ? ` | ${row.reason}` : ''}${row.evidence ? ` | Evidenza dichiarata, non prova di esecuzione: ${row.evidence}` : ''}${row.acceptance ? ` | Criterio di chiusura: ${row.acceptance}` : ''}`;
}
