import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { assertExistingPathInside, assertNoSymlinkComponent } from '../paths.mjs';

import { sourceResiduals } from './source-residuals.mjs';

export const MANIFEST_SCHEMA_VERSION = 2;
const DEPENDS_ON = {
  identity: [],
  proposal: ['identity'],
  resolution: ['proposal'],
  setup: ['identity'],
  plan: ['resolution', 'setup'],
  apply: ['plan'],
  review: ['apply'],
  delivery: ['review'],
  learning: ['delivery'],
};
const PHASES = Object.keys(DEPENDS_ON);
const dependsOn = (phase, upstream) => DEPENDS_ON[phase].some((d) => d === upstream || dependsOn(d, upstream));
const DOWNSTREAM = Object.fromEntries(PHASES.map((phase) => [phase, PHASES.filter((other) => dependsOn(other, phase))]));
export const COMPLETE_PHASES = ['identity', 'setup', 'plan', 'apply', 'review', 'delivery'];
const PROVED = ['passed', 'partial'];

// La ricevuta di apply vale per la consegna solo se il piano registrato e' quello da cui e' stata scritta.
export function applyCurrent(manifest) {
  const { plan, apply } = manifest?.phases ?? {};
  return PROVED.includes(plan?.status) && Boolean(plan.evidence?.sha256) && apply?.planSha256 === plan.evidence.sha256;
}

function canonicalArtifactPath(manifest, phase) {
  const base = `artifacts/${manifest?.client || ''}`;
  const names = {
    identity: `identity.run-${manifest?.run}.json`,
    proposal: `proposal.run-${manifest?.run}.json`,
    resolution: `recipient-resolution.run-${manifest?.run}.json`,
    setup: `setup.run-${manifest?.run}.json`,
    plan: `plan.run-${manifest?.run}.json`,
    apply: `applied.run-${manifest?.run}.json`,
    review: `review.run-${manifest?.run}.json`,
    delivery: `delivery.run-${manifest?.run}.md`,
    learning: `learning.run-${manifest?.run}.json`,
  };
  return names[phase] ? `${base}/${names[phase]}` : null;
}

function cleanRelative(file) {
  const normalized = String(file || '').split(String.fromCharCode(92)).join('/');
  return normalized.startsWith('./') ? normalized.slice(2) : normalized;
}

export function manifestFile(artifactsDir, run) {
  const value = String(run ?? '');
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(value)) throw new Error(`run non valido per il manifest: ${value || '(vuoto)'}`);
  return resolve(artifactsDir, `run-manifest.run-${value}.json`);
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function gitRevision(root) {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function isInside(root, file) {
  const rel = relative(resolve(root), resolve(file));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'));
}

function artifactEvidence(root, file) {
  const absolute = resolve(file);
  const base = resolve(root);
  if (!isInside(base, absolute)) throw new Error(`artifact fuori dalla radice del progetto: ${file}`);
  assertExistingPathInside(base, absolute, 'artifact');
  if (!existsSync(absolute)) return { path: relative(base, absolute), present: false };
  const realBase = realpathSync(base);
  const realAbsolute = realpathSync(absolute);
  if (!isInside(realBase, realAbsolute)) throw new Error(`artifact punta fuori dalla radice tramite symlink: ${file}`);
  const stat = statSync(absolute);
  return {
    path: relative(base, absolute).replaceAll('\\', '/'),
    present: true,
    bytes: stat.size,
    mtime: stat.mtime.toISOString(),
    sha256: sha256File(absolute),
  };
}

function writeJsonAtomic(file, value) {
  assertNoSymlinkComponent(file, 'artifact');
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

function baseErrors(manifest, expected = {}) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest assente o non e\' un oggetto'];
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) errors.push('schemaVersion manifest non supportata');
  if (manifest.type !== 'ghl-run-manifest') errors.push('type manifest non valido');
  for (const [key, expectedValue] of [
    ['client', expected.client],
    ['locationId', expected.location],
    ['companyId', expected.companyId],
    ['run', expected.run],
  ]) {
    if (expectedValue !== undefined && manifest[key] !== expectedValue) {
      errors.push(`${key} manifest incoerente: atteso ${expectedValue}, letto ${manifest[key] ?? '(assente)'}`);
    }
  }
  if (!/^[0-9a-f]{64}$/i.test(String(manifest.specSha256 || ''))) errors.push('specSha256 manifest mancante o invalido');
  if (expected.specSha256 && manifest.specSha256 !== expected.specSha256) errors.push('specSha256 non combacia con lo spec corrente');
  if (expected.workflowNames) {
    const actual = Array.isArray(manifest.expectedWorkflowNames) ? manifest.expectedWorkflowNames : [];
    if (JSON.stringify(actual) !== JSON.stringify(expected.workflowNames)) errors.push('insieme workflow atteso diverso dal manifest');
  }
  if (!manifest.manifestId) errors.push('manifestId mancante');
  if (!manifest.phases || typeof manifest.phases !== 'object') errors.push('phases manifest mancanti');
  /*
   * Lo spec citato deve esistere ancora. Un manifest che punta a un file sparito non e'
   * ne' rieseguibile ne' verificabile: la sua specSha256 non e' piu' confrontabile con
   * niente, e la run che descrive non si puo' piu' riprodurre. Fino al 21/09/2026
   * passava senza una parola, e artifacts/test-location/run-manifest.run-S.json era in
   * quello stato da ore contando come "manifest valido" nel rapporto di salute.
   */
  if (expected.root && manifest.specPath) {
    const file = resolve(expected.root, manifest.specPath);
    if (!isInside(expected.root, file) || !existsSync(file)) {
      errors.push(`spec citato dal manifest non esiste piu': ${manifest.specPath}`);
    }
  }
  return errors;
}

function evidenceErrors(root, manifest, requiredPhases = [], { allowPartial = false } = {}) {
  const errors = [];
  const projectRoot = root ? resolve(root) : null;
  const phases = manifest?.phases || {};
  const required = new Set(requiredPhases);
  // Una apply vale solo per il piano da cui e' nata: chi la richiede richiede anche lui.
  if (required.has('apply')) required.add('plan');
  const dataFor = (phase) => {
    const row = phases[phase];
    if (!projectRoot || !row?.evidence?.present) return null;
    const file = resolve(projectRoot, row.evidence.path);
    let realFile;
    try { realFile = realpathSync(file); } catch { return null; }
    if (!isInside(realpathSync(projectRoot), realFile) || !existsSync(file)) return null;
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  };

  for (const phase of PHASES) {
    const row = phases[phase];
    const phasePassed = row?.status === 'passed' || (allowPartial && row?.status === 'partial');
    if (required.has(phase) && (!row || !phasePassed)) {
      errors.push(`fase ${phase} non provata nel manifest`);
    } else if (phase === 'apply' && required.has(phase) && PROVED.includes(phases.plan?.status) && !applyCurrent(manifest)) {
      errors.push('fase apply scritta da un piano diverso da quello corrente');
    }
    if (['passed', 'partial'].includes(row?.status)) {
      if (!row.evidence?.present || !/^[0-9a-f]{64}$/i.test(String(row.evidence.sha256 || ''))) {
        errors.push(`fase ${phase} passata senza evidence hashata presente`);
      }
      const expectedPath = canonicalArtifactPath(manifest, phase);
      if (expectedPath && cleanRelative(row.evidence?.path) !== expectedPath) {
        errors.push(`fase ${phase} legata a un artifact non canonico`);
      }
    }
    if (!row?.evidence?.present) continue;
    if (!projectRoot) {
      errors.push(`artifact fase ${phase} non verificabile senza root`);
      continue;
    }
    const file = resolve(projectRoot, row.evidence.path);
    let realFile;
    try { realFile = realpathSync(file); } catch {
      errors.push(`artifact fase ${phase} non esiste più`);
      continue;
    }
    if (!isInside(realpathSync(projectRoot), realFile)) {
      errors.push(`artifact fase ${phase} punta fuori dalla radice tramite symlink`);
      continue;
    }
    if (!isInside(projectRoot, file)) {
      errors.push(`artifact fase ${phase} fuori radice`);
      continue;
    }
    if (!existsSync(file)) {
      errors.push(`artifact fase ${phase} non esiste più`);
      continue;
    }
    const actual = sha256File(file);
    if (row.evidence.sha256 !== actual) errors.push(`artifact fase ${phase} cambiato dopo la registrazione`);
  }

  const identity = dataFor('identity');
  if (phases.identity?.status === 'passed') {
    const row = phases.identity;
    if (!identity || identity.status !== 'PASS' || identity.manifestId !== row.manifestId
        || identity.client !== manifest.client || identity.locationId !== manifest.locationId || identity.companyId !== row.companyId
        || identity.actorId !== row.actorId) {
      errors.push('identity artifact non legata a client/location/company/actor del manifest');
    }
  }
  const planHash = phases.plan?.evidence?.sha256;
  const applyHash = phases.apply?.evidence?.sha256;
  const review = dataFor('review');
  if (phases.review?.status === 'passed') {
    if (!review || review.planSha256 !== planHash || review.appliedSha256 !== applyHash) {
      errors.push('review non legata agli hash plan/apply correnti');
    }
  }
  return [...new Set(errors)];
}

export function validateManifest(manifest, {
  root,
  requiredPhases = [],
  client,
  location,
  companyId,
  run,
  specSha256,
  workflowNames,
  allowPartialPhases = false,
} = {}) {
  return [
    ...baseErrors(manifest, { root, client, location, companyId, run, specSha256, workflowNames }),
    ...evidenceErrors(root, manifest, requiredPhases, { allowPartial: allowPartialPhases }),
  ];
}

export function completedRunErrors(manifest, binding) {
  const phases = Object.fromEntries(Object.entries(manifest.phases ?? {}).filter(([phase]) => !DOWNSTREAM.delivery.includes(phase)));
  const errors = validateManifest({ ...manifest, phases }, { ...binding, requiredPhases: COMPLETE_PHASES });
  let spec = {};
  if (binding?.root && manifest.specPath) {
    try {
      const file = assertExistingPathInside(binding.root, resolve(binding.root, manifest.specPath), 'closure spec');
      if (sha256File(file) !== manifest.specSha256) errors.push('closure spec hash non attuale');
      spec = JSON.parse(readFileSync(file, 'utf8'));
    } catch { errors.push('closure spec non verificabile'); }
  }
  if (sourceResiduals(spec, manifest).length || manifest.phases?.delivery?.sourceResiduals?.length) errors.push('requisiti sorgente engineering non implementati');
  return errors;
}

/*
 * Fino al 04/10/2026 registrare una fase a monte azzerava apply e ne copiava la ricevuta in
 * `previous`. Una riga apply viva in quel formato e' stata scritta dopo il piano registrato,
 * che era l'invariante della catena; una azzerata viene da un piano che il manifest non
 * nomina piu'. I manifest dei clienti e gli archivi di recovery sono in quel formato.
 */
function withApplyBinding(manifest) {
  const apply = manifest?.phases?.apply;
  if (!apply || typeof apply !== 'object' || 'planSha256' in apply) return manifest;
  const plan = manifest.phases.plan;
  const receipt = apply.status === 'not_run' && apply.invalidatedBy && apply.previous?.evidence?.present
    ? { ...apply.previous, planSha256: null }
    : { ...apply, planSha256: apply.evidence?.present && PROVED.includes(plan?.status) ? plan.evidence?.sha256 ?? null : null };
  return { ...manifest, phases: { ...manifest.phases, apply: receipt } };
}

export function loadManifest(file) {
  if (!existsSync(file)) return null;
  try { return withApplyBinding(JSON.parse(readFileSync(file, 'utf8'))); } catch { return null; }
}

export function manifestDecision({
  root,
  artifactsDir,
  client,
  location,
  run,
  specPath,
  workflowNames,
} = {}) {
  if (!root || !artifactsDir || !client || !location || !run || !specPath) {
    throw new Error('parametri manifest incompleti');
  }
  const file = manifestFile(artifactsDir, run);
  const specFile = assertExistingPathInside(root, resolve(root, specPath), 'manifest spec');
  const specSha256 = sha256File(specFile);
  const existing = loadManifest(file);
  if (!existing) return { action: 'create', file, specFile, specSha256 };
  const errors = validateManifest(existing, {
    root,
    client,
    location,
    run,
    specSha256,
    workflowNames,
  });
  if (!errors.length) return { action: 'keep', file, manifest: existing };
  /*
   * La fase `identity` e' l'unica che implement rifa' da se', subito dopo questa
   * chiamata, in tre secondi. Se e' la SOLA cosa che non torna (artifact riscritto da
   * un `identity` lanciato a mano, come il 14/09/2026 su bluebird-movers), rifiutare l'intera
   * run e' punire il cliente per una diagnosi: si azzera la fase e la si lascia
   * ri-registrare. Ogni altra incoerenza resta bloccante.
   */
  /*
   * Stesso ragionamento per una fase `failed`: il suo artifact non prova niente, e
   * lasciare che blocchi la run successiva vuol dire che un fallimento non e' mai
   * riprendibile senza toccare gli artifact a mano (pine-hill-studio, 15/09 00:20:
   * «artifact fase apply cambiato» su una riga apply status failed). Si azzera la
   * riga e la si tiene in `previous` come traccia del reset.
   */
  /*
   * Lo stesso per una ricevuta apply che non vale per il piano corrente: se il suo
   * artifact e' cambiato non prova piu' niente, ne' come consegna ne' come memoria.
   */
  const fasiSanabili = new Set(['identity', ...PHASES.filter((ph) => existing.phases?.[ph]?.status === 'failed'),
    ...(applyCurrent(existing) ? [] : ['apply'])]);
  const faseDi = (e) => (e.match(/fase (\w+)/) || e.match(/^(identity) artifact/) || [])[1];
  if (!errors.every((e) => fasiSanabili.has(faseDi(e)))) return { action: 'reject', file, errors };
  /*
   * Due errori sulla stessa fase arrivavano qui uno dopo l'altro e il secondo
   * sovrascriveva la riga scritta dal primo: `resetBecause` finiva con l'ultimo,
   * che e' il piu' generico. Su test-location run-A cosi' si e' persa proprio la riga
   * «artifact fase identity cambiato dopo la registrazione», l'unica che dice che
   * il file e' stato toccato. Si raggruppa per fase e si tengono tutti gli errori.
   */
  const resets = new Map();
  for (const e of errors) {
    const ph = faseDi(e);
    if (!resets.has(ph)) resets.set(ph, []);
    resets.get(ph).push(e);
  }
  return { action: 'heal', file, manifest: existing, resets };
}

export function initializeManifest(args = {}) {
  const decision = manifestDecision(args);
  const { file } = decision;
  if (decision.action === 'reject') throw new Error(`manifest esistente incoerente: ${decision.errors.join('; ')}`);
  if (decision.action === 'keep') return { file, manifest: decision.manifest };
  if (decision.action === 'heal') {
    const phases = { ...decision.manifest.phases };
    for (const [ph, motivi] of decision.resets) {
      const row = phases[ph] || {};
      /*
       * `previous` teneva solo status ed evidence, e lasciava cadere manifestId,
       * locationId, companyId e actorId: cioe' proprio i campi su cui il sigillo
       * identity si regge (evidenceErrors li confronta). Si copia la riga intera,
       * meno il suo stesso `previous`, che altrimenti si anniderebbe a ogni reset.
       */
      const { previous: _annidato, ...rigaIntera } = row;
      const previous = ['passed', 'partial'].includes(row.status) ? rigaIntera : row.previous;
      phases[ph] = { status: 'not_run', evidence: { present: false }, resetBecause: motivi, ...(previous ? { previous } : {}) };
    }
    const healed = { ...decision.manifest, updatedAt: new Date().toISOString(), phases };
    writeJsonAtomic(file, healed);
    return { file, manifest: healed };
  }

  const { root, client, location, run, spec, workflowNames } = args;
  const { specFile, specSha256 } = decision;
  const now = new Date().toISOString();
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    type: 'ghl-run-manifest',
    manifestId: randomUUID(),
    createdAt: now,
    updatedAt: now,
    client,
    locationId: location,
    companyId: process.env.GHL_COMPANY_ID || null,
    run,
    specPath: relative(resolve(root), specFile).replaceAll('\\', '/'),
    specSha256,
    ...(sourceResiduals(spec).length ? { sourceResiduals: sourceResiduals(spec) } : {}),
    sourceDoc: spec.source_doc ?? null,
    sourceSha256: spec.source_sha256 ?? null,
    gitRevision: gitRevision(root),
    ...(args.workflowFolders ? {workflowFolders:args.workflowFolders} : {}),
    ...(args.workflowLayout ? { workflowLayout: args.workflowLayout } : {}),
    expectedWorkflowNames: [...workflowNames],
    expectedWorkflowCount: workflowNames.length,
    phases: Object.fromEntries(PHASES.map((phase) => [phase, { status: 'not_run', evidence: { present: false } }])),
  };
  writeJsonAtomic(file, manifest);
  return { file, manifest };
}

export function recordPhase({
  root,
  manifestFilePath,
  phase,
  artifactFile,
  status,
  extra = {},
} = {}) {
  if (!PHASES.includes(phase)) throw new Error(`fase manifest non valida: ${phase}`);
  const manifest = loadManifest(manifestFilePath);
  if (!manifest) throw new Error(`manifest non leggibile: ${manifestFilePath}`);
  if (!['passed', 'failed', 'blocked', 'partial', 'not_run'].includes(status)) throw new Error(`stato fase non valido: ${status}`);
  const evidence = artifactFile ? artifactEvidence(root, artifactFile) : { present: false };
  if (['passed', 'partial'].includes(status) && (!evidence.present || !evidence.sha256)) {
    throw new Error(`fase ${phase} passata senza artifact evidence presente/hashato`);
  }
  const expectedPath = canonicalArtifactPath(manifest, phase);
  if (evidence.present && expectedPath && cleanRelative(evidence.path) !== expectedPath) {
    throw new Error(`artifact fase ${phase} non canonico: atteso ${expectedPath}`);
  }
  const phases = { ...manifest.phases };
  const recordedAt = new Date().toISOString();
  const row = { status, evidence, recordedAt, ...extra,
    ...(phase === 'apply' ? { planSha256: PROVED.includes(phases.plan?.status) ? phases.plan.evidence.sha256 : null } : {}) };
  const prior = phases[phase];
  /*
   * Si invalida per contenuto, non per posizione: un artifact registrato di nuovo identico
   * non cambia niente a valle. E apply non si azzera mai da monte, perche' e' la memoria
   * della ri-run (`rirun.memoriaPrecedente`). Ogni `implement` riesegue setup e plan,
   * quindi una ricevuta azzerata da loro non sopravviveva mai a una run completa e i
   * workflow nostri venivano trattati come lavoro altrui (14/09/2026, acme-sailing: 21
   * draft riscritti da zero a ogni giro). La riga tiene stato, evidence hashata e il piano
   * da cui e' nata: chi la legge verifica che l'artifact su disco sia ancora quello, e
   * `applyCurrent` dice se vale per il piano di adesso.
   */
  const unchanged = prior?.status === status && evidence.present && prior.evidence?.sha256 === evidence.sha256
    && prior.planSha256 === row.planSha256;
  if (!unchanged) {
    for (const downstream of DOWNSTREAM[phase].filter((name) => name !== 'apply')) {
      phases[downstream] = { status: 'not_run', evidence: { present: false }, invalidatedBy: phase, invalidatedAt: recordedAt };
    }
  }
  phases[phase] = row;
  const updated = {
    ...manifest,
    updatedAt: new Date().toISOString(),
    phases,
  };
  writeJsonAtomic(manifestFilePath, updated);
  return updated;
}

export function writeArtifactJson(file, value) {
  writeJsonAtomic(file, value);
}

export function writeArtifactText(file, text) {
  writeArtifactBytes(file, Buffer.from(String(text)));
}

export function writeArtifactBytes(file, bytes) {
  assertNoSymlinkComponent(file, 'artifact');
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temp, bytes, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  chmodSync(file, 0o600);
}

export function readArtifactEvidence(root, manifest, phase) {
  return manifest?.phases?.[phase]?.evidence || { present: false };
}
