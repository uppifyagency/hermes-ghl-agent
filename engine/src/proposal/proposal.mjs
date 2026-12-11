// Proposal layer read-only per i destinatari.
//
// Questo modulo prepara l'input che un modello puo' interpretare o annotare; non
// importa alcun writer GHL e non contiene un percorso di pubblicazione. La decisione
// applicabile resta in recipient-resolver.mjs.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECIPIENT_RESOLVER_VERSION,
  normalizeRecipientIntent,
  normalizeUser,
  recipientInputForStep,
  normalizeEmail,
  normalizeRole,
  normalizeText,
  isHumanApproval,
} from '../compile/recipient-resolver.mjs';
import { createRecipientResolutionArtifact, hashJson, inventoryFingerprint } from '../run/recipient-resolution.mjs';

export const RECIPIENT_PROPOSAL_SCHEMA_VERSION = 1;
export const RECIPIENT_PROPOSAL_ARTIFACT_TYPE = 'ghl-recipient-proposal';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const isMain = process.argv[1]
  ? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
  : false;
const text = (value) => typeof value === 'string' && value.trim() !== '';
const first = (...values) => values.find((value) => value !== undefined && value !== null && String(value).trim() !== '');

function specHash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function userView(user, inventory, locationId) {
  const normalized = normalizeUser(user, inventory, locationId);
  return {
    userId: normalized.id,
    name: normalized.name,
    email: normalized.email,
    role: normalized.role,
    jobRole: normalized.jobRole,
    title: normalized.title,
    recipientRole: normalized.recipientRole,
    permissions: normalized.permissions,
    companyId: normalized.companyId,
    locationId,
    locationIds: normalized.locationIds,
    active: normalized.active,
    membership: normalized.membership,
  };
}

function score(intent, user) {
  let value = 0;
  if (intent.userId && user.userId === intent.userId) value += 1000;
  if (intent.email && normalizeEmail(user.email) === normalizeEmail(intent.email)) value += 500;
  if (intent.name && normalizeText(user.name) === normalizeText(intent.name)) value += 300;
  else if (intent.name && normalizeText(user.name).includes(normalizeText(intent.name))) value += 80;
  if (intent.role && [user.role, user.jobRole, user.title, user.recipientRole]
    .filter(text).map(normalizeRole).includes(normalizeRole(intent.role))) value += 40;
  return value;
}

function walkSteps(steps, basePath, out) {
  for (const [index, step] of (steps || []).entries()) {
    if (!step || typeof step !== 'object') continue;
    const path = `${basePath}/${index}`;
    const field = ['task', 'task-notification', 'internal_notification'].includes(step.type) ? 'assignTo'
      : ['assign_user', 'assign_opportunity', 'assign_contact'].includes(step.type) ? 'user'
        : null;
    if (field) {
      const hasNew = Object.prototype.hasOwnProperty.call(step, 'recipient')
        || Object.prototype.hasOwnProperty.call(step, 'recipient_role')
        || Object.prototype.hasOwnProperty.call(step, 'recipientRole')
        || Object.prototype.hasOwnProperty.call(step, 'recipient_email')
        || Object.prototype.hasOwnProperty.call(step, 'recipientEmail');
      const legacyValues = hasNew
        ? [null]
        : step.type === 'assign_contact'
          ? [].concat(step.user ?? step.users ?? []).length
            ? [].concat(step.user ?? step.users ?? [])
            : [undefined]
          : [step[field]];
      for (const [valueIndex, legacyValue] of legacyValues.entries()) {
        const legacyPath = `${path}/${step.type === 'assign_contact' ? 'users' : field}/${valueIndex}`;
        const intent = hasNew
          ? recipientInputForStep(step, field, { path, legacy: false })
          : normalizeRecipientIntent(legacyValue, { path: legacyPath, field, legacy: true });
        out.push({
          path: intent.path || path,
          field,
          step,
          intent,
        });
      }
    }
    if (step.type === 'if_else') {
      for (const [branchIndex, branch] of (step.branches || []).entries()) {
        walkSteps(branch?.steps, `${path}/branches/${branchIndex}/steps`, out);
      }
    }
  }
}

export function extractRecipientIntents(spec) {
  const out = [];
  for (const [index, workflow] of (spec?.workflows || []).entries()) {
    walkSteps(workflow?.steps, `/workflows/${index}/steps`, out);
  }
  return out;
}

export function buildRecipientProposal({
  spec,
  inventory,
  client = spec?.client ?? null,
  locationId = inventory?.location?.id ?? null,
  companyId = inventory?.location?.companyId ?? inventory?.location?.company?.id ?? null,
  run = spec?.run ?? null,
  manifestId = null,
  specSha256 = null,
  provider = 'read-only-inventory-catalog',
  suggestions = {},
  createdAt = new Date().toISOString(),
} = {}) {
  const users = (inventory?.users || []).map((user) => userView(user, inventory, locationId));
  const entries = extractRecipientIntents(spec).map(({ path, field, intent }) => {
    const suggestion = suggestions?.[path] || null;
    const candidates = users
      .map((user) => ({ ...user, proposalScore: score(intent, user) }))
      .sort((a, b) => b.proposalScore - a.proposalScore || String(a.userId).localeCompare(String(b.userId)));
    const approval = suggestion?.approval && typeof suggestion.approval === 'object'
      && suggestion.approval.approved === true ? {
        approved: true,
        by: suggestion.approval.by ?? null,
        at: suggestion.approval.at ?? null,
        method: suggestion.approval.method ?? null,
      } : null;
    const approved = isHumanApproval(approval);
    return {
      path,
      field,
      intent,
      candidates,
      selectedUserId: suggestion?.selectedUserId ?? suggestion?.userId ?? null,
      rationale: suggestion?.rationale ?? null,
      confidence: suggestion?.confidence ?? null,
      approval,
      status: approved ? 'approved' : 'unreviewed',
    };
  });
  return {
    schemaVersion: RECIPIENT_PROPOSAL_SCHEMA_VERSION,
    artifactType: RECIPIENT_PROPOSAL_ARTIFACT_TYPE,
    resolverVersion: RECIPIENT_RESOLVER_VERSION,
    provider,
    client,
    locationId,
    companyId,
    run,
    manifestId,
    specSha256,
    inventorySha256: inventoryFingerprint(inventory),
    createdAt,
    entries,
    summary: {
      intents: entries.length,
      unreviewed: entries.filter((entry) => entry.status === 'unreviewed').length,
      approved: entries.filter((entry) => entry.status === 'approved').length,
    },
  };
}

export function proposalFingerprint(proposal) {
  return hashJson({
    schemaVersion: proposal?.schemaVersion,
    artifactType: proposal?.artifactType,
    resolverVersion: proposal?.resolverVersion,
    provider: proposal?.provider,
    client: proposal?.client,
    locationId: proposal?.locationId,
    companyId: proposal?.companyId,
    run: proposal?.run,
    manifestId: proposal?.manifestId,
    specSha256: proposal?.specSha256,
    inventorySha256: proposal?.inventorySha256,
    entries: proposal?.entries,
  });
}

export function proposalEntriesByPath(proposal) {
  return Object.fromEntries((proposal?.entries || []).filter((entry) => entry?.path).map((entry) => [entry.path, {
    candidates: entry.candidates,
    selectedUserId: entry.selectedUserId,
    approval: entry.approval,
    approved: isHumanApproval(entry.approval),
    rationale: entry.rationale,
    confidence: entry.confidence,
  }]));
}

export function validateRecipientProposal(proposal, expected = {}) {
  const errors = [];
  if (!proposal || typeof proposal !== 'object') return ['proposal assente o non e\' un oggetto'];
  if (proposal.schemaVersion !== RECIPIENT_PROPOSAL_SCHEMA_VERSION) errors.push('schemaVersion proposal non supportata');
  if (proposal.artifactType !== RECIPIENT_PROPOSAL_ARTIFACT_TYPE) errors.push('artifactType proposal non valido');
  for (const [key, value] of Object.entries({
    client: expected.client,
    locationId: expected.locationId,
    companyId: expected.companyId,
    run: expected.run,
    specSha256: expected.specSha256,
  })) {
    if (value !== undefined && value !== null && proposal[key] !== value) {
      errors.push(`${key} proposal incoerente`);
    }
  }
  if (!Array.isArray(proposal.entries)) errors.push('entries proposal mancanti o non array');
  for (const [index, entry] of (proposal.entries || []).entries()) {
    if (!text(entry?.path)) errors.push(`entries[${index}] senza path`);
    if (entry?.selectedUserId && !Array.isArray(entry.candidates)) errors.push(`entries[${index}] con selezione senza candidati`);
    if (entry?.selectedUserId && !isHumanApproval(entry.approval)) {
      errors.push(`entries[${index}] selezione non approvata: resta in hold`);
    }
  }
  return [...new Set(errors)];
}

export function createResolutionArtifactFromProposal({ proposal, resolutions, manifestId = null } = {}) {
  return createRecipientResolutionArtifact({
    client: proposal?.client,
    locationId: proposal?.locationId,
    companyId: proposal?.companyId,
    run: proposal?.run,
    manifestId,
    specSha256: proposal?.specSha256,
    inventorySha256: proposal?.inventorySha256,
    resolverVersion: proposal?.resolverVersion,
    policy: { proposalProvider: proposal?.provider },
    proposalSha256: proposalFingerprint(proposal),
    entries: resolutions,
  });
}

async function main() {
  const specIndex = process.argv.indexOf('--spec');
  const specArg = specIndex >= 0 ? process.argv[specIndex + 1] : null;
  if (!specArg) throw new Error('manca --spec: propose richiede lo spec esplicito');
  const { ROOT: repoRoot, ARTIFACTS, CLIENT, LOCATION, COMPANY } = await import('../ghl/client.mjs');
  const { inventory } = await import('../ghl/discover.mjs');
  const { assertExistingPathInside, resolveRepoPath, assertNoSymlinkComponent } = await import('../paths.mjs');
  const specPath = assertExistingPathInside(repoRoot, resolve(repoRoot, specArg), '--spec');
  if (!existsSync(specPath)) throw new Error(`spec non trovato: ${specPath}`);
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(String(spec.run ?? ''))) {
    throw new Error('spec.run mancante o non valido: propose non può costruire path artifact');
  }
  const inv = await inventory();
  const suggestionsIndex = process.argv.indexOf('--suggestions');
  let suggestions = {};
  if (suggestionsIndex >= 0 && process.argv[suggestionsIndex + 1]) {
    const suggestionsPath = resolveRepoPath(repoRoot, process.argv[suggestionsIndex + 1], '--suggestions');
    suggestions = JSON.parse(readFileSync(suggestionsPath, 'utf8'));
    if (!suggestions || typeof suggestions !== 'object' || Array.isArray(suggestions)) {
      throw new Error('--suggestions deve contenere un oggetto JSON path → proposta');
    }
  }
  const proposal = buildRecipientProposal({
    spec,
    inventory: inv,
    client: CLIENT,
    locationId: LOCATION,
    companyId: COMPANY,
    run: spec.run,
    manifestId: process.env.GHL_MANIFEST_ID || null,
    specSha256: specHash(specPath),
    provider: suggestionsIndex >= 0 ? 'ai-suggestion-ingest-read-only' : undefined,
    suggestions,
  });
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex >= 0 && process.argv[outIndex + 1]
    ? resolveRepoPath(repoRoot, process.argv[outIndex + 1], '--out', { mustExist: false })
    : join(ARTIFACTS, `proposal.run-${spec.run}.json`);
  assertNoSymlinkComponent(out, '--out');
  mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
  writeFileSync(out, JSON.stringify(proposal, null, 2) + '\n', { mode: 0o600 });
  chmodSync(out, 0o600);
  console.log(JSON.stringify({ out, artifactType: proposal.artifactType, intents: proposal.entries.length, inventorySha256: proposal.inventorySha256 }, null, 2));
}

if (isMain) await main();
