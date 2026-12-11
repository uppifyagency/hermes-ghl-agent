// Risoluzione deterministica dei destinatari GHL.
//
// La proposal (anche se prodotta da un modello) e' input non fidato. Questo modulo
// guarda solo il contratto dell'intento e l'inventory letto dalla location, poi
// restituisce una decisione esplicita. Non importa client.mjs e non puo' scrivere
// su GHL: questa separazione e' intenzionale.

export const RECIPIENT_RESOLVER_VERSION = '2.0.0';
export const RECIPIENT_OUTCOMES = Object.freeze({
  ACCEPTED: 'accepted',
  WARNING: 'accepted_with_warning',
  APPROVAL: 'needs_approval',
  BLOCKED: 'blocked',
});

/**
 * I codici che, con un utente di servizio dichiarato (`GHL_USER_ID`), prendono la via
 * provvisoria invece del blocco: task e notifiche al servizio con la marca, `assign_*`
 * tolto. Compilatore e preflight leggono questa sola tabella: se divergono, `implement`
 * annuncia blocchi che `run` poi non fa. Un ambiguo non sceglie mai fra i candidati.
 */
export const PROVISIONAL_PERSON_CODES = new Map([
  ['user_not_found', 'assente'],
  ['role_not_found', 'assente'],
  ['membership_unknown', 'assente'],
  ['membership_wrong_company', 'assente'],
  ['membership_wrong_location', 'assente'],
  ['membership_inactive', 'assente'],
  ['multiple_candidates', 'ambiguo'],
  ['fuzzy_match_requires_approval', 'ambiguo'],
]);

export const isAmbiguousPersonCode = (code) => PROVISIONAL_PERSON_CODES.get(code) === 'ambiguo';

/** Nome ed email di ogni candidato: due omonimi si distinguono solo dall'email. */
export function candidateLabels(candidates = []) {
  return (candidates || [])
    .map((c) => (c?.name && c?.email ? `${c.name} (${c.email})` : c?.name || c?.email || c?.userId))
    .filter(Boolean);
}

/** Perche' il destinatario e' provvisorio, con le stesse parole per compilatore e preflight. */
export function provisionalCause(richiesto, code, candidates = []) {
  return isAmbiguousPersonCode(code)
    ? `"${richiesto}" non identifica un solo utente di questa location (candidati: ${candidateLabels(candidates).join(', ')})`
    : `"${richiesto}" non e' un utente di questa location`;
}

const first = (...values) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');
const text = (value) => typeof value === 'string' && value.trim() !== '';
const asString = (value) => (value === undefined || value === null ? null : String(value).trim() || null);
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export function isHumanApproval(approval) {
  if (!approval || typeof approval !== 'object') return false;
  if (approval.approved !== true || approval.method !== 'human' || !text(approval.by) || !text(approval.at)) return false;
  if (!ISO_INSTANT.test(approval.at)) return false;
  const parsed = new Date(approval.at);
  if (Number.isNaN(parsed.getTime())) return false;
  const canonical = parsed.toISOString();
  return approval.at === canonical || (approval.at.endsWith('Z') && !approval.at.includes('.')
    && canonical === approval.at.slice(0, -1) + '.000Z');
}

export function normalizeText(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function normalizeEmail(value) {
  return normalizeText(value);
}

export function normalizeRole(value) {
  return normalizeText(value).replace(/[\s_-]+/g, '_');
}

function normalizeId(value) {
  return asString(value);
}

function listValues(value) {
  if (Array.isArray(value)) return value.flatMap((item) => listValues(item));
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .filter(([, item]) => item === true || item === 'true')
      .map(([key]) => key);
  }
  return value === undefined || value === null || value === '' ? [] : [value];
}

function idsFromUser(user) {
  const values = [
    user?.locationId,
    user?.location_id,
    user?.locationIds,
    user?.location_ids,
    user?.roles?.locationIds,
    user?.roles?.location_ids,
    user?.locations,
  ];
  return [...new Set(values.flatMap((value) => listValues(value).map(normalizeId).filter(Boolean)))];
}

function membershipFor(user, inventory, locationId) {
  const requested = normalizeId(locationId);
  const meta = inventory?.membershipEvidence || inventory?._meta || inventory?.meta || {};
  const expectedCompany = normalizeId(first(
    inventory?.location?.companyId,
    inventory?.location?.company_id,
    inventory?.location?.company?.id,
  ));
  const actualCompany = normalizeId(first(
    user?.companyId,
    user?.company_id,
    user?.company?.id,
    user?.company?.companyId,
  ));
  if (expectedCompany && actualCompany && expectedCompany !== actualCompany) {
    return { confirmed: false, state: 'other_company', source: 'user.companyId' };
  }
  if (expectedCompany && !actualCompany && meta.usersCompanyScoped !== true) {
    return { confirmed: false, state: 'unknown_company', source: 'company_membership_not_proven' };
  }
  const explicit = user?.membership;
  if (explicit === false || explicit?.active === false || explicit?.status === 'inactive' || explicit?.confirmed === false) {
    return { confirmed: false, state: explicit?.confirmed === false ? 'unknown' : 'inactive', source: 'user.membership' };
  }
  if (user?.active === false || user?.deleted === true || normalizeText(user?.status) === 'inactive') {
    return { confirmed: false, state: 'inactive', source: 'user.status' };
  }

  const locationIds = idsFromUser(user);
  if (locationIds.length) {
    return locationIds.includes(requested)
      ? { confirmed: true, state: 'member', source: 'user.locationIds' }
      : { confirmed: false, state: 'other_location', source: 'user.locationIds' };
  }

  const scoped = meta.usersLocationScoped === true
    && (!meta.locationId || normalizeId(meta.locationId) === requested);
  if (scoped) {
    return {
      confirmed: true,
      state: 'member',
      source: meta.source || 'users_endpoint_location_scoped',
    };
  }

  return { confirmed: false, state: 'unknown', source: 'membership_not_proven' };
}

function roleValues(user) {
  return [
    user?.role,
    user?.jobRole,
    user?.job_role,
    user?.title,
    user?.recipientRole,
    user?.recipient_role,
    ...listValues(user?.roles?.role),
    ...listValues(user?.roles?.name),
    ...listValues(user?.roles),
  ].filter(text).map(normalizeRole);
}

function permissionValues(user) {
  return [
    ...listValues(user?.permissions),
    ...listValues(user?.permission),
    ...listValues(user?.roles?.permissions),
  ].filter(text).map(normalizeRole);
}

export function normalizeUser(user, inventory, locationId) {
  const id = normalizeId(first(user?.id, user?._id, user?.userId, user?.user_id));
  const name = asString(first(user?.name, user?.fullName, user?.full_name, user?.displayName));
  const email = asString(first(user?.email, user?.mail));
  const role = asString(first(user?.role, user?.roles?.role, user?.jobRole, user?.job_role));
  const companyId = normalizeId(first(
    user?.companyId,
    user?.company_id,
    user?.company?.id,
    user?.company?.companyId,
  ));
  const membership = membershipFor(user, inventory, locationId);
  const locationIds = idsFromUser(user);
  const permissions = user?.permissions ?? user?.roles?.permissions ?? null;
  return {
    id,
    name,
    email,
    role,
    jobRole: asString(first(user?.jobRole, user?.job_role)),
    title: asString(user?.title),
    recipientRole: asString(first(user?.recipientRole, user?.recipient_role)),
    roles: user?.roles ?? null,
    permissions,
    permissionValues: permissionValues(user),
    roleValues: roleValues(user),
    companyId,
    locationId: normalizeId(first(user?.locationId, user?.location_id)) || null,
    locationIds,
    active: user?.active !== false && user?.deleted !== true && normalizeText(user?.status) !== 'inactive',
    membership,
  };
}

function candidateView(user, locationId) {
  return {
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    jobRole: user.jobRole,
    title: user.title,
    recipientRole: user.recipientRole,
    permissions: user.permissions,
    companyId: user.companyId,
    locationId: normalizeId(locationId),
    locationIds: user.locationIds,
    active: user.active,
    membership: user.membership,
  };
}

function roleAliasesFor(requested, roleAliases = {}) {
  const key = normalizeRole(requested);
  const raw = roleAliases?.[requested] ?? roleAliases?.[key] ?? [];
  return [...new Set([requested, ...listValues(raw)].filter(text).map(normalizeRole))];
}

function roleMatches(user, requested, roleAliases) {
  if (!text(requested)) return true;
  const wanted = roleAliasesFor(requested, roleAliases);
  return wanted.some((role) => user.roleValues.includes(role));
}

function valueFromMap(userMap, name) {
  if (!userMap || typeof userMap !== 'object' || !text(name)) return null;
  const wanted = normalizeText(name);
  const key = Object.keys(userMap).find((candidate) => normalizeText(candidate) === wanted);
  return key === undefined ? null : userMap[key];
}

export function normalizeRecipientIntent(value, {
  role = undefined,
  email = undefined,
  path = null,
  field = null,
  legacy = false,
} = {}) {
  let source = value;
  let userId = null;
  let name = null;
  let sourceEmail = null;
  let sourceRole = null;

  if (source && typeof source === 'object' && !Array.isArray(source)) {
    userId = normalizeId(first(source.userId, source.user_id, source.id));
    name = asString(first(source.name, source.fullName, source.full_name, source.displayName, source.recipient));
    sourceEmail = asString(first(source.email, source.recipientEmail, source.recipient_email));
    sourceRole = asString(first(source.role, source.recipientRole, source.recipient_role));
  } else if (source !== undefined && source !== null) {
    name = asString(source);
  }

  const result = {
    path,
    field,
    legacy: Boolean(legacy),
    userId,
    name,
    email: asString(first(sourceEmail, email)),
    role: asString(first(sourceRole, role)),
  };
  const conflicts = [];
  if (sourceEmail && email && normalizeEmail(sourceEmail) !== normalizeEmail(email)) {
    conflicts.push(`email conflittuali: "${sourceEmail}" e "${email}"`);
  }
  if (sourceRole && role && normalizeText(sourceRole) !== normalizeText(role)) {
    conflicts.push(`ruoli conflittuali: "${sourceRole}" e "${role}"`);
  }
  result.conflicts = conflicts;
  result.valid = conflicts.length === 0
    && Boolean(result.userId || result.name || result.email || result.role);
  return result;
}

export function hasNewRecipientFields(step) {
  return Object.prototype.hasOwnProperty.call(step || {}, 'recipient')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipient_role')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipientRole')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipient_email')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipientEmail');
}

export function recipientInputForStep(step, legacyField, {
  path = null,
  legacy = true,
} = {}) {
  const hasNew = hasNewRecipientFields(step);
  if (hasNew) {
    return normalizeRecipientIntent(step.recipient, {
      role: step.recipient_role ?? step.recipientRole,
      email: step.recipient_email ?? step.recipientEmail,
      path,
      field: 'recipient',
      legacy: false,
    });
  }
  return normalizeRecipientIntent(step?.[legacyField], {
    path,
    field: legacyField,
    legacy,
  });
}

function sameText(a, b) {
  return normalizeText(a) === normalizeText(b);
}

function sameEmail(a, b) {
  return normalizeEmail(a) === normalizeEmail(b);
}

function sameRole(a, b, aliases = {}) {
  return roleMatches(b, a, aliases);
}

function proposalSelection(proposal) {
  if (!proposal || typeof proposal !== 'object') return null;
  return normalizeId(first(
    proposal.selectedUserId,
    proposal.selected?.userId,
    proposal.selected?.id,
    proposal.userId,
  ));
}

function proposalCandidates(proposal) {
  if (!proposal || typeof proposal !== 'object' || !Array.isArray(proposal.candidates)) return [];
  return proposal.candidates
    .map((candidate) => normalizeId(first(candidate?.userId, candidate?.id, candidate?.user_id)))
    .filter(Boolean);
}

function result({ outcome, code, reason, intent, candidates = [], selected = null, method = null, evidence = [], warnings = [], proposal = null }) {
  return {
    outcome,
    code,
    reason,
    intent,
    candidates,
    selected,
    method,
    evidence,
    warnings,
    proposal: proposal ? {
      selectedUserId: proposalSelection(proposal),
      candidateUserIds: proposalCandidates(proposal),
    } : null,
  };
}

/**
 * Risolve un solo intento. `policy.allowUniqueFuzzy` e' l'unica eccezione esplicita
 * per il test/virgin mode; il default per il nuovo contratto non fa fuzzy matching.
 */
export function resolveRecipient(intentInput, inventory, {
  locationId = inventory?.location?.id
    ?? inventory?.location?._id
    ?? inventory?.location?.locationId
    ?? inventory?._meta?.locationId,
  userMap = {},
  proposal = null,
  roleAliases = {},
  policy = {},
} = {}) {
  const intent = intentInput?.valid === true
    ? intentInput
    : normalizeRecipientIntent(intentInput);
  if (!intent.valid) {
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: intent.conflicts?.length ? 'recipient_conflict' : 'recipient_missing',
      reason: intent.conflicts?.length
        ? intent.conflicts.join('; ')
        : 'manca recipient, userId, email o recipient_role',
      intent,
    });
  }

  const location = normalizeId(locationId);
  const allUsers = (inventory?.users || []).map((user) => normalizeUser(user, inventory, location));
  const invalidUsers = allUsers.filter((user) => !user.id || !user.name);
  const users = allUsers.filter((user) => user.id && user.name);
  const mapTarget = !intent.userId && !intent.email && intent.name
    ? valueFromMap(userMap, intent.name)
    : null;
  const mappedExplicit = mapTarget !== null && mapTarget !== undefined;
  const mappedUser = mapTarget && !mapTarget?.userId && !mapTarget?.user_id && !mapTarget?.id
    ? users.find((user) => user.id === normalizeId(mapTarget) || sameEmail(user.email, mapTarget))
    : null;
  const mappedValue = mappedUser
    ? { userId: mappedUser.id }
    : mapTarget;
  const mappedIntent = mapTarget
    ? normalizeRecipientIntent(mappedValue, { path: intent.path, field: intent.field, legacy: intent.legacy })
    : null;
  const effective = mappedIntent?.valid
    ? { ...intent, ...mappedIntent, role: intent.role || mappedIntent.role, email: intent.email || mappedIntent.email }
    : intent;

  let rawCandidates = users;
  let method = null;
  let fuzzy = false;
  let proposedFuzzy = [];

  if (effective.userId) {
    rawCandidates = users.filter((user) => user.id === effective.userId);
    method = 'user_id';
  } else if (effective.email) {
    rawCandidates = users.filter((user) => sameEmail(user.email, effective.email));
    method = 'email';
  } else if (effective.name) {
    const exact = users.filter((user) => sameText(user.name, effective.name));
    if (exact.length) {
      rawCandidates = exact;
      method = 'exact_name';
    } else {
      const similar = users.filter((user) => normalizeText(user.name).includes(normalizeText(effective.name))
        || normalizeText(effective.name).includes(normalizeText(user.name)));
      proposedFuzzy = similar;
      const allowFuzzy = !mappedExplicit
        && policy.environment === 'virgin-test'
        && policy.allowlistEnvironment === 'virgin-test'
        && (effective.legacy ? policy.allowLegacyFuzzy !== false : policy.allowUniqueFuzzy === true);
      if (allowFuzzy && similar.length) {
        rawCandidates = similar;
        method = 'fuzzy_name';
        fuzzy = true;
      } else {
        rawCandidates = [];
        method = similar.length ? 'fuzzy_name_requires_approval' : 'name';
      }
    }
  } else if (effective.role) {
    rawCandidates = users.filter((user) => roleMatches(user, effective.role, roleAliases));
    method = 'role_only';
  }

  if (effective.role) rawCandidates = rawCandidates.filter((user) => roleMatches(user, effective.role, roleAliases));
  if (effective.email && method !== 'email') rawCandidates = rawCandidates.filter((user) => sameEmail(user.email, effective.email));
  if (effective.name && method !== 'exact_name' && method !== 'fuzzy_name') {
    // With an explicit ID/email, a supplied name is an assertion too.
    if (effective.userId || effective.email) rawCandidates = rawCandidates.filter((user) => sameText(user.name, effective.name));
  }

  const rejectedMembership = rawCandidates.filter((user) => !user.membership.confirmed);
  const eligible = rawCandidates.filter((user) => user.membership.confirmed);
  const candidates = rawCandidates.map((user) => candidateView(user, location));
  const eligibleViews = eligible.map((user) => candidateView(user, location));
  const selectedProposal = proposalSelection(proposal);
  const proposedIds = proposalCandidates(proposal);
  const approval = proposal?.approval;
  const proposalApproved = isHumanApproval(approval);

  if (selectedProposal && !proposalApproved) {
    return result({
      outcome: RECIPIENT_OUTCOMES.APPROVAL,
      code: 'proposal_not_approved',
      reason: 'la proposta contiene una selezione ma nessuna approvazione verificabile',
      intent: effective,
      candidates,
      method,
      proposal,
    });
  }

  if (invalidUsers.length && users.length === 0) {
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: 'invalid_user_inventory',
      reason: 'inventory utenti senza id/name: la membership non e\' verificabile',
      intent: effective,
      candidates,
      method,
      proposal,
    });
  }

  if (rejectedMembership.length && !eligible.length) {
    const code = rejectedMembership.some((user) => user.membership.state === 'other_company')
      ? 'membership_wrong_company'
      : rejectedMembership.some((user) => user.membership.state === 'other_location')
        ? 'membership_wrong_location'
      : rejectedMembership.some((user) => user.membership.state === 'inactive')
        ? 'membership_inactive'
        : 'membership_unknown';
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code,
      reason: 'il candidato non ha membership attiva e provata nella location corrente',
      intent: effective,
      candidates,
      method,
      proposal,
    });
  }

  if (!eligible.length) {
    if (method === 'fuzzy_name_requires_approval' && proposedFuzzy.length && !mappedExplicit) {
      return result({
        outcome: RECIPIENT_OUTCOMES.APPROVAL,
        code: 'fuzzy_match_requires_approval',
        reason: 'il nome parziale ha candidati ma non e\' una prova sufficiente',
        intent: effective,
        candidates: proposedFuzzy.map((user) => candidateView(user, location)),
        method,
        proposal,
      });
    }
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: effective.email ? 'email_not_found_or_conflict' : effective.role ? 'role_not_found' : 'user_not_found',
      reason: 'nessun utente unico e coerente nella membership della location',
      intent: effective,
      candidates,
      method,
      proposal,
    });
  }

  const duplicateIds = eligible.filter((user, index, rows) => rows.findIndex((item) => item.id === user.id) !== index);
  if (duplicateIds.length) {
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: 'duplicate_user_id',
      reason: 'inventory con user ID duplicato: risoluzione non deterministica',
      intent: effective,
      candidates: eligibleViews,
      method,
      proposal,
    });
  }

  let selectedUser;
  if (selectedProposal && proposalApproved) {
    selectedUser = eligible.find((user) => user.id === selectedProposal);
    if (!selectedUser || (proposedIds.length && !proposedIds.includes(selectedProposal))) {
      return result({
        outcome: RECIPIENT_OUTCOMES.BLOCKED,
        code: 'proposal_conflict',
        reason: 'la selezione approvata non coincide con un candidato verificato dal resolver',
        intent: effective,
        candidates: eligibleViews,
        method,
        proposal,
      });
    }
    method = 'approved_proposal';
  } else {
    const uniqueIds = new Set(eligible.map((user) => user.id));
    if (uniqueIds.size > 1) {
      return result({
        outcome: RECIPIENT_OUTCOMES.APPROVAL,
        code: 'multiple_candidates',
        reason: 'piu\' utenti soddisfano l\'intento: serve una decisione umana',
        intent: effective,
        candidates: eligibleViews,
        method,
        proposal,
      });
    }
    selectedUser = eligible[0];
  }

  if (selectedProposal && selectedProposal !== selectedUser.id) {
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: 'proposal_conflict',
      reason: 'la proposta non coincide con l\'unico candidato verificato dal resolver',
      intent: effective,
      candidates: eligibleViews,
      method,
      proposal,
    });
  }
  if (proposedIds.length && !proposedIds.includes(selectedUser.id)) {
    return result({
      outcome: RECIPIENT_OUTCOMES.BLOCKED,
      code: 'proposal_candidate_conflict',
      reason: 'la proposta AI non contiene il candidato deterministico verificato',
      intent: effective,
      candidates: eligibleViews,
      method,
      proposal,
    });
  }

  const selected = candidateView(selectedUser, location);
  const evidence = [
    'user_id_exists',
    'location_membership',
    ...(effective.email ? ['email_match'] : []),
    ...(effective.name && method === 'exact_name' ? ['exact_name_match'] : []),
    ...(effective.role ? ['role_compatible'] : []),
    ...(mappedIntent?.valid ? ['explicit_user_map'] : []),
    ...(method === 'approved_proposal' ? ['human_approval'] : []),
  ];

  if (fuzzy) {
    return result({
      outcome: RECIPIENT_OUTCOMES.WARNING,
      code: 'unique_fuzzy_match',
      reason: 'match per nome parziale unico; la scelta e\' stata resa esplicita e tracciata',
      intent: effective,
      candidates: eligibleViews,
      selected,
      method,
      evidence: [...evidence, 'unique_fuzzy_match'],
      warnings: ['il match parziale non va usato come prova su una location con collisioni'],
      proposal,
    });
  }

  if (method === 'role_only') {
    return result({
      outcome: RECIPIENT_OUTCOMES.WARNING,
      code: 'role_only_unique',
      reason: 'unico utente compatibile col ruolo, senza identita\' nominale o email',
      intent: effective,
      candidates: eligibleViews,
      selected,
      method,
      evidence,
      warnings: ['recipient_role da solo e\' una risoluzione debole'],
      proposal,
    });
  }

  return result({
    outcome: RECIPIENT_OUTCOMES.ACCEPTED,
    code: method,
    reason: 'unico candidato con ID e membership verificati nella location',
    intent: effective,
    candidates: eligibleViews,
    selected,
    method,
    evidence,
    proposal,
  });
}

export function resolveRecipients(intents, inventory, options = {}) {
  return (intents || []).map((item) => {
    const intent = item?.intent || item;
    const path = item?.path || intent?.path || null;
    const proposal = item?.proposal || options.proposals?.[path] || null;
    const resolved = resolveRecipient({ ...intent, path }, inventory, { ...options, proposal });
    return { path, ...resolved };
  });
}

export function formatRecipientIssue(resolved, context = '') {
  if (!resolved || resolved.outcome === RECIPIENT_OUTCOMES.ACCEPTED || resolved.outcome === RECIPIENT_OUTCOMES.WARNING) return null;
  const prefix = context ? `${context}: ` : '';
  const names = (resolved.candidates || []).map((candidate) => candidate.name || candidate.email || candidate.userId).filter(Boolean);
  const target = resolved.intent?.name || resolved.intent?.email || resolved.intent?.role || resolved.intent?.userId;
  const targetHint = target ? `"${target}" — ` : '';
  const legacyHint = resolved.intent?.legacy && ['user_not_found', 'membership_unknown', 'membership_wrong_company', 'membership_wrong_location', 'membership_inactive'].includes(resolved.code)
    ? ' nessun fallback automatico a users[0].'
    : '';
  return `${prefix}${targetHint}${resolved.reason} [${resolved.code}]${legacyHint}${names.length ? ` Candidati: ${names.join(', ')}` : ''}`;
}

export function recipientOutcomeIsApplicable(outcome) {
  return outcome === RECIPIENT_OUTCOMES.ACCEPTED || outcome === RECIPIENT_OUTCOMES.WARNING;
}

export function recipientOutcomeIsLocalBlock(outcome) {
  return outcome === RECIPIENT_OUTCOMES.APPROVAL || outcome === RECIPIENT_OUTCOMES.BLOCKED;
}

export function recipientAssertionsForStep(step, legacyField, path = null) {
  const legacyFields = Array.isArray(legacyField) ? legacyField : [legacyField];
  const errors = [];
  const hasNew = Object.prototype.hasOwnProperty.call(step || {}, 'recipient')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipient_role')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipientRole')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipient_email')
    || Object.prototype.hasOwnProperty.call(step || {}, 'recipientEmail');
  const presentLegacy = legacyFields.filter((field) => {
    const value = step?.[field];
    return value !== undefined && value !== null && value !== '';
  });
  if (presentLegacy.length > 1) errors.push(`forme legacy recipient conflittuali: ${presentLegacy.join(', ')}`);
  if (hasNew) {
    const intent = recipientInputForStep(step, legacyFields[0], { path, legacy: false });
    if (presentLegacy.length) errors.push(`recipient e "${presentLegacy.join(', ')}" insieme: scegli una sola forma`);
    if (Array.isArray(step.recipient)) errors.push('recipient deve essere un nome o un oggetto, non un array');
    if (step.recipient_role !== undefined && !text(step.recipient_role)) errors.push('recipient_role deve essere una stringa non vuota');
    if (step.recipientEmail !== undefined && !text(step.recipientEmail)) errors.push('recipientEmail deve essere una stringa non vuota');
    if (step.recipient_email !== undefined && !text(step.recipient_email)) errors.push('recipient_email deve essere una stringa non vuota');
    if (step.recipientRole !== undefined && !text(step.recipientRole)) errors.push('recipientRole deve essere una stringa non vuota');
    if (step.recipient_role !== undefined && step.recipientRole !== undefined
      && text(step.recipient_role) && text(step.recipientRole)
      && normalizeRole(step.recipient_role) !== normalizeRole(step.recipientRole)) {
      errors.push(`recipient_role e recipientRole conflittuali: "${step.recipient_role}" e "${step.recipientRole}"`);
    }
    if (step.recipient_email !== undefined && step.recipientEmail !== undefined
      && text(step.recipient_email) && text(step.recipientEmail)
      && normalizeEmail(step.recipient_email) !== normalizeEmail(step.recipientEmail)) {
      errors.push(`recipient_email e recipientEmail conflittuali: "${step.recipient_email}" e "${step.recipientEmail}"`);
    }
    if (!intent.valid) errors.push(intent.conflicts?.length
      ? intent.conflicts.join('; ')
      : 'recipient intent vuoto: dichiara recipient, recipient_role o recipient_email');
  }
  return [...new Set(errors)];
}
