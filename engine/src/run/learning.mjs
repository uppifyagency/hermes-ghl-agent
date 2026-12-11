// Referto deterministico del ciclo di apprendimento di una run GHL.
//
// Legge solo gli artifact locali: non chiama GHL, non modifica skill e non promuove
// lezioni. Raccoglie il risultato reale, conserva le prove con hash e produce candidati
// che una review read-only puo' confermare o rifiutare.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { assertExistingPathInside } from '../paths.mjs';
import { loadManifest, manifestFile, validateManifest } from './manifest.mjs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const SCHEMA_VERSION = 1;

const REQUIRED_PHASES = {
  plan: ['plan'],
  apply: ['identity', 'plan', 'apply'],
  review: ['identity', 'plan', 'apply', 'review'],
  deliver: ['plan', 'delivery'],
  implement: ['identity', 'plan', 'apply', 'review', 'delivery'],
  manual: [],
};

const PHASE_LABELS = {
  plan: 'piano',
  apply: 'scrittura e rilettura',
  review: 'review campo per campo',
  delivery: 'consegna',
};

const LESSON_STATUSES = new Set([
  'candidate',
  'confirmed',
  'implemented',
  'regression-passing',
  'rejected',
  'superseded',
]);

const arg = (flag, def = null) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
};

const isMain = () => process.argv[1]
  && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

function safeText(value, limit = 600) {
  let text = String(value ?? '');
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(authorization|token-id|refresh_token|api[_-]?key|secret|password|pit)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EMAIL]');
  return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

function relativePath(root, file) {
  return relative(root, file).replaceAll('\\', '/');
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function evidence(root, file) {
  if (!file) return { path: null, present: false };
  const out = { path: relativePath(root, file), present: existsSync(file) };
  if (!out.present) return out;
  const st = statSync(file);
  return {
    ...out,
    bytes: st.size,
    mtime: st.mtime.toISOString(),
    sha256: sha256File(file),
  };
}

function readJson(root, file) {
  const ev = evidence(root, file);
  if (!ev.present) return { value: null, evidence: ev, error: null };
  try {
    return { value: JSON.parse(readFileSync(file, 'utf8')), evidence: ev, error: null };
  } catch (error) {
    return { value: null, evidence: ev, error: safeText(error.message) };
  }
}

function gitRevision(root) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function inferLatestRun(artifactsDir) {
  if (!existsSync(artifactsDir)) return null;
  const candidates = readdirSync(artifactsDir)
    .filter((name) => /^plan\.run-.+\.json$/.test(name))
    .map((name) => {
      const file = join(artifactsDir, name);
      return { name, file, mtime: statSync(file).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  const name = candidates[0]?.name;
  return name ? name.slice('plan.run-'.length, -'.json'.length) : null;
}

function phaseMissing(ev) {
  return { present: false, status: 'missing', ok: false, evidence: ev };
}

function phaseInvalid(ev, error) {
  return { present: true, status: 'invalid', ok: false, parseError: error, evidence: ev };
}

function phasePlan(result) {
  const { value, evidence: ev, error } = result;
  if (error) return phaseInvalid(ev, error);
  if (!value) return phaseMissing(ev);
  const errors = Array.isArray(value.errors) ? value.errors : [];
  const globalErrors = Array.isArray(value.globalErrors) ? value.globalErrors : errors;
  const warnings = Array.isArray(value.warnings) ? value.warnings : [];
  const unverified = Array.isArray(value.unverified) ? value.unverified : [];
  const workflowResults = Array.isArray(value.workflowResults) ? value.workflowResults : [];
  const blocked = workflowResults.filter((row) => row?.applicable === false);
  const planned = Array.isArray(value.plan) ? value.plan.length : 0;
  const hasWorkflowEvidence = workflowResults.length > 0 || planned > 0;
  const status = globalErrors.length ? 'failed' : (blocked.length ? 'partial' : (hasWorkflowEvidence ? 'passed' : 'failed'));
  return {
    present: true,
    status,
    ok: status === 'passed',
    workflows: Array.isArray(value.plan) ? value.plan.length : 0,
    errors: errors.map((x) => safeText(x)),
    globalErrors: globalErrors.map((x) => safeText(x)),
    warnings: warnings.map((x) => safeText(x)),
    unverified: unverified.map((x) => safeText(x)),
    manual: Array.isArray(value.manual) ? value.manual.length : 0,
    openQuestions: Array.isArray(value.openQuestions) ? value.openQuestions.length : 0,
    blocked: blocked.length,
    evidence: ev,
  };
}

function phaseApply(result) {
  const { value, evidence: ev, error } = result;
  if (error) return phaseInvalid(ev, error);
  if (!ev.present) return phaseMissing(ev);
  if (!Array.isArray(value)) return phaseInvalid(ev, 'artifact applicato non e\' un array');
  const blocked = value.filter((row) => row?.blocked === true
    || ['needs_approval', 'blocked'].includes(row?.outcome));
  const failed = value.filter((row) => row?.ok === false && !row?.saltato && !blocked.includes(row));
  const skipped = value.filter((row) => row?.saltato);
  const verified = value.filter((row) => row?.ok === true);
  return {
    present: true,
    status: failed.length ? 'failed' : ((skipped.length || blocked.length)
      ? 'partial'
      : (value.length ? 'passed' : 'failed')),
    ok: value.length > 0 && failed.length === 0 && skipped.length === 0 && blocked.length === 0,
    total: value.length,
    verified: verified.length,
    failed: failed.length,
    skipped: skipped.length,
    blocked: blocked.length,
    evidence: ev,
  };
}

function phaseReview(result) {
  const { value, evidence: ev, error } = result;
  if (error) return phaseInvalid(ev, error);
  if (!value) return phaseMissing(ev);
  const total = Number(value.totale ?? 0);
  const conformi = Number(value.conformi ?? 0);
  const nonValidati = Number(value.nonValidati ?? 0);
  const blocked = Array.isArray(value.blocked) ? value.blocked.length : Number(value.blocked ?? 0);
  const partial = value.partial === true || blocked > 0 || nonValidati > 0;
  const complete = conformi + nonValidati === total && (total > 0 || partial);
  return {
    present: true,
    status: complete ? (partial ? 'partial' : 'passed') : 'failed',
    ok: complete && !partial,
    total,
    conformi,
    nonValidati,
    nonConformi: Math.max(0, total - conformi - nonValidati),
    blocked,
    evidence: ev,
  };
}

function phaseDelivery(ev) {
  return {
    present: ev.present,
    status: ev.present ? 'present' : 'missing',
    ok: null,
    evidence: ev,
  };
}

function workflowName(row) {
  return row?.name ? safeText(row.name, 180) : null;
}

function failure({ phase, observed, evidence: ev, workflow = null, cause = null }) {
  return {
    phase,
    workflow,
    observed: safeText(observed),
    cause: cause ? safeText(cause) : 'causa non dimostrata: resta un\'ipotesi da verificare',
    evidence: ev ? [ev] : [],
  };
}

function collectFailures({ command, exitCode, phases, artifacts }) {
  const out = [];
  const add = (item) => out.push(item);

  if (artifacts.plan.error) add(failure({ phase: 'plan', observed: artifacts.plan.error, evidence: artifacts.plan.evidence }));
  if (artifacts.applied.error) add(failure({ phase: 'apply', observed: artifacts.applied.error, evidence: artifacts.applied.evidence }));
  if (artifacts.review.error) add(failure({ phase: 'review', observed: artifacts.review.error, evidence: artifacts.review.evidence }));

  for (const error of phases.plan.globalErrors || phases.plan.errors || []) {
    add(failure({ phase: 'plan', observed: error, evidence: phases.plan.evidence }));
  }

  if (Array.isArray(artifacts.applied.value)) {
    for (const row of artifacts.applied.value.filter((x) => x?.ok === false && !x?.blocked
      && !['needs_approval', 'blocked'].includes(x?.outcome))) {
      add(failure({
        phase: 'apply',
        workflow: workflowName(row),
        observed: row.saltato ? `workflow saltato: ${row.saltatoPerche || row.error || 'cancello ri-run'}` : (row.error || 'scrittura o rilettura non riuscita'),
        evidence: phases.apply.evidence,
      }));
    }
  }

  if (Array.isArray(artifacts.review.value?.esiti)) {
    for (const row of artifacts.review.value.esiti.filter((x) => x?.ok === false)) {
      const details = [row.note?.join?.('; '), row.differenze?.[0]?.perche, row.validate?.message].filter(Boolean).join('; ');
      add(failure({
        phase: 'review',
        workflow: workflowName(row),
        observed: details || 'review non conforme',
        evidence: phases.review.evidence,
      }));
    }
  }

  const required = REQUIRED_PHASES[command] || [];
  for (const phaseName of required) {
    const p = phases[phaseName];
    if (!p?.present) {
      add(failure({
        phase: phaseName,
        observed: `artifact ${PHASE_LABELS[phaseName] || phaseName} mancante: la prova e' incompleta`,
        evidence: p?.evidence,
      }));
    } else if (['identity', 'plan', 'apply', 'review'].includes(phaseName)
      && !['passed', 'partial'].includes(p.status)
      && !out.some((x) => x.phase === phaseName)) {
      add(failure({
        phase: phaseName,
        observed: `fase ${PHASE_LABELS[phaseName] || phaseName} con stato ${p.status}`,
        evidence: p.evidence,
      }));
    }
  }

  if (Number.isInteger(exitCode) && exitCode !== 0 && out.length === 0) {
    add(failure({ phase: 'command', observed: `comando terminato con exit code ${exitCode}`, evidence: null }));
  }
  return out;
}

const LESSON_RULES = [
  {
    // Un workflow arriva all'apply solo dopo che il compilatore l'ha accettato: un rifiuto del
    // grafo (src/ghl/wf.mjs, PUT) e' un controllo offline mancante. Non lo sono la rinomina, che
    // dice "dopo la rinomina", ne' gli asset delle integrazioni, che il compilatore lascia al
    // server di proposito (notaIntegrazione in src/compile/azioni/famiglia3-strumenti.mjs).
    test: /^(?!.*(?:ASSET_INTEGRATION_NOT_CONNECTED|Referenced asset\(s\) missing)).*validate-workflows non superato per /is,
    category: 'compiler',
    fingerprint: 'compile.offline.rule.missing',
    rule: 'Regola mancante: validate-workflows ha rifiutato un workflow che nessun controllo offline aveva fermato.',
    correction: 'Aggiungere il controllo a controllaWorkflow, o a controllaCatena se riguarda il grafo, perche\' il rifiuto arrivi prima del PUT.',
    regressionTest: 'Test offline col workflow rifiutato dal server che deve fallire in compilazione.',
  },
  {
    test: /campo obbligatorio|spec.*error|sms senza.*body|nessun.*step compilabile|piano.*error/i,
    category: 'compiler',
    fingerprint: 'compile.spec.required_field',
    rule: 'Un campo obbligatorio mancante deve fermare il piano prima di qualunque scrittura.',
    correction: 'Mantenere il requisito nel compilatore e aggiungere una fixture degenere per il campo.',
    regressionTest: 'Test di regressione: fixture di spec con campo obbligatorio assente che deve fallire in compilazione.',
  },
  {
    test: /trigger|materializz|orfan/i,
    category: 'api',
    fingerprint: 'api.trigger.materialization.missing',
    rule: 'Un 200 sul POST di un trigger non basta: verificare la rilettura per tipo dopo il salvataggio completo.',
    correction: 'Rendere il controllo di materializzazione per tipo un gate bloccante dell\'apply.',
    regressionTest: 'Fixture o test offline con trigger accettato ma assente nel read-back.',
  },
  {
    test: /auto.save|commit.auto.save|canvas/i,
    category: 'verification',
    fingerprint: 'api.workflow.save.canvas.incomplete',
    rule: 'Un PUT senza auto-save e commit lascia il workflow incompleto: completare il ciclo di salvataggio.',
    correction: 'Controllare PUT, auto-save e commit e rendere bloccante il loro esito.',
    regressionTest: 'Test con PUT riuscito e auto-save o commit mancante.',
  },
  {
    test: /drift|non risulta scritto|pubblicato|sovrascr/i,
    category: 'safety',
    fingerprint: 'rerun.workflow.drift.guard',
    rule: 'Una ri-run non deve sovrascrivere workflow pubblicati, modificati o non attribuiti alla pipeline.',
    correction: 'Fermare la run e richiedere --adopt o --skip-drifted espliciti.',
    regressionTest: 'Fixture di ri-run con workflow drifted, pubblicato e non nostro.',
  },
  {
    test: /review non conforme|differenz|diverso|validat/i,
    category: 'review',
    fingerprint: 'review.plan.server.mismatch',
    rule: 'Un conteggio corretto non prova la conformità: confrontare il piano col server campo per campo.',
    correction: 'Correggere spec o compilatore e aggiungere una fixture per la differenza osservata.',
    regressionTest: 'Test di review con valore, ordine o trigger diverso dall\'atteso.',
  },
  {
    test: /artifact[^\n]*mancante|prova e\' incompleta|comando terminato/i,
    category: 'process',
    fingerprint: 'process.run.evidence.incomplete',
    rule: 'Una run incompleta non e\' una run riuscita: gli artifact mancanti devono essere espliciti.',
    correction: 'Raccogliere il referto in finally e fallire il gate quando manca una prova richiesta.',
    regressionTest: 'Test con processo interrotto prima della creazione di un artifact obbligatorio.',
  },
];

function candidateFor(item) {
  const rule = LESSON_RULES.find((x) => x.test.test(`${item.observed} ${item.cause}`)) || {
    category: item.phase === 'plan' ? 'compiler' : 'process',
    fingerprint: `${item.phase}.unclassified.failure`,
    rule: 'Non considerare riuscita una fase senza la sua prova verificabile.',
    correction: 'Conservare l\'evidenza, far revisionare la causa e aggiungere un test mirato prima di promuovere la lezione.',
    regressionTest: 'Test mirato costruito sulla rilettura grezza della run.',
  };
  return {
    status: 'candidate',
    category: rule.category,
    fingerprint: rule.fingerprint,
    observation: item.observed,
    cause: item.cause,
    evidence: item.evidence,
    rule: rule.rule,
    correction: rule.correction,
    regressionTest: rule.regressionTest,
    generalizable: null,
  };
}

function archivedReports(artifactsDir, run) {
  if (!existsSync(artifactsDir)) return [];
  const prefix = `learning.run-${run}.attempt-`;
  return readdirSync(artifactsDir)
    .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    .map((name) => {
      try {
        return { name, value: JSON.parse(readFileSync(join(artifactsDir, name), 'utf8')) };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

const lessonRegistryFile = (artifactsDir) => join(artifactsDir, 'learning.lessons.json');

export function readLessonRegistry(root, artifactsDir) {
  const file = lessonRegistryFile(artifactsDir);
  const result = readJson(root, file);
  if (result.error) throw new Error('registro lezioni corrotto o non leggibile; nessun reset');
  if (result.evidence.present && (!result.value || result.value.schemaVersion !== 1 || !result.value.lessons || typeof result.value.lessons !== 'object' || Array.isArray(result.value.lessons))) throw new Error('registro lezioni: schema non valido; nessun reset');
  const value = result.value && typeof result.value === 'object' ? result.value : {};
  return {
    value: {
      schemaVersion: value.schemaVersion || 1,
      updatedAt: value.updatedAt || null,
      lessons: value.lessons && typeof value.lessons === 'object' ? value.lessons : {},
    },
    evidence: result.evidence,
    error: null,
  };
}

export function updateLessonRegistry({
  root = ROOT,
  artifactsDir,
  fingerprint,
  status,
  reason = '',
  reviewer = null,
  testCommand = null,
  updatedAt = new Date().toISOString(),
} = {}) {
  if (!artifactsDir) throw new Error('artifactsDir mancante');
  if (!fingerprint) throw new Error('fingerprint della lezione mancante');
  if (!LESSON_STATUSES.has(status)) {
    throw new Error(`stato lezione non valido: ${status}. Valori: ${[...LESSON_STATUSES].join(', ')}`);
  }
  if (status !== 'candidate' && !reason) throw new Error(`lo stato ${status} richiede --reason`);
  if (status === 'regression-passing' && !testCommand) {
    throw new Error('regression-passing richiede --test-command');
  }

  const current = readLessonRegistry(root, artifactsDir);
  const key = safeText(fingerprint, 160);
  const lessons = { ...current.value.lessons };
  lessons[key] = {
    ...(lessons[key] || {}),
    fingerprint: key,
    status,
    reason: safeText(reason, 800),
    reviewer: reviewer ? safeText(reviewer, 160) : null,
    testCommand: testCommand ? safeText(testCommand, 300) : null,
    updatedAt,
  };
  const file = lessonRegistryFile(artifactsDir);
  atomicWrite(file, JSON.stringify({ schemaVersion: 1, updatedAt, lessons }, null, 2) + '\n');
  return { file, record: lessons[key] };
}

function applyLessonRegistry(candidates, lessons) {
  return candidates.map((candidate) => {
    const record = lessons[candidate.fingerprint];
    if (!record) return candidate;
    return {
      ...candidate,
      status: record.status,
      decision: {
        reason: record.reason || null,
        reviewer: record.reviewer || null,
        testCommand: record.testCommand || null,
        updatedAt: record.updatedAt || null,
      },
    };
  });
}

function addRecurrence(candidates, history, attemptId) {
  const byFingerprint = new Map();
  for (const report of history.map((x) => x.value)) {
    for (const candidate of report.lessonCandidates || []) {
      if (!candidate.fingerprint) continue;
      if (!byFingerprint.has(candidate.fingerprint)) byFingerprint.set(candidate.fingerprint, new Set());
      byFingerprint.get(candidate.fingerprint).add(report.attemptId || 'previous');
    }
  }
  for (const candidate of candidates) {
    if (!byFingerprint.has(candidate.fingerprint)) byFingerprint.set(candidate.fingerprint, new Set());
    byFingerprint.get(candidate.fingerprint).add(attemptId);
    const attempts = byFingerprint.get(candidate.fingerprint).size;
    candidate.recurrence = { attempts, recurring: attempts >= 2 };
  }
  return candidates;
}

function outcomeFor(command, exitCode, phases) {
  const partial = Object.values(phases).some((phase) => phase?.status === 'partial');
  const failed = Object.values(phases).some((phase) => phase?.status === 'failed');
  if (exitCode !== null && exitCode !== 0 && !(partial && !failed)) return 'failed';
  if (phases.plan.status === 'failed' || phases.apply.status === 'failed'
    || phases.review.status === 'failed') return 'failed';
  if (partial) return 'partial';
  if (command === 'plan') return phases.plan.status === 'passed' ? 'planned' : 'incomplete';
  if (phases.review.status === 'passed' && phases.apply.status === 'passed') return 'verified';
  if (phases.apply.present) return 'partial';
  return phases.plan.status === 'passed' ? 'planned' : 'incomplete';
}

function workedFor(command, phases) {
  const worked = [];
  if (phases.plan.status === 'passed') worked.push('piano compilato senza errori bloccanti');
  if (phases.apply.status === 'passed') worked.push(`${phases.apply.verified}/${phases.apply.total} workflow riletti correttamente dopo la scrittura`);
  if (phases.review.status === 'passed') worked.push(`${phases.review.conformi}/${phases.review.total} workflow conformi al piano campo per campo`);
  if (phases.delivery.present) worked.push('documento di consegna generato');
  if (!worked.length && command === 'manual') worked.push('nessun risultato positivo verificabile nell\'artifact raccolto');
  return worked;
}

export function collectLearning({
  root = ROOT,
  artifactsDir = null,
  client = process.env.GHL_CLIENT || 'default',
  location = process.env.GHL_LOCATION_ID || null,
  run: requestedRun = null,
  specPath = null,
  command = 'manual',
  exitCode = null,
  signal = null,
  attemptId = `attempt-${Date.now()}-${randomUUID().slice(0, 8)}`,
  generatedAt = new Date().toISOString(),
} = {}) {
  const outDir = artifactsDir || join(root, 'artifacts', client);
  const registry = readLessonRegistry(root, outDir);
  const absoluteSpec = specPath ? assertExistingPathInside(root, specPath, 'spec') : null;
  const spec = absoluteSpec ? readJson(root, absoluteSpec) : { value: null, evidence: { path: null, present: false }, error: null };
  const run = String(requestedRun || spec.value?.run || process.env.RUN || inferLatestRun(outDir) || 'A');

  // Gli artifact vengono riletti ogni volta: il report piu' recente non puo' riciclare
  // in silenzio un verdetto prodotto da un file precedente.
  const artifacts = {
    plan: readJson(root, join(outDir, `plan.run-${run}.json`)),
    applied: readJson(root, join(outDir, `applied.run-${run}.json`)),
    review: readJson(root, join(outDir, `review.run-${run}.json`)),
    delivery: { evidence: evidence(root, join(outDir, `delivery.run-${run}.md`)) },
  };

  const phases = {
    plan: phasePlan(artifacts.plan),
    apply: phaseApply(artifacts.applied),
    review: phaseReview(artifacts.review),
    delivery: phaseDelivery(artifacts.delivery.evidence),
  };

  const manifestPath = manifestFile(outDir, run);
  const manifest = loadManifest(manifestPath);
  const identityArtifact = manifest?.phases?.identity?.evidence?.path
    ? readJson(root, join(root, manifest.phases.identity.evidence.path))
    : { value: null, evidence: { present: false }, error: null };
  phases.identity = {
    present: manifest?.phases?.identity?.status === 'passed' && identityArtifact.evidence.present,
    status: manifest?.phases?.identity?.status || 'missing',
    evidence: identityArtifact.evidence,
  };
  if (manifest?.phases?.delivery?.status) {
    phases.delivery.status = manifest.phases.delivery.status;
    phases.delivery.ok = manifest.phases.delivery.status === 'passed';
  }
  const manifestErrors = validateManifest(manifest, {
    root,
    requiredPhases: REQUIRED_PHASES[command] || [],
    client,
    location,
    run,
    specSha256: spec.evidence.sha256 || undefined,
    allowPartialPhases: true,
  });
  const manifestEvidence = evidence(root, manifestPath);

  const failures = collectFailures({ command, exitCode, phases, artifacts });
  if (manifestErrors.length) {
    failures.push(failure({
      phase: 'manifest',
      observed: manifestErrors.join('; '),
      evidence: manifestEvidence,
    }));
  }
  if (spec.error) failures.unshift(failure({ phase: 'input', observed: `spec non leggibile: ${spec.error}`, evidence: spec.evidence }));

  const history = archivedReports(outDir, run);
  const candidates = applyLessonRegistry(addRecurrence(
    [...new Map(failures.map((item) => {
      const candidate = candidateFor(item);
      return [candidate.fingerprint, candidate];
    })).values()],
    history,
    attemptId,
  ), registry.value.lessons);

  const activeLessons = Object.values(registry.value.lessons)
    .filter((lesson) => lesson.status !== 'rejected' && lesson.status !== 'superseded')
    .map((lesson) => ({
      fingerprint: safeText(lesson.fingerprint, 160),
      status: safeText(lesson.status, 40),
      reason: safeText(lesson.reason || '', 800),
      reviewer: lesson.reviewer ? safeText(lesson.reviewer, 160) : null,
      testCommand: lesson.testCommand ? safeText(lesson.testCommand, 300) : null,
      updatedAt: lesson.updatedAt || null,
    }));

  const risks = [
    ...(phases.plan.unverified || []).map((x) => `trigger non verificato: ${x}`),
    ...(phases.plan.warnings || []).map((x) => `avviso di piano: ${x}`),
  ].map((x) => safeText(x));

  const report = {
    schemaVersion: SCHEMA_VERSION,
    type: 'ghl-learning-report',
    generatedAt,
    attemptId,
    client: safeText(client, 120),
    specClient: spec.value?.client ? safeText(spec.value.client, 180) : null,
    run,
    command: safeText(command, 40),
    exitCode,
    signal: signal || null,
    location,
    outcome: outcomeFor(command, manifestErrors.length ? 1 : exitCode, phases),
    manifest: {
      path: relativePath(root, manifestPath),
      present: manifestEvidence.present,
      manifestId: manifest?.manifestId || null,
      errors: manifestErrors.map((item) => safeText(item, 500)),
    },
    input: {
      spec: spec.evidence,
      specSha256: spec.evidence.sha256 || null,
      gitRevision: gitRevision(root),
      nodeVersion: process.version,
    },
    phases,
    worked: workedFor(command, phases),
    failures,
    risks,
    lessonCandidates: candidates,
    promotion: {
      status: 'not-promoted',
      reviewer: null,
      updatedFiles: [],
      reason: 'La raccolta automatica non modifica codice, skill o knowledge.',
    },
  };
  return report;
}

function atomicWrite(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, file);
}

export function renderLearningMarkdown(report) {
  const lines = [];
  const p = (line = '') => lines.push(line);
  const phaseLine = (name) => {
    const phase = report.phases[name];
    const ev = phase?.evidence;
    const hash = ev?.sha256 ? ` · sha256 ${ev.sha256.slice(0, 12)}…` : '';
    return `- **${PHASE_LABELS[name] || name}**: ${phase?.status || 'unknown'}${ev?.present ? ` (${ev.path}${hash})` : ' (artifact assente)'}`;
  };

  p(`# Learning cycle — ${report.client} · RUN ${report.run}`);
  p();
  p(`**Verdetto: ${report.outcome}** · comando \`${report.command}\` · tentativo \`${report.attemptId}\``);
  p();
  p('## Fasi');
  p();
  for (const name of ['plan', 'apply', 'review', 'delivery']) p(phaseLine(name));
  p();
  p('## Cosa ha funzionato');
  p();
  if (report.worked.length) report.worked.forEach((x) => p(`- ${x}`));
  else p('- nessun risultato positivo verificabile');
  p();

  p(`## Errori osservati (${report.failures.length})`);
  p();
  if (report.failures.length) {
    for (const item of report.failures) {
      const who = item.workflow ? ` · ${item.workflow}` : '';
      p(`- **${item.phase}${who}**: ${item.observed}`);
      p(`  - causa: ${item.cause}`);
      if (item.evidence.length) p(`  - prova: ${item.evidence.map((x) => x.path).join(', ')}`);
    }
  } else p('- nessun errore osservato negli artifact disponibili');
  p();

  p(`## Lesson candidate (${report.lessonCandidates.length})`);
  p();
  if (report.lessonCandidates.length) {
    report.lessonCandidates.forEach((item) => {
      p(`- **${item.fingerprint}** · ${item.status} · ${item.recurrence?.attempts || 1} tentativo/i`);
      p(`  - regola: ${item.rule}`);
      p(`  - correzione: ${item.correction}`);
      p(`  - test: ${item.regressionTest}`);
    });
  } else p('- nessuna lezione candidata');
  p();

  if (report.risks.length) {
    p(`## Rischi e avvisi (${report.risks.length})`);
    p();
    report.risks.forEach((x) => p(`- ${x}`));
    p();
  }

  p('## Gate di promozione');
  p();
  p('- stato: **non promosso automaticamente**');
  p('- servono read-back grezzo, review read-only e test di regressione prima di aggiornare codice, skill o knowledge.');
  p();
  p('## Manifest di provenienza');
  p();
  p(`- ${report.manifest.present ? 'presente' : 'assente'} · ${report.manifest.errors.length ? `bloccato (${report.manifest.errors.length} errori)` : 'coerente'} · ${report.manifest.path}`);
  p();

  p('## Metadati');
  p();
  p(`- spec: ${report.input.spec?.path || 'non indicato'}${report.input.specSha256 ? ` · sha256 ${report.input.specSha256.slice(0, 12)}…` : ''}`);
  p(`- git: ${report.input.gitRevision || 'non disponibile'}`);
  p(`- node: ${report.input.nodeVersion}`);
  return lines.join('\n') + '\n';
}

export function writeLearningReport(options = {}) {
  const report = collectLearning(options);
  const root = options.root || ROOT;
  const artifactsDir = options.artifactsDir || join(root, 'artifacts', report.client);
  const safeAttempt = String(report.attemptId).replace(/[^A-Za-z0-9_-]/g, '_');
  const latestJson = join(artifactsDir, `learning.run-${report.run}.json`);
  const latestMd = join(artifactsDir, `learning.run-${report.run}.md`);
  const archiveJson = join(artifactsDir, `learning.run-${report.run}.attempt-${safeAttempt}.json`);
  const archiveMd = join(artifactsDir, `learning.run-${report.run}.attempt-${safeAttempt}.md`);
  const json = JSON.stringify(report, null, 2) + '\n';
  const markdown = renderLearningMarkdown(report);

  atomicWrite(archiveJson, json);
  atomicWrite(archiveMd, markdown);
  atomicWrite(latestJson, json);
  atomicWrite(latestMd, markdown);
  return { report, latestJson, latestMd, archiveJson, archiveMd };
}

if (isMain()) {
  try {
    const code = arg('--exit-code', null);
    const result = writeLearningReport({
      root: ROOT,
      client: arg('--client', process.env.GHL_CLIENT || 'default'),
      specPath: arg('--spec', null),
      run: arg('--run', null),
      command: arg('--command', 'manual'),
      exitCode: code === null ? null : Number(code),
      signal: arg('--signal', null),
    });
    console.log(`[learning] ${result.report.outcome} · RUN ${result.report.run} · ${result.report.lessonCandidates.length} lesson candidate`);
    console.log(`[learning] ${relativePath(ROOT, result.latestMd)}`);
  } catch (error) {
    console.error(`[learning] impossibile scrivere il referto: ${error.message || error}`);
    process.exitCode = 1;
  }
}
