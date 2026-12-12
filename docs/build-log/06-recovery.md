# Recovery without the Ask AI UI

Closes the resume gap recorded in [03](03-agent.md). The partner CLI prepares
reserve prompts and never dispatches the UI writer or candidate collector, even
during selective apply with a legacy allowlist. Library routines for historical
receipts and injected executors remain available. No UI runner was ported.

Recovery reports `askai-ui-unavailable`. It keeps the usual evidence checks for
partial delivery, including the live draft list, apply binding and verified reuse.
There is no UI retry budget to spend. Accepted partial handoffs stay closed.
Older, already reopened checkpoints retain their restoration and reporting paths.

## Verification

Docker on macOS, `hermes-ghl-agent:pr4`, user `node`, `--network none`.
Only fictional fixtures and local stubs. No live services, VM or model calls.

179 distinct targeted tests passed across runs, zero skips.

- Engine 42/42, `implement-chain` and `askai-reserve`.
- Agent 107/107 via `sh scripts/test.sh` for `attese`, `human-handoff`,
  `recovery-cli` and `ripresa-askai-turno`. Two new CLI cases also passed
  after the final output change. Initial plain Node runs lacked the test
  language config and were stopped after six handoff failures.
- Worker 30/30 across runs. The first orchestrator selection passed 26/29.
  Three delivery fixtures failed (one recorded an unconfirmed mock Slack
  send). All three passed in isolation without changes to their assertions.
  The legacy fallback test and both M1 cases passed 3/3, including two repeats.

The coordinator owns the full suite and merge.
