export const AI_INPUT = '.sidebar-container textarea:visible';

/*
 * Il bottone cambia con la lingua dell'utente: il 22/09/2026 la UI e' passata
 * all'italiano e la lane ha aspettato "Build using AI" per 18 prompt su 18,
 * accusando il login. Con la lista vuota poi il box AI e' gia' aperto, senza
 * bottone. Quindi basta l'uno o l'altro: la textarea visibile, o il bottone.
 */
export const BOTTONE_AI = /Build using AI|Crea (usando|utilizzando|con) (l'?)?AI|Costruisci (usando|con) (l'?)?AI/i;

/*
 * Esperimento GHL `workflows_snapshot_landing_page` (Statsig per Location ID, attivo al 01/12/2026):
 * su una location nata da snapshot da meno di 30 giorni e con workflow, la lista e' sostituita da
 * "I tuoi flussi di lavoro sono pronti". Il bottone la chiude solo nel localStorage dell'iframe
 * (`workflows.snapshotLanding.dismissed`): nessuna scrittura su GHL. L'id non dipende dalla lingua.
 */
const LANDING_SNAPSHOT = '#pg-snapshot-landing__btn--view-workflows-card:visible';

/** Un giro sull'iframe automation: 'bottone', 'aperto', 'landing-chiusa' (riguardare al giro dopo), o null. */
export async function riconosciBoxAi(frame) {
  if (await frame.getByText(BOTTONE_AI).count()) return 'bottone';
  if (await frame.locator(`${AI_INPUT}, #wf-build-with-ai-input:visible`).count()) return 'aperto';
  const landing = frame.locator(LANDING_SNAPSHOT);
  if (!await landing.count()) return null;
  await landing.first().click({ timeout: 2_000 });
  return 'landing-chiusa';
}

export async function openWorkflowAi(frame) {
  const startup = frame.locator('#wf-build-with-ai-input textarea:visible');
  if (await startup.count()) return startup.first();
  if (!await frame.locator(AI_INPUT).count()) await frame.locator('#workflow-builder-tab-ai-chat').click({ timeout: 30000 });
  const input = frame.locator(AI_INPUT).first();
  await input.waitFor({ state: 'visible', timeout: 30000 });
  const chat = frame.getByRole('button', { name: 'Chat', exact: true });
  const build = frame.getByRole('button', { name: 'Build', exact: true });
  if (await chat.isVisible().catch(() => false) && await build.isVisible().catch(() => false)) await build.click();
  return input;
}

/** Un'opzione per domanda, in ordine: la card invia un solo POST quando tutte hanno una scelta (G§2). */
export async function rispondiCard(frame, mossa) {
  const card = frame.locator('.sidebar-container');
  for (const { opzione } of mossa.risposte) await card.getByText(opzione, { exact: true }).last().click({ timeout: 15000 });
}

/** Il bottone Continue che la UI mostra su una run rimasta `executing` (mode resume). */
export async function premiContinua(frame) {
  const button = frame.getByRole('button', { name: /^(Continue|Continua)$/ }).last();
  await button.waitFor({ state: 'visible', timeout: 30000 });
  await button.click({ timeout: 10000 });
}

export async function inviaTesto(frame, testo) {
  const input = frame.locator(AI_INPUT).last();
  await input.waitFor({ state: 'visible', timeout: 30000 });
  await input.fill(testo);
  await input.press('Enter');
}

export function isClarificationAnswer(record, question) {
  try {
    const state = JSON.parse(record.b).state;
    const response = state?.clarificationResponse;
    return response?.clarificationId === question.clarificationId
      && (question.source !== 'assistant' || (state.authoringControl?.mode === 'answer' && state.authoringControl.runId === question.clarificationId));
  } catch { return false; }
}

function candidateSaveShape(expected) {
  const actions = expected.actions ?? [];
  if (expected.triggers?.length || !actions.length || !['add_notes', 'wait'].includes(actions[0].type) || !actions[0].name) return null;
  const linear = actions.every((action, index) => ['add_notes', 'wait', 'sms'].includes(action.type)
    && (action.type !== 'wait' || (action.attributes?.type === 'time' && !action.attributes.convertToMultipath && !action.attributes.transitions?.length))
    && !action.parent && !action.nodeType && !action.sibling?.length
    && (action.parentKey === undefined || (index > 0 && action.parentKey === actions[index - 1].id))
    && (action.next ?? undefined) === actions[index + 1]?.id);
  if (linear) return 'linear';
  const [note, condition, yes, no, yesNote, noNote] = actions;
  if (actions.length !== 6 || note.type !== 'add_notes' || condition?.type !== 'if_else'
    || condition.nodeType !== 'condition-node' || condition.attributes?.branches?.length !== 1
    || yes?.nodeType !== 'branch-yes' || no?.nodeType !== 'branch-no'
    || yes.type !== 'if_else' || no.type !== 'if_else'
    || yesNote?.type !== 'add_notes' || noNote?.type !== 'add_notes') return null;
  return condition.attributes.if === true && condition.attributes.branches[0].id === yes.id
    && yes.attributes?.if === false && no.attributes?.else === true
    && actions.every((action, index) => action.order === index)
    && !note.parent && !note.parentKey && !note.sibling?.length
    && condition.parentKey === note.id && !condition.parent && !condition.sibling?.length
    && yes.parentKey === condition.id && no.parentKey === condition.id
    && yesNote.parentKey === yes.id && noNote.parentKey === no.id
    && yes.sibling?.length === 1 && yes.sibling[0] === no.id
    && no.sibling?.length === 1 && no.sibling[0] === yes.id
    && !yesNote.nodeType && !noNote.nodeType && !yesNote.sibling?.length && !noNote.sibling?.length
    && note.next === condition.id && Array.isArray(condition.next) && condition.next.length === 2
    && condition.next[0] === yes.id && condition.next[1] === no.id
    && yes.parent === condition.id && no.parent === condition.id
    && yes.next === yesNote.id && no.next === noNote.id
    && yesNote.parent === yes.id && noNote.parent === no.id
    && !yesNote.next && !noNote.next ? 'branch' : null;
}

export async function saveCandidateUi(frame, expected, beforeWrite) {
  const shape = candidateSaveShape(expected);
  if (!expected.triggers?.length && !shape) return null;
  if (shape === 'branch' && !await frame.getByText(/^(Advanced builder|Builder avanzato)$/).first().isVisible().catch(() => false)) return null;
  const save = frame.getByRole('button', { name: /^(Save|Salva)$/ });
  if (await save.isVisible().catch(() => false) && await save.isEnabled()) {
    beforeWrite();
    await save.click();
    return 'Save';
  }
  const action = expected.actions?.[0];
  if (!shape) return null;
  beforeWrite();
  await frame.getByText(action.name, { exact: true }).last().click({ timeout: 10000 });
  const saveAction = frame.getByRole('button', { name: /^(Save Action|Save action|Salva azione)$/ }).first();
  await saveAction.waitFor({ state: 'visible', timeout: 10000 });
  beforeWrite();
  await saveAction.click({ timeout: 10000 });
  return 'Save Action';
}
