// Artifact versionato della decisione destinatari.
// Il modulo e' puro: non conosce la sessione GHL e non esegue chiamate remote.
import { createHash, randomUUID } from 'node:crypto';
import { RECIPIENT_RESOLVER_VERSION } from '../compile/recipient-resolver.mjs';

export const RECIPIENT_RESOLUTION_SCHEMA_VERSION = 1;
export const RECIPIENT_RESOLUTION_ARTIFACT_TYPE = 'ghl-recipient-resolution';

function sortObject(value) {
  if (Array.isArray(value)) return value.map(sortObject);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortObject(value[key])]));
}

export function stableStringify(value) {
  return JSON.stringify(sortObject(value));
}

export function sha256Text(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function hashJson(value) {
  return sha256Text(stableStringify(value));
}

function userFingerprint(user) {
  return {
    id: user?.id ?? user?._id ?? user?.userId ?? null,
    name: user?.name ?? user?.fullName ?? null,
    email: user?.email ?? user?.mail ?? null,
    role: user?.role ?? user?.roles?.role ?? null,
    jobRole: user?.jobRole ?? user?.job_role ?? null,
    title: user?.title ?? null,
    recipientRole: user?.recipientRole ?? user?.recipient_role ?? null,
    permissions: user?.permissions ?? user?.roles?.permissions ?? null,
    companyId: user?.companyId ?? user?.company_id ?? user?.company?.id ?? null,
    locationId: user?.locationId ?? user?.location_id ?? null,
    locationIds: user?.locationIds ?? user?.location_ids ?? user?.roles?.locationIds ?? null,
    active: user?.active ?? null,
    status: user?.status ?? null,
    deleted: user?.deleted ?? null,
  };
}

/** Fingerprint stabile dei dati usati per risolvere persone e membership. */
export function inventoryFingerprint(inventory) {
  const users = (inventory?.users || [])
    .map(userFingerprint)
    .sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
  const location = inventory?.location || {};
  return hashJson({
    location: {
      id: location.id ?? location._id ?? location.locationId ?? null,
      companyId: location.companyId ?? location.company_id ?? location.company?.id ?? null,
      name: location.name ?? location.business?.name ?? null,
    },
    users,
    membershipEvidence: inventory?.membershipEvidence ?? inventory?._meta ?? inventory?.meta ?? null,
  });
}

function summary(entries = []) {
  const out = { accepted: 0, accepted_with_warning: 0, needs_approval: 0, blocked: 0 };
  for (const entry of entries) if (entry?.outcome in out) out[entry.outcome] += 1;
  return out;
}

function publicEntry(entry) {
  return {
    path: entry?.path ?? null,
    resolverVersion: entry?.resolverVersion ?? null,
    intent: entry?.intent ?? null,
    outcome: entry?.outcome ?? 'blocked',
    code: entry?.code ?? null,
    reason: entry?.reason ?? null,
    method: entry?.method ?? null,
    evidence: Array.isArray(entry?.evidence) ? entry.evidence : [],
    warnings: Array.isArray(entry?.warnings) ? entry.warnings : [],
    candidates: Array.isArray(entry?.candidates) ? entry.candidates : [],
    selected: entry?.selected ?? null,
    reused: entry?.reused === true,
    testFallback: entry?.testFallback === true,
    serviceFallback: entry?.serviceFallback === true,
    stepDropped: entry?.stepDropped === true,
    requestedCode: entry?.requestedCode ?? null,
    requestedIntent: entry?.requestedIntent ?? null,
    proposal: entry?.proposal ?? null,
  };
}

export function createRecipientResolutionArtifact({
  client,
  locationId,
  companyId = null,
  run,
  manifestId = null,
  specSha256,
  inventorySha256,
  resolverVersion,
  policy = {},
  proposalSha256 = null,
  entries = [],
  createdAt = new Date().toISOString(),
} = {}) {
  const normalizedEntries = entries.map(publicEntry);
  return {
    schemaVersion: RECIPIENT_RESOLUTION_SCHEMA_VERSION,
    artifactType: RECIPIENT_RESOLUTION_ARTIFACT_TYPE,
    artifactId: randomUUID(),
    resolverVersion,
    client: client ?? null,
    locationId: locationId ?? null,
    companyId: companyId ?? null,
    run: run ?? null,
    manifestId,
    specSha256: specSha256 ?? null,
    inventorySha256: inventorySha256 ?? null,
    proposalSha256,
    policy,
    createdAt,
    entries: normalizedEntries,
    summary: summary(normalizedEntries),
  };
}

export function resolutionFingerprint(artifact) {
  return hashJson({
    schemaVersion: artifact?.schemaVersion,
    artifactType: artifact?.artifactType,
    resolverVersion: artifact?.resolverVersion,
    client: artifact?.client,
    locationId: artifact?.locationId,
    companyId: artifact?.companyId,
    run: artifact?.run,
    manifestId: artifact?.manifestId,
    specSha256: artifact?.specSha256,
    inventorySha256: artifact?.inventorySha256,
    proposalSha256: artifact?.proposalSha256,
    policy: artifact?.policy,
    entries: artifact?.entries,
  });
}

export function indexResolutionEntries(artifact) {
  return new Map((artifact?.entries || []).filter((entry) => entry?.path).map((entry) => [entry.path, entry]));
}

export function validateRecipientResolutionArtifact(artifact, expected = {}) {
  const errors = [];
  if (!artifact || typeof artifact !== 'object') return ['artifact resolution assente o non e\' un oggetto'];
  if (artifact.schemaVersion !== RECIPIENT_RESOLUTION_SCHEMA_VERSION) errors.push('schemaVersion resolution non supportata');
  if (artifact.artifactType !== RECIPIENT_RESOLUTION_ARTIFACT_TYPE) errors.push('artifactType resolution non valido');
  if (typeof artifact.manifestId !== 'string' || !artifact.manifestId.trim()) errors.push('manifestId resolution mancante');
  if (typeof artifact.client !== 'string' || !artifact.client.trim()) errors.push('client resolution mancante');
  if (typeof artifact.run !== 'string' || !artifact.run.trim()) errors.push('run resolution mancante');
  if (!/^[0-9a-f]{64}$/i.test(String(artifact.inventorySha256 || ''))) errors.push('inventorySha256 resolution mancante o invalido');
  if (artifact.resolverVersion !== RECIPIENT_RESOLVER_VERSION) errors.push('resolverVersion resolution non corrente');
  for (const [key, value] of Object.entries({
    client: expected.client,
    locationId: expected.locationId,
    companyId: expected.companyId,
    run: expected.run,
    manifestId: expected.manifestId,
    specSha256: expected.specSha256,
    resolverVersion: expected.resolverVersion,
  })) {
    if (value !== undefined && value !== null && artifact[key] !== value) {
      errors.push(`${key} resolution incoerente: atteso ${value}, letto ${artifact[key] ?? '(assente)'}`);
    }
  }
  if (expected.inventorySha256 && artifact.inventorySha256 !== expected.inventorySha256) {
    errors.push('inventorySha256 resolution diverso dall\'inventory corrente');
  }
  if (!Array.isArray(artifact.entries)) errors.push('entries resolution mancanti o non array');
  return [...new Set(errors)];
}

/** Verifica che la decisione precedente sia riusabile per lo stesso record live. */
export function reusableResolution(previous, current) {
  if (!previous || !['accepted', 'accepted_with_warning'].includes(previous.outcome)) return false;
  const previousSelected = previous.selected || previous;
  const oldId = previous.userId || previousSelected.userId;
  const newId = current?.selected?.userId;
  if (!oldId || oldId !== newId) return false;
  if (String(previousSelected.email ?? '') !== String(current.selected?.email ?? '')) return false;
  if (String(previousSelected.role ?? '') !== String(current.selected?.role ?? '')) return false;
  if (String(previousSelected.name ?? '') !== String(current.selected?.name ?? '')) return false;
  return current?.selected?.membership?.confirmed === true;
}
