import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeArtifactJson } from './manifest.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const identifier = value => text(value) && !/\s/.test(value);
const time = value => text(value) && Number.isFinite(Date.parse(value));
const onlyKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const optionalFields = (value, types) => value == null || (onlyKeys(value, Object.keys(types))
  && Object.entries(value).every(([key, item]) => typeof item === types[key]));
const commonKeys = ['schemaVersion', 'artifactType', 'client', 'locationId', 'at', 'blockedAt', 'state', 'evidence', 'accessRestoration'];

/** Recognize strictly known redirect or metadata evidence; mixed/unknown records fail closed. */
function knownSuspensionEvidence(access) {
  if (access.artifactType !== 'ghl-recovery-access' || access.state !== 'blocked'
    || access.evidence !== 'ACCOUNT_SUSPENDED' || !time(access.at)
    || (access.blockedAt !== undefined && !time(access.blockedAt))
    || (access.accessRestoration !== undefined && access.accessRestoration !== null)) return false;
  if (access.schemaVersion === 1) {
    if (!onlyKeys(access, [...commonKeys, 'workflowId', 'workflowVerified', 'requestedPagePath', 'observedPagePath',
      'nextCheckAt', 'blockedGenerationId', 'blockedProof'])) return false;
    if (access.blockedGenerationId !== undefined && !identifier(access.blockedGenerationId)) return false;
    const requested = `/v2/location/${access.locationId}/automation/workflow/${access.workflowId}`;
    return text(access.workflowId) && access.workflowVerified === false && access.requestedPagePath === requested
      && [requested, `/v2/location/${access.locationId}/suspended`].includes(access.observedPagePath)
      && time(access.nextCheckAt) && Date.parse(access.nextCheckAt) > Date.parse(access.at)
      && (access.blockedProof === undefined || (object(access.blockedProof)
        && access.blockedProof.client === access.client && access.blockedProof.locationId === access.locationId
        && access.blockedProof.workflowId === access.workflowId && knownSuspensionEvidence(access.blockedProof)));
  }
  if (![2, 3].includes(access.schemaVersion)
    || !onlyKeys(access, [...commonKeys, 'source', 'observed', ...(access.schemaVersion === 3 ? ['surface'] : [])])
    || (access.schemaVersion === 3 && access.surface !== 'ui')) return false;
  return access.source === `GET /locations/${access.locationId}`
    && onlyKeys(access.observed, ['activeStatusDetails', 'suspendedInfo'])
    && optionalFields(access.observed.activeStatusDetails, { isActive: 'boolean', updatedAt: 'string', reason: 'string' })
    && optionalFields(access.observed.suspendedInfo, { paused: 'boolean', restricted: 'boolean', approvalState: 'string', reason: 'string' })
    && Boolean(accountSuspension(access.observed));
}

/**
 * API is the default surface. Observed UI failures constrain UI/Ask AI only;
 * GET location status metadata alone constrains neither surface and proves neither
 * accessibility nor restoration. All live authorization/identity gates still apply.
 * Foreign records are isolated. Missing identity and unreadable/unknown records fail closed.
 * This reader never migrates, repairs or removes evidence.
 */
export function recordedAccessDecision(artifactsDir, { client, locationId, surface = 'api' }) {
  const decision = (state, reason, routePath = null) => ({ state, reason, routePath });
  const file = join(artifactsDir, 'recovery-access.json');
  if (!existsSync(file)) return decision('clear', 'no-record');
  let access;
  try { access = JSON.parse(readFileSync(file, 'utf8')); } catch { return decision('blocked', 'unreadable-record'); }
  if (!text(client) || !text(locationId) || !object(access) || !text(access.client) || !text(access.locationId)) return decision('blocked', 'missing-identity');
  if (access.client !== client || access.locationId !== locationId) return decision('clear', 'foreign-record');
  if (!['api', 'ui'].includes(surface) || !knownSuspensionEvidence(access)) return decision('blocked', 'unknown-record');
  if (surface !== 'ui' || access.schemaVersion !== 1) return decision('clear', 'advisory-record');
  return decision('blocked', 'observed-route-denial', access.requestedPagePath);
}

export function recordedAccessBlock(artifactsDir, options) {
  return recordedAccessDecision(artifactsDir, options).state !== 'clear';
}

/** GET /locations metadata describes the app's suspension, not an HTTP/API denial. */
export function accountSuspension(location) {
  const inactive = location?.activeStatusDetails?.isActive === false;
  const paused = location?.suspendedInfo?.paused === true;
  if (!inactive && !paused) return null;
  return { activeStatusDetails: location.activeStatusDetails ?? null, suspendedInfo: location.suspendedInfo ?? null };
}

/** Record advisory status once in the historical schema, preserving existing evidence byte for byte. Return the API gate. */
export function recordAccountSuspension(artifactsDir, { client, locationId, location, at = new Date().toISOString() }) {
  const file = join(artifactsDir, 'recovery-access.json');
  if (existsSync(file)) return recordedAccessBlock(artifactsDir, { client, locationId });
  const observed = accountSuspension(location);
  if (!observed) return false;
  if (!text(client) || !text(locationId) || location?.id !== locationId) throw new Error('access evidence location/client identity mismatch');
  writeArtifactJson(file, { schemaVersion: 3, artifactType: 'ghl-recovery-access', surface: 'ui',
    client, locationId, at, blockedAt: at, state: 'blocked', evidence: 'ACCOUNT_SUSPENDED',
    source: `GET /locations/${locationId}`, observed, accessRestoration: null });
  return recordedAccessBlock(artifactsDir, { client, locationId });
}
