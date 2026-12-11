import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, relative, join } from 'node:path';
import { assertExistingPathInside, assertNoSymlinkComponent } from '../paths.mjs';
import { loadManifest, validateManifest, sha256File, writeArtifactJson } from './manifest.mjs';

export function archiveRecoveryEvidence({ root, artifactsDir, client, run, specPath, policyVersion }) {
  const path = join(artifactsDir, `run-manifest.run-${run}.json`);
  const m = loadManifest(path);
  const errors = validateManifest(m, { root, client, run, specSha256: sha256File(specPath),
    requiredPhases: ['identity', 'plan'], allowPartialPhases: true });
  if (errors.length) throw new Error(`recovery archive cannot trust prior evidence: ${errors.join('; ')}`);
  const archive = join(artifactsDir, 'history', `recovery-${randomUUID()}`);
  const copy = file => {
    const from = assertExistingPathInside(root, resolve(root, file), 'recovery evidence');
    const to = resolve(archive, relative(root, from));
    assertNoSymlinkComponent(to, 'recovery archive');
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copyFileSync(from, to);
  };
  copy(relative(root, specPath));
  if (m.sourceDoc) copy(m.sourceDoc);
  for (const phase of Object.values(m.phases)) {
    for (const proof of [phase.evidence, phase.previous?.evidence]) {
      if (proof?.present && existsSync(resolve(root, proof.path)) && sha256File(resolve(root, proof.path)) === proof.sha256) copy(proof.path);
    }
  }
  copy(relative(root, path));
  const next = { ...m, specRevision: { previousManifestId: m.manifestId,
    previousSpecSha256: m.specSha256, archiveRoot: relative(root, archive), at: new Date().toISOString(),
    kind: 'policy_recovery', policyVersion } };
  writeArtifactJson(path, next);
  return next;
}
