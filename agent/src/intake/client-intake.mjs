import { isIntakeCandidateName } from './source-names.mjs';
import { config } from '../config.mjs';
import { parseMembership } from '@hermes-ghl-agent/engine';

const ID_PATTERN = /^[A-Za-z0-9]{20}$/;
const namedLocationIds = text => [...String(text ?? '').matchAll(/(?<![A-Za-z0-9])([A-Za-z0-9]{20})(?![A-Za-z0-9])/g)].map(match => match[1]);
const VERSION_TOKEN = /^(?:\d{4})?(?:v|ver|version|rev|r)\d+$/i;
const normName = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');

export function assertLocationId(value) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    throw new Error(`Location ID non valido: ${JSON.stringify(value)}. Attesi esattamente 20 caratteri alfanumerici, senza correzioni.`);
  }
  return value;
}

export function assertIntakeSourceNames({ folderName, fileName }) {
  if (typeof folderName !== 'string' || !folderName || /[\/\\\u0000-\u001f\u007f]/.test(folderName) || ['.', '..'].includes(folderName)) {
    throw new Error('Nome cartella non valido: deve essere un singolo nome, senza traversal o controlli.');
  }
  if (typeof fileName !== 'string' || !fileName || /^[\/]/.test(fileName) || /[\\\u0000-\u001f\u007f]/.test(fileName) || fileName.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Nome file non valido: percorso relativo senza traversal, backslash o controlli.');
  if (!isIntakeCandidateName(fileName)) throw new Error('Nome file non valido: NOTE.md o file di controllo non è una sorgente.');
}

export function intakeNameLocationIds({ folderName, fileName }) {
  return [...new Set([folderName, fileName].flatMap(namedLocationIds))];
}

export function resolveIntakeIdentity({ folderName, fileName, documentText }) {
  assertIntakeSourceNames({ folderName, fileName });
  if (typeof documentText !== 'string' || !documentText.trim()) throw new Error('Documento vuoto o non convertito.');
  const evidence = [];
  const add = (value, source, line, kind) => {
    assertLocationId(value);
    evidence.push({ source, line, kind, value });
  };
  const namedTokens = (text, source) => {
    for (const locationId of namedLocationIds(text)) add(locationId, source, null, 'name-token');
    for (const token of text.match(/[A-Za-z0-9]+/g) ?? []) {
      if (token.length !== 20 && !VERSION_TOKEN.test(token) && /[a-zA-Z]/.test(token) && /\d/.test(token)) {
        throw new Error(`Location ID non valido nel nome ${source}: ${JSON.stringify(token)}.`);
      }
    }
  };
  const identityFolder = folderName.replace(/ \[AI-bis\d*\]$/, '');
  namedTokens(identityFolder, 'folder');
  namedTokens(fileName, 'file');
  for (const [index, originalLine] of documentText.split(/\r?\n/).entries()) {
    const line = originalLine.replace(/\*\*|__/g, '');
    for (const match of line.matchAll(/\b(?:location[ _-]*id|id[ _-]*(?:location|sub[ _-]*account)|sub[ _-]*account[ _-]*id)\s*[=:]\s*[`"']?([^\s`"'<>]+)/gi)) {
      add(match[1], 'document', index + 1, 'label');
    }
    for (const match of line.matchAll(/https?:\/\/[^\s<>]+?\/location\/([^\/\s?#<>]+)/gi)) {
      add(match[1], 'document', index + 1, 'location-url');
    }
    const standalone = line.trim().replace(/^[`"']|[`"']$/g, '');
    if (ID_PATTERN.test(standalone)) add(standalone, 'document', index + 1, 'standalone-id');
  }
  const ids = [...new Set(evidence.map((entry) => entry.value))];
  if (!ids.length) throw new Error('Location ID mancante nel nome cartella, nome file e documento. Nessun fallback per nome.');
  if (ids.length !== 1) throw new Error(`Location ID discordanti: ${ids.join(', ')}. Non scelgo una priorità fra fonti.`);
  const locationId = ids[0];
  const folderWithoutId = identityFolder.split(locationId).join('').replace(/^[\s._-]+|[\s._-]+$/g, '');
  const slug = folderWithoutId.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `location-${locationId.toLowerCase()}`;
  if (!/^[a-z0-9-]+$/.test(slug) || slug.length > 100) throw new Error('Slug derivato non valido.');
  return { locationId, slug, remoteFolder: folderName, originalFile: fileName, folderLabel: folderWithoutId || null, slugDerived: slug !== folderName, evidence };
}

export function assertResolvedIdentity({ locationId, expectedName, location = {}, current = {}, actor = {}, expectedEmail = config().service_account.email }) {
  assertLocationId(locationId);
  const liveId = location.id ?? location._id;
  const name = location.name;
  const companyId = current.companyId ?? current.company_id ?? current.company?.id;
  const locationCompany = location.companyId ?? location.company_id ?? location.company?.id;
  const actorId = current.userId ?? current.user_id ?? current.id;
  const membro = parseMembership(actor);
  const recordId = membro.id;
  const recordCompany = membro.companyId;
  const email = membro.email;
  const currentEmail = current.email ?? current.emailAddress;
  const currentRole = current.role ?? current.userRole;
  const role = membro.role;
  const locationIds = membro.locationIds;
  const fail = (reason) => { throw new Error(`Identità cliente/actor non confermata: ${reason}`); };
  if (liveId !== locationId) fail('location ID live diverso da quello ricevuto');
  if (typeof name !== 'string' || !name.trim()) fail('nome location live mancante');
  if (expectedName && normName(expectedName) !== normName(name)) fail(`nome live ${JSON.stringify(name)} diverso da ${JSON.stringify(expectedName)}`);
  if (!companyId || locationCompany !== companyId) fail('company location/principal diversa o mancante');
  if (recordCompany && recordCompany !== companyId) fail('company actor/principal diversa');
  if (!actorId || recordId !== actorId) fail('record utente diverso dal principal autenticato');
  if (!expectedEmail) fail('service_account.email non configurata (agent config)');
  if (!email || email.trim().toLowerCase() !== expectedEmail.toLowerCase()) fail('email del service actor assente o inattesa');
  if (currentEmail && currentEmail.trim().toLowerCase() !== email.trim().toLowerCase()) fail('email current/record discordanti');
  if (String(role).toLowerCase() !== 'admin' || currentRole && String(currentRole).toLowerCase() !== 'admin') fail('principal non admin o ruolo discordante');
  if (!Array.isArray(locationIds) || !locationIds.includes(locationId)) fail('membership location assente nel record actor');
  return { locationId, name, companyId, actorId, actorEmail: email, actorRole: role };
}
