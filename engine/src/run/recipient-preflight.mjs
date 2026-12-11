// Preflight read-only dei destinatari, prima di qualunque setup mutante.
import { extractRecipientIntents, proposalEntriesByPath } from '../proposal/proposal.mjs';
import {
  PROVISIONAL_PERSON_CODES,
  RECIPIENT_OUTCOMES,
  formatRecipientIssue,
  provisionalCause,
  recipientAssertionsForStep,
  normalizeRecipientIntent,
  resolveRecipient,
} from '../compile/recipient-resolver.mjs';

export function buildRecipientPolicy({ spec, env = process.env, allowlistRule = {} } = {}) {
  return {
    ...(spec?.recipient_policy || {}),
    ...(env.GHL_RECIPIENT_MODE ? { environment: env.GHL_RECIPIENT_MODE } : {}),
    ...(env.GHL_TEST_RECIPIENT_FALLBACK_EMAIL
      ? { testRecipientFallbackEmail: env.GHL_TEST_RECIPIENT_FALLBACK_EMAIL }
      : {}),
    ...(env.GHL_USER_ID ? { serviceAssigneeUserId: env.GHL_USER_ID } : {}),
    allowlistEnvironment: allowlistRule.environment || null,
  };
}

export function preflightRecipients({ spec, inventory, proposal = null, policy = null } = {}) {
  const recipientPolicy = {
    ...(spec?.recipient_policy || {}),
    ...(policy || {}),
  };
  if (recipientPolicy.allowUniqueFuzzy === true && recipientPolicy.environment !== 'virgin-test') {
    recipientPolicy.allowUniqueFuzzy = false;
  }
  const locationId = inventory?.location?.id
    ?? inventory?.location?._id
    ?? inventory?.location?.locationId
    ?? inventory?._meta?.locationId
    ?? inventory?.meta?.locationId;
  const proposals = proposalEntriesByPath(proposal);
  const entries = extractRecipientIntents(spec).map(({ path, field, step, intent }) => {
    const shapeErrors = recipientAssertionsForStep(step, ['assignTo', 'user', 'users'], path);
    if (shapeErrors.length) {
      const resolved = {
        outcome: RECIPIENT_OUTCOMES.BLOCKED,
        code: 'recipient_shape',
        reason: shapeErrors.join('; '),
        intent,
        candidates: [],
        selected: null,
        method: null,
      };
      return { path, field, ...resolved, issue: formatRecipientIssue(resolved) };
    }
    const fallbackAllowed = !intent.conflicts?.length
      && recipientPolicy.environment === 'virgin-test'
      && recipientPolicy.allowlistEnvironment === 'virgin-test'
      && typeof recipientPolicy.testRecipientFallbackEmail === 'string'
      && recipientPolicy.testRecipientFallbackEmail.trim() !== '';
    let resolved = resolveRecipient(intent, inventory, {
      locationId,
      userMap: spec?.setup?.user_map || {},
      proposal: proposals[path] || null,
      roleAliases: inventory?.roleAliases || spec?.recipient_policy?.roleAliases || {},
      policy: recipientPolicy,
    });
    const shouldFallback = fallbackAllowed && (!intent.valid
      || ['user_not_found', 'role_not_found'].includes(resolved.code));
    if (shouldFallback) {
      const fallbackIntent = normalizeRecipientIntent({ email: recipientPolicy.testRecipientFallbackEmail }, {
        path,
        field: 'recipient',
        legacy: false,
      });
      resolved = resolveRecipient(fallbackIntent, inventory, {
        locationId,
        userMap: spec?.setup?.user_map || {},
        proposal: null,
        roleAliases: inventory?.roleAliases || spec?.recipient_policy?.roleAliases || {},
        policy: recipientPolicy,
      });
    }
    if (shouldFallback && [RECIPIENT_OUTCOMES.ACCEPTED, RECIPIENT_OUTCOMES.WARNING].includes(resolved.outcome)) {
      resolved = {
        ...resolved,
        code: 'test_recipient_fallback',
        reason: `intento legacy assente: fallback test-only verso ${recipientPolicy.testRecipientFallbackEmail}`,
        testFallback: true,
        requestedIntent: intent,
      };
    }
    /*
     * Stessa scala del compilatore (`compile.mjs`, Resolver.resolveUser): dopo il
     * bypass di test, una persona che non c'e' sulla location, o un nome che corrisponde
     * a piu' utenti, non ferma il workflow.
     * Task e notifiche vanno in via provvisoria all'utente di servizio; le
     * assegnazioni di proprieta' perdono il passo. Il preflight deve dirlo con le
     * stesse parole, altrimenti `implement` annuncia blocchi che `run` poi non fa.
     */
    const viaProvvisoria = !intent.conflicts?.length
      && (!intent.valid || PROVISIONAL_PERSON_CODES.has(resolved.code))
      && ![RECIPIENT_OUTCOMES.ACCEPTED, RECIPIENT_OUTCOMES.WARNING].includes(resolved.outcome);
    const service = viaProvvisoria && !fallbackAllowed ? serviceAssigneeFor(recipientPolicy, inventory) : null;
    if (viaProvvisoria && SERVICE_FALLBACK_STEPS.has(step?.type) && service) {
      const richiesto = intent.name || intent.email || intent.role || intent.userId || '(destinatario non indicato)';
      resolved = {
        outcome: RECIPIENT_OUTCOMES.WARNING,
        code: 'service_assignee_fallback',
        reason: `${provisionalCause(richiesto, resolved.code, resolved.candidates)} [${resolved.code || 'recipient_missing'}]: assegnato in via provvisoria all'utente di servizio ${service.name}`,
        intent,
        candidates: resolved.candidates || [],
        selected: { userId: service.id, name: service.name, email: service.email, role: service.role, membership: { confirmed: true, locationId } },
        method: 'service_assignee',
        evidence: ['user_id_exists', 'location_membership', 'declared_service_assignee'],
        warnings: ['destinatario provvisorio: la marca [[DA CONFERMARE]] nel titolo va rimappata prima della pubblicazione'],
        serviceFallback: true,
        requestedIntent: intent,
        requestedCode: resolved.code || 'recipient_missing',
      };
    } else if (viaProvvisoria && DROP_STEPS.has(step?.type) && intent.valid && !fallbackAllowed
      && typeof recipientPolicy.serviceAssigneeUserId === 'string' && recipientPolicy.serviceAssigneeUserId.trim()) {
      resolved = { ...resolved, stepDropped: true, requestedIntent: intent };
    }
    return {
      path,
      field,
      ...resolved,
      issue: formatRecipientIssue(resolved),
    };
  });
  const dropped = entries.filter((entry) => entry.stepDropped === true);
  const blocked = entries.filter((entry) =>
    [RECIPIENT_OUTCOMES.APPROVAL, RECIPIENT_OUTCOMES.BLOCKED].includes(entry.outcome) && entry.stepDropped !== true);
  return {
    entries,
    applicable: entries.filter((entry) =>
      [RECIPIENT_OUTCOMES.ACCEPTED, RECIPIENT_OUTCOMES.WARNING].includes(entry.outcome)),
    blocked,
    dropped,
    provisional: entries.filter((entry) => entry.code === 'service_assignee_fallback'),
    hasBlockers: blocked.length > 0,
    summary: {
      total: entries.length,
      accepted: entries.filter((entry) => entry.outcome === RECIPIENT_OUTCOMES.ACCEPTED).length,
      warning: entries.filter((entry) => entry.outcome === RECIPIENT_OUTCOMES.WARNING).length,
      needsApproval: entries.filter((entry) => entry.outcome === RECIPIENT_OUTCOMES.APPROVAL).length,
      blocked: blocked.length,
      dropped: dropped.length,
      provisional: entries.filter((entry) => entry.code === 'service_assignee_fallback').length,
    },
  };
}

const SERVICE_FALLBACK_STEPS = new Set(['task', 'task-notification', 'internal_notification']);
const DROP_STEPS = new Set(['assign_user', 'assign_opportunity', 'assign_contact']);

function serviceAssigneeFor(policy, inventory) {
  const id = policy?.serviceAssigneeUserId;
  if (typeof id !== 'string' || !id.trim()) return null;
  const raw = (inventory?.users || []).find((user) => String(user?.id || user?._id || user?.userId) === id.trim());
  if (!raw) return null;
  return {
    id: id.trim(),
    name: raw.name || [raw.firstName, raw.lastName].filter(Boolean).join(' ') || id.trim(),
    email: raw.email ?? raw.mail ?? null,
    role: raw.role ?? raw.roles?.role ?? null,
  };
}
