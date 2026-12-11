// Riparazioni deterministiche per rifiuti di validazione restituiti da GHL.
//
// Questa tabella contiene solo forme catturate dalla UI/catalogo del builder. Un
// errore che non compare qui non viene "aggiustato" con un valore plausibile: la
// lane lo rimanda ad Ask AI come correzione del tentativo successivo.

const jsonBody = (value) => {
  try { return JSON.parse(String(value ?? '')); } catch { return null; }
};

function errorRows(body, response) {
  const errors = body?.errorMetadata?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .filter((error) => error && typeof error === 'object')
    .map((error) => ({
      message: String(error.message || body.errorMessage || body.message || '').slice(0, 500),
      stepId: error.stepId ?? null,
      stepName: error.stepName ?? null,
      stepType: error.stepType ?? null,
      source: error.source ?? null,
      ruleId: error.ruleId ?? null,
      severity: error.severity ?? null,
      status: response?.s ?? null,
    }));
}

/** Errori strutturati del rifiuto auto-save, non i warning di una validate separata. */
export function autoSaveValidationErrors(traffico) {
  return (traffico || [])
    .filter((row) => row?.f === 'res'
      && /\/auto-save(?:$|[/?])/.test(String(row.u || ''))
      && !(row.s >= 200 && row.s < 300))
      .flatMap((row) => errorRows(jsonBody(row.b), row));
}

export const KNOWN_VALIDATION_REPAIRS = Object.freeze([
  Object.freeze({
    id: 'add_notes.color.null',
    stepType: 'add_notes',
    field: 'color',
    value: '#FEF0C7',
    source: 'docs/ai-builder/actionConfigs.json e docs/ai-builder/state-skeleton.json: default catturato dalla UI di add_notes',
    matches: (error) => error?.stepType === 'add_notes'
      && /\bColor:\s*Expected string, received null\b/i.test(String(error.message || '')),
  }),
]);

function repairFor(error) {
  return KNOWN_VALIDATION_REPAIRS.find((repair) => repair.matches(error)) || null;
}

/**
 * Applica solo riparazioni provate a una copia dei templates Ask AI.
 * `unresolved` impedisce di salvare una correzione parziale quando il server ha
 * restituito anche un errore che la tabella non governa.
 */
export function repairKnownValidationErrors(templates, errors) {
  const source = Array.isArray(templates) ? templates : [];
  const next = structuredClone(source);
  const repairs = [];
  const unresolved = [];

  for (const error of errors || []) {
    const repair = repairFor(error);
    const step = next.find((candidate) => candidate?.id === error?.stepId);
    if (!repair || !step || step.type !== repair.stepType) {
      unresolved.push(error);
      continue;
    }
    const current = step.attributes?.[repair.field];
    if (current !== null && current !== undefined && typeof current === 'string') continue;
    if (!step.attributes || typeof step.attributes !== 'object') {
      unresolved.push(error);
      continue;
    }
    step.attributes[repair.field] = repair.value;
    repairs.push({
      rule: repair.id,
      stepId: error.stepId,
      stepName: error.stepName,
      stepType: error.stepType,
      field: repair.field,
      from: current ?? null,
      to: repair.value,
      source: repair.source,
      serverMessage: error.message,
    });
  }

  return { templates: next, repairs, unresolved, changed: repairs.length > 0 && unresolved.length === 0 };
}

/** Testo esplicito da passare ad Ask AI quando non esiste una riparazione provata. */
export function validationCorrectionPrompt(errors) {
  const righe = (errors || []).map((error) => {
    const step = error.stepId ? ` step ${error.stepId}` : '';
    const tipo = error.stepType ? ` (${error.stepType})` : '';
    return `-${step}${tipo}: ${error.message || 'rifiuto di validazione senza messaggio'}`;
  });
  if (!righe.length) return null;
  return [
    'CORREZIONE OBBLIGATORIA DAL SERVER DEL TENTATIVO PRECEDENTE:',
    ...righe,
    'Correggi questi errori nel workflow prima del salvataggio. Non ripetere il payload rifiutato e non inventare valori per campi per i quali il server non ha dato una forma valida.',
  ].join('\n');
}

