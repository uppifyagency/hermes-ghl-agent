import { createHash } from 'node:crypto';
import { workflowLink } from '../links.mjs';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { completionStatus } from './lifecycle.mjs';
import { consegnata, runChiusa } from './chiusura.mjs';
import { writeJsonAtomic } from '@hermes-ghl-agent/engine';
import { IntakeConflict } from '../intake/conflict.mjs';
import { loadManifest } from '@hermes-ghl-agent/engine';
import { assertClientSlug } from '@hermes-ghl-agent/engine';

const digest = value => createHash('sha256').update(value).digest('hex');
const terminal = t => t && (runChiusa(t) || consegnata(t, completionStatus(t)));
const RUN_CODE = /^[A-Za-z0-9_-]{1,16}$/;

function files(root) {
  return readdirSync(root).sort().flatMap(name => {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new IntakeConflict(`Snapshot: symlink non ammesso: ${path}`);
    return stat.isDirectory() ? files(path) : [path];
  });
}

const listed = directory => existsSync(directory) ? readdirSync(directory) : [];
const slugSpecs = (root, slug) => listed(join(root, 'specs')).filter(name => name.startsWith(`${slug}.run-`) && name.endsWith('.json'));
// Solo nomi: un symlink qui non si segue e non ferma un cliente nuovo. Lo rifiuta lo snapshot, se serve.
const names = directory => listed(directory).flatMap(name => {
  const path = join(directory, name);
  return lstatSync(path).isDirectory() ? names(path) : [path];
});

/** Codici run che il cliente occupa sul disco: fonte unica per classificare la storia e per allocare. */
function occupiedRuns(root, slug) {
  const occupied = new Set();
  const base = join(root, 'artifacts', slug);
  const specs = listed(join(root, 'specs')).filter(name => name.startsWith(`${slug}.run-`));
  for (const name of [...names(base).map(path => relative(base, path)), ...specs]) {
    const match = /\.run-([A-Za-z0-9_-]+)\./.exec(name);
    if (match) occupied.add(match[1]);
  }
  // 'tracce-<sha12>' ha 19 caratteri: un archivio di tracce non occupa un codice.
  for (const run of listed(join(base, 'run-history'))) if (RUN_CODE.test(run)) occupied.add(run);
  return [...occupied].sort();
}

/** Cio' che run-start possiede. Documenti e intake.json cambiano durante la presa in carico. */
function ownedIndex(root, slug) {
  const base = join(root, 'artifacts', slug);
  // I temporanei di una scrittura interrotta (.pending, .tmp) non cambiano il nome dell'archivio.
  const owned = existsSync(base) ? files(base).filter(path => !/^(run-history\/|intake\.json$)|\.(?:pending|tmp)$/.test(relative(base, path))) : [];
  return Object.fromEntries([...owned, ...slugSpecs(root, slug).map(name => join(root, 'specs', name))]
    .map(path => [relative(root, path), digest(readFileSync(path))]));
}

const manifestLocations = (root, slug) => listed(join(root, 'artifacts', slug))
  .filter(name => /^run-manifest\.run-[A-Za-z0-9_-]{1,16}\.json$/.test(name))
  .map(name => loadManifest(join(root, 'artifacts', slug, name))?.locationId)
  .filter(location => typeof location === 'string' && location);

/**
 * La storia delle run del cliente, letta dal disco. Il checkpoint e' una prova, non la definizione:
 * senza turno.json ma con codici run occupati il cliente ha gia' lavorato, e la presa in carico e'
 * una nuova run. Pura lettura.
 */
export function readRunHistory({ root, client, checkpoint }) {
  if (checkpoint && !terminal(checkpoint)) return { kind: 'aperta', checkpoint, locationIds: [checkpoint.intake?.locationId] };
  const runs = occupiedRuns(root, client);
  if (checkpoint) {
    return { kind: 'chiusa', origine: 'checkpoint', etichetta: checkpoint.run, checkpoint,
      runs: [...new Set([...runs, checkpoint.run])].sort(), locationIds: [checkpoint.intake?.locationId] };
  }
  if (!runs.length) return { kind: 'nessuna', locationIds: [] };
  return { kind: 'chiusa', origine: 'tracce', etichetta: `tracce-${digest(JSON.stringify(ownedIndex(root, client))).slice(0, 12)}`,
    checkpoint: null, runs, locationIds: [...new Set(manifestLocations(root, client))] };
}

function snapshot(root, slug, label, { checkpointBytes = false } = {}) {
  const directory = join(root, 'artifacts', slug, 'run-history', label);
  const tree = join(directory, 'root');
  if (existsSync(directory)) {
    const index = JSON.parse(readFileSync(join(directory, 'snapshot.json'), 'utf8'));
    const actual = Object.fromEntries(files(tree).map(path => [relative(tree, path), digest(readFileSync(path))]));
    if (JSON.stringify(actual) !== JSON.stringify(index.files)) throw new IntakeConflict('Snapshot storico incompleto o modificato: nuova run rifiutata.');
    // Un archivio di tracce ha per nome l'hash dello stato posseduto: e' di questa storia per costruzione.
    if (checkpointBytes) {
      const checkpoint = join('artifacts', slug, 'turno.json');
      if (!existsSync(join(root, checkpoint)) || digest(readFileSync(join(root, checkpoint))) !== index.files[checkpoint]) {
        throw new IntakeConflict('Archivio della run gia esistente con checkpoint diverso: nuova presa in carico rifiutata.');
      }
    }
    return tree;
  }
  const stage = directory + '.pending';
  rmSync(stage, { recursive: true, force: true });
  const stageRoot = join(stage, 'root');
  mkdirSync(stageRoot, { recursive: true, mode: 0o700 });
  const copy = path => {
    if (!existsSync(join(root, path))) return;
    mkdirSync(dirname(join(stageRoot, path)), { recursive: true, mode: 0o700 });
    cpSync(join(root, path), join(stageRoot, path), { recursive: true });
  };
  for (const name of listed(join(root, 'artifacts', slug))) if (name !== 'run-history') copy(join('artifacts', slug, name));
  copy(join('client-docs', slug));
  for (const name of slugSpecs(root, slug)) copy(join('specs', name));
  const index = Object.fromEntries(files(stageRoot).map(path => [relative(stageRoot, path), digest(readFileSync(path))]));
  for (const [path, hash] of Object.entries(index)) {
    if (digest(readFileSync(join(root, path))) !== hash) throw new IntakeConflict('Dati cliente cambiati durante lo snapshot.');
  }
  writeFileSync(join(stage, 'snapshot.json'), JSON.stringify({ schemaVersion: 1, run: label, files: index }, null, 2) + '\n', { mode: 0o600 });
  renameSync(stage, directory);
  return tree;
}

function allocate(occupied) {
  for (let ordinal = 2; ; ordinal++) {
    const candidate = ordinal === 2 ? 'AI-bis' : `AI-bis${ordinal}`;
    if (candidate.length > 15) throw new IntakeConflict('Namespace run AI-bis esaurito.');
    if (!occupied.includes(candidate) && !occupied.includes(candidate + 'R')) return candidate;
  }
}

/** Sotto il lock cliente, conserva la storia trovata prima di sostituire l'intake corrente. */
export function beginIntakeRun({ root, client, previous, receipt, folderId, fingerprint }) {
  assertClientSlug(client);
  const storia = readRunHistory({ root, client, checkpoint: previous });
  if (storia.locationIds.length && !storia.locationIds.includes(receipt.locationId)) {
    throw new IntakeConflict(`Nuova run: location diversa ${previous ? 'dal checkpoint' : 'dalla storia locale'}.`);
  }
  const journal = join(root, 'artifacts', 'turni', `intake-${client}.json`);
  if (storia.kind === 'nessuna') {
    rmSync(journal, { force: true });
    return { run: 'AI1', remoteFolder: receipt.remoteFolder };
  }
  const request = digest(JSON.stringify([fingerprint, folderId, receipt.remoteFolder, receipt.markdownSha256]));
  const pending = existsSync(journal) ? JSON.parse(readFileSync(journal, 'utf8')) : null;
  const base = receipt.remoteFolder.replace(/ \[AI-bis\d*\]$/, '');
  let result;
  if (storia.kind === 'aperta') {
    if (pending?.request === request && (previous.run === pending.previousRun || previous.run === pending.run)) {
      snapshot(root, client, pending.previousRun);
      return pending;
    }
    if (!previous.redo) return { run: previous.run ?? 'AI1', remoteFolder: receipt.remoteFolder };
    if (!RUN_CODE.test(previous.run)) throw new IntakeConflict('Run precedente non valida.');
    result = { schemaVersion: 1, request, previousRun: previous.redo.previousRun, run: previous.run, snapshotRoot: previous.redo.snapshotRoot,
      requestedFolder: receipt.remoteFolder, folderId, remoteFolder: `${base} [${previous.run}]`, previousRuns: previous.redo.previousRuns };
  } else {
    if (storia.origine === 'checkpoint' && !RUN_CODE.test(previous.run)) throw new IntakeConflict('Run precedente non valida.');
    if (pending?.request === request && pending.previousRun === storia.etichetta) {
      snapshot(root, client, storia.etichetta);
      return pending;
    }
    const snapshotRoot = relative(root, snapshot(root, client, storia.etichetta, { checkpointBytes: storia.origine === 'checkpoint' }));
    const run = allocate(storia.runs);
    result = { schemaVersion: 1, request, previousRun: storia.etichetta, run, snapshotRoot,
      requestedFolder: receipt.remoteFolder, folderId, remoteFolder: `${base} [${run}]`,
      previousRuns: [...new Set([...(previous?.redo?.previousRuns ?? []), ...storia.runs])] };
  }
  mkdirSync(dirname(journal), { recursive: true });
  writeJsonAtomic(journal, result);
  return result;
}

export function previousWorkflowNote(t) {
  if (!t.redo) return '';
  const proof = t.fasi?.inventario;
  const inventory = proof?.previousWorkflows;
  const intro = ['## Workflow delle run precedenti', '',
    `La nuova run usa il prefisso [${t.run}] e scrive solo in draft. I workflow precedenti restano intatti: la persona in review decide quali cancellare.`, ''];
  if (proof?.discoverExit !== 0 || inventory?.locationId !== t.intake.locationId || !Array.isArray(inventory.rows)) {
    return [...intro, 'Elenco dei workflow precedenti non verificato in questa run: inventario nuovo non disponibile.', ''].join('\n');
  }
  const prefixes = new Set(t.redo.previousRuns.flatMap(run => [run, run + 'R']));
  const previous = inventory.rows.filter(w => {
    const run = /^\[([A-Za-z0-9_-]{1,16})\] /.exec(w.name ?? '')?.[1];
    return run && (prefixes.has(run) || /^AI(?:\d+|-bis\d*)R?$/.test(run))
      && run !== t.run && run !== t.run + 'R';
  });
  const lines = [...intro,
    'Presenza e stato sono quelli letti nell’inventario prima della nuova implementazione; non sono una verifica successiva alla consegna.', ''];
  for (const w of previous) {
    const id = w.id ?? w._id;
    const status = w.status ?? (typeof w.published === 'boolean' ? (w.published ? 'pubblicato' : 'draft') : 'stato non esposto');
    lines.push(`- ${w.name} (${id}): ${status}. [Apri workflow](${workflowLink(t.intake.locationId, id)})`);
  }
  if (!previous.length) lines.push('Nessun workflow con i prefissi delle run precedenti presente nell’inventario letto.');
  return lines.join('\n') + '\n';
}

export function isHistoricalFolder({ root, states, folder }) {
  return states.some(t => (t.redo?.previousRuns ?? []).some(run => {
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(run)) return false;
    const path = join(root, 'artifacts', t.slug, 'run-history', run, 'root', 'artifacts', t.slug, 'turno.json');
    if (!existsSync(path)) return false;
    const old = JSON.parse(readFileSync(path, 'utf8'));
    return [old.drive?.cartella, old.chiusura?.cartella?.nomeArchivio].includes(folder.Name) && Boolean(old.drive?.id) && old.drive.id === folder.ID;
  }));
}
