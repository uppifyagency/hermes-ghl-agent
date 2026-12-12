// The engine's public library surface. `agent/` (and any other embedding application)
// imports the engine through this file or through the `ghl` CLI, never through src/ paths.
// tests/engine-index.test.mjs checks that every name here resolves.
//
// Identifiers are Italian where the engine's are (see README).

// Paths and the engine's own root (the data root: clients/, specs/, artifacts/, client-docs/).
export { assertClientSlug, assertExistingPathInside, assertNoSymlinkComponent, resolveRepoPath, CLIENT_SLUG_RE } from './src/paths.mjs';
export { PROJECT_ROOT as ENGINE_ROOT, assertNodeRuntime } from './src/runtime/node-version.mjs';
export { readJsonState, writeJsonAtomic } from './src/runtime/state.mjs';
export { runBounded, BOUNDED_TIMEOUT_MS } from './src/runtime/bounded.mjs';

// Guard: allowlist, membership, write classification.
export { classificaScrittura, parseMembership } from './src/ghl/guard.mjs';
export { loginFermi } from './src/ghl/login-fallito.mjs';
export { descriviVoce, leggiInutilizzabile } from './src/ghl/inventario-inutilizzabile.mjs';

// Author contract: packet, offline validation, references, author budget.
export {
  AUTHOR_REFERENCE_FILES, IMPLEMENTATION_REQUIREMENTS, authorReferencePaths, authorSourceDoc, authorStatePath,
  regolaRiservaAskAI, riferimentiRiserva, validateAuthoredSpec, writeAuthoringPacket,
} from './src/author/authoring.mjs';
export { authorSeconds, authorTurnLimit } from './src/author/author-progress.mjs';

// Semantic review contract.
export { GlobalIssues, IN_BREVE_MAX, SEMANTIC_REVIEW_VERSION, changedRequirements, fuseCorrectionReview, validateSemanticReview } from './src/run/semantic-review.mjs';
export { loadSemanticExecution } from './src/run/semantic-scope.mjs';

// Run evidence: manifest, layout, residuals, access blocks, Ask AI reserve, recovery.
export { applyCurrent, completedRunErrors, loadManifest, manifestFile, recordPhase, validateManifest, writeArtifactBytes, writeArtifactText } from './src/run/manifest.mjs';
export { layoutNames, planWorkflowLayout } from './src/run/workflow-layout.mjs';
export { TITOLO_REQUISITI_SORGENTE, sourceResidualText, sourceResiduals } from './src/run/source-residuals.mjs';
export { recordedAccessBlock } from './src/run/access-block.mjs';
export { conteggioWorkflowConsegna, leggiRiserva } from './src/run/riserva-askai.mjs';
export { leggiDecisioneRipresa } from './src/run/ripresa-askai.mjs';
export { classifyRecoveryFailure } from './src/run/recovery.mjs';
export { SALTA_WORKFLOW, azionePiano } from './src/run/recovery-action.mjs';

// Locks: the client lock and the barrier; schedulers build slots on top.
export { acquireRunLock } from './src/run/run-lock.mjs';
export {
  BARRIERA, FASE_MANUTENZIONE, avvioCorrisponde, cronLock, fileLock, leggiLock, lockCliente, lockVivo, manutenzione, pidAvviato,
} from './src/run/locks.mjs';
