# 01 — Engine extraction

Source: the private operations repo at commit `c8967d73` (read-only; files copied out, then edited).
Target: `engine/`, the deterministic core, usable as CLI (`ghl`) and Node library.

## What moved

- `src/compile`, `src/setup`, `src/run`, `src/askai`, `src/runtime`, `src/proposal`,
  `src/paths.mjs`, `src/redact.mjs`; `src/ghl` without the probe scripts that only target
  the test location (`probe*.mjs`, `mappa-api.mjs`, `api-superficie.mjs`, `probe-calendario.mjs`).
  `session.mjs`, `profilo-login.mjs`, `otp-mail.mjs` stay; every value they need is config.
- From the worker: `turno/authoring.mjs` + `author-progress.mjs` -> `src/author/`;
  `turno/state.mjs` -> `src/runtime/state.mjs`; `turno/semantic-review.mjs` -> `src/run/`;
  the lock primitives of `turno/locks.mjs` -> `src/run/locks.mjs`; `runBounded` ->
  `src/runtime/bounded.mjs`. `scripts/cron-lock.sh` -> `scripts/lock.sh`.
- Scripts behind engine commands: `authoring.mjs` (packet, check), `controlla-consegna.mjs`,
  `workflow-leggi.mjs`, `mappa-capacita.mjs`, `preflight-identity.mjs`, `parita-askai.mjs`.
- `bin/ghl.mjs` rewritten in English with 16 engine commands (README lists them).
- `knowledge/` minus the files listed below; `docs/ai-builder.md` (an author reference).
- `src/apprendimento` not needed by any engine command: not copied.

## Decisions

1. **Lock interface.** `src/run/locks.mjs` documents a `Lock` (`run`, `read`, `alive`) and
   exports `fileLock(root)`, the file-based default over `scripts/lock.sh`.
   `acquireRunLock({ ..., lock })` uses it. Slots, barrier taking, heartbeat and
   `gitInFila` are worker concerns and stayed out. `tests/lock-interface.test.mjs` runs the
   interface with an in-memory lock on any OS.
2. **Boundary test.** `tests/engine-boundary.test.mjs` fails if any specifier or repo path in
   `src/`, `bin/`, `scripts/` leaves `engine/` or reaches `agent/`, `turno/` or `intake/`.
   Proven: reintroducing `from '../turno/locks.mjs'` in `run-lock.mjs` turns it red.
3. **Edges cut:** run-lock and implement-marker -> turno/locks; run.mjs and semantic-scope ->
   turno/semantic-review; askai/rispondente -> turno/runtime (Hermes writer: now an injectable
   `writer`, default `ENGINE_ANSWERER_COMMAND`); scripts/authoring -> turno/runtime (`build`
   removed: the LLM author is the agent's job).
4. **Config instead of constants.** Service-account email, white-label origin (now
   `GHL_APP_ORIGIN`, default `app.gohighlevel.com`, also accepted by the UI guard), login
   profile (`ENGINE_LOGIN_PROFILE_DIR`, was under `~/.hermes`), identity file
   (`~/.config/ghl-engine/identity.env`), `DELERA_*` env -> `ENGINE_*`. The Ask AI quota probe
   was allowed only for the literal test-location slug; it now requires `probeAllowed` in the
   allowlist. The author packet no longer requires the Hermes skill file.
   Examples: `clients/example.env.example`, `clients/identity.env.example`,
   `locations.allow.example.json`.
5. **Third-party repo (rule 4).** Removed the provenance block in `src/ghl/wf.mjs` that cited
   it. Dropped every knowledge file that cites or quotes it (none is read at runtime):
   `azioni/provate.{json,md}`, `azioni/da-collegare.md`, `azioni/enum-condizioni.md`,
   `trigger/registro.{json,md}`, `endpoint/`, `strumenti/`, `trappole/verdetti-sbagliati.md`;
   `INDEX.md` rewritten. Checked by script: 72/73 compiler action types and 22/23 trigger types
   appear in our receipts (`confermate.md`, `provate-live*.json`, `trigger/confermati.md`, ...).
   The two others: `workflow_ai_generate_image` (read back in the Ask AI golden
   `tests/fixtures/golden-askai/par-workflow_ai_generate_image.json`) and
   `reputation_review_received` (server catalogue + one Ask AI read-back, no write probe of
   our own). Kept, flagged here.
6. **Fictional data.** A mapping script replaced every blocklisted client name, slug, location
   id, the agency name and the service account (e.g. clients -> acme-sailing,
   northwind-realty, oak-street-bakery; test location -> `test-location`,
   `TESTLOC0000000000001`), renamed fixture files that carried them, and replaced ~125
   20-character GoHighLevel object ids with deterministic fakes (`Fk...`) consistently across
   files. Personal first names in fixtures were changed too.
7. **macOS.** `scripts/test.sh` resolves `TMPDIR` with `pwd -P` (realpath). The client lock
   needs `flock(1)` and `/proc`; tests that take it are skipped off Linux (the source already
   did this for 35 of them; 22 more marked here). A Perl `flock` stand-in was tried and removed:
   the lock also reads process start times from `/proc`, so macOS writes stay unsupported.

## Tests dropped (listed per brief)

- Hash-bound or real-client fixtures: `askai-registro-francesco` (prompt receipt bound to the
  original text), `semantic-review-sem31` (two real client specs).
- Need the real `locations.allow.json`: `setup-cablaggio`; and two cases in `famiglia1-rami`
  (\"con l'allowlist vera\"). `publish-gate` was rewritten to use a fixture allowlist.
- Agent or repo tooling, not engine: `hermes-config-sync`, `hermes-file-writer-py`,
  `skill-copie`, `skill-vm`, `no-undef` (eslint over the whole repo), `git-in-fila`,
  `council-refine-cleanup` (`scripts/reset-owned.mjs`); one case in `vincoli-compilatore` that
  reads the agent's review prompts.
- Not copied because they import worker, intake or non-engine scripts (they go with the agent
  PRs): adopt-reviewed-spec, agent-chat, apprendista-branches, archivia-run, askai-confronto-esito, askai-controllo-finale, askai-diagnose, askai-errori-salvataggio, askai-lane-dialogo, askai-lane-sostanza, askai-lane-v3, askai-manifest-prima, askai-probe-cleanup, askai-rispondente, askai-rivalutazione-lane, askai-save-materialization, askai-submission, askai-timeout-readback, askai-ui-denial, attese, author-offline-recovery, author-recovery, author-source-binding, autore-senza-stallo, avvisi-giro, b-experiment-safety, censimento-rientri, certificate-proof, cleanup-ownership, cleanup-safety, client-intake, comandi-citati, configure-fast-start-cron, control-turno-vm-runtime, control-turno, council-1-14, council-close-askai-state, council-close-cleanup, council-close-privacy, council-completion-residuals, council-concurrency, council-deploy-maintenance, council-integration, council-privacy-boundaries, council-privacy, council-refine-config-export, council-refine-config, council-refine-evidence, council-repair2-acceptance, council-repair2-askai, council-repair2-cleanup, council-repair2-config, council-repair2-operations, cron-intake-prompt, cron-prompt, deploy-fast-start, document-identity, docx2md, drive-restituzione, famiglia3-voci, forma-askai, gate, healthcheck-timer, hook-git-env, human-handoff, human-spec-correction, intake-boundaries, intake-content-regression, intake-content, intake-real-document, intake-review-fixes, intake-review-regressions, intake-rientro, intake-safety, intake-source-transport, intake-stage-boundaries, intake-staging, lock-incompleto, lucchetto-worktree, manifest-fasi, mappa-api-certificata, messaggio-slack, modulo-pdf, muta-porta, no-visual-verification, node-runtime-ci, node-runtime-phases, node-runtime, overnight-hardening, parita-golden-askai, plan-check, pre-commit-dati, prepare-intake, probe-save, profilo-login, prova-riletta, pulisci-lista, raccogli-candidati, recovery-cli, recovery-fixtures, recovery-memory, recovery-planner, recovery-prerequisites, registri, reset-owned-tags, resolve-client-intake, ripresa-askai-turno, ripresa-strutturata, run-lock-figli-bin, semantic-controller, semantic-runtime, semantic-safety, source-residual-integration, turno-authoring, turno-chiuso, turno-chiusura, turno-delivery, turno-lifecycle, turno-locks, turno-orchestrator, turno-report-current-failure, turno-run-start, turno-runtime, turno-timings, turno-worker-doc, turno-worker, turno, u9d-checkpoint, u9d-deadline, u9d-prompt, u9d-r8, u9d-uncertain, u9d, ui-rete-redatta, una-porta-per-scrivere, workflow-layout; plus one test whose file name is on the leak blocklist.

## Verified

- Linux, Docker `node:26-bookworm`, `--network none`: **2028 tests, 2024 pass, 0 fail,
  4 skipped** (Chrome capture tests; no browser in the image).
- macOS (Node 26.13, Chrome installed via Playwright): **2028 tests, 1967 pass, 0 fail,
  61 skipped** (57 lock tests that need flock and /proc, 4 cron-lock cases).
- `leak-scan.sh`: OK. No GoHighLevel call was made.

## Not done

- Identifiers, comments and most knowledge text are still Italian.
- The engine's data root is its own directory (`clients/`, `artifacts/`, `specs/` under
  `engine/`); a configurable workspace for the agent is a follow-up.
- `verifica-formale/` not copied: most models cover the worker (slots, barrier, intake, Drive);
  the lock and session models should be split out with the agent PR.
- The 137 tests above that cross into the worker. Some are engine behaviour behind a worker
  helper (`recovery-*`, `semantic-*`, `workflow-layout`, `plan-check`); they need those
  helpers moved first.
- Knowledge files removed for rule 4 should be rewritten from our own receipts.
