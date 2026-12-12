import { createHash } from 'node:crypto';
import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { assertClientSlug } from '@hermes-ghl-agent/engine';
import { resolveIntakeIdentity } from './client-intake.mjs';
import { readRetainedIntakeSource } from './prepare-intake.mjs';
import { readIntakeRegularSource } from './source-path.mjs';

const norm = value => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function readInboxAuthorization(root, slug, locationId) {
  assertClientSlug(slug);
  const receipt = JSON.parse(readIntakeRegularSource(root, join(root, 'artifacts', slug, 'intake.json')).toString('utf8'));
  // Compatibilità con le ricevute già create dal turno prima del cambio di policy.
  // La provenienza resta legata al turno salvato e alle stesse impronte della fonte.
  let fromInbox = receipt.sourceStage === '01-da-implementare';
  const turnFile = join(root, 'artifacts', slug, 'turno.json');
  if (!receipt.sourceStage && existsSync(turnFile)) {
    const turn = JSON.parse(readFileSync(turnFile, 'utf8'));
    fromInbox = Boolean(turn.slug === slug && turn.fasi?.intake && turn.drive?.cartella === receipt.remoteFolder
      && turn.intake?.locationId === locationId && turn.intake.sourceSha256 === receipt.sourceSha256
      && turn.intake.markdownSha256 === receipt.markdownSha256);
  }
  if (!fromInbox || receipt.slug !== slug || receipt.locationId !== locationId) {
    throw new Error('Autorizzazione intake assente o legata a un altro cliente/location.');
  }
  const md = join(root, 'client-docs', slug, 'documento-operativo.md');
  const mdBytes = readIntakeRegularSource(join(root, 'client-docs', slug), md);
  const identity = resolveIntakeIdentity({ folderName: receipt.remoteFolder, fileName: receipt.originalFile, documentText: mdBytes.toString('utf8') });
  if (identity.locationId !== locationId) {
    throw new Error('Location o sorgente intake incoerente.');
  }
  if (createHash('sha256').update(mdBytes).digest('hex') !== receipt.markdownSha256) {
    throw new Error('Fonte intake cambiata: ripetere la presa in carico prima di autorizzare.');
  }
  readRetainedIntakeSource(root, receipt);
  return receipt;
}

// Si chiama solo dopo la verifica live di actor, company, location e membership.
// L'inserimento nella coda autorizza il draft; il registro non richiede editing umano.
export function authorizeInboxLocation(file, receipt, identity) {
  if (identity.locationId !== receipt.locationId || !identity.name?.trim() || !identity.companyId || !identity.actorId) {
    throw new Error('Identità live incompleta o diversa dall’intake.');
  }
  const rules = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const previous = rules[identity.locationId];
  if (previous && (norm(previous.client) !== norm(identity.name) && !(previous.clientAliases ?? []).some(name => norm(name) === norm(identity.name)))) {
    throw new Error('Nome live diverso dal binding cliente già registrato.');
  }
  if (previous?.companyId && previous.companyId !== identity.companyId) throw new Error('Company live diversa dal binding già registrato.');
  const rule = {
    ...previous,
    client: identity.name, companyId: identity.companyId,
    allowWrite: true, allowPublish: false,
    probeAllowed: previous?.probeAllowed === true,
    // La coda 01-da-implementare autorizza anche la riserva Ask AI in draft.
    laneAskAi: true,
    soloSetupAllowed: false,
    specClients: [...new Set([...(previous?.specClients ?? []), identity.name])],
    authorization: { source: '01-da-implementare', slug: receipt.slug, remoteFolder: receipt.remoteFolder,
      sourceSha256: receipt.sourceSha256, markdownSha256: receipt.markdownSha256, actorId: identity.actorId },
  };
  rules[identity.locationId] = rule;
  if (JSON.stringify(previous) !== JSON.stringify(rule)) {
    const pending = `${file}.${process.pid}.pending`;
    writeFileSync(pending, JSON.stringify(rules, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(pending, file);
  }
  return rule;
}
