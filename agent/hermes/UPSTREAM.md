# Hermes Agent (upstream)

The agent runs on **Hermes Agent** by Nous Research, installed from upstream at a pinned
version. Hermes is not vendored in this repository and is not ours.

| | |
|---|---|
| Upstream | https://github.com/NousResearch/hermes-agent |
| Pinned version | `v0.23.6` (released 2026-12-02) |
| Pinned commit | `a6d60eda2aa6d0bf59189a79647ca8e35600a141` |
| License | MIT, Copyright (c) 2025 Nous Research |

## Why this version

The worker's file writer (`agent/scripts/hermes-file-writer.py`) builds the Hermes agent in
its own process with `run_agent.AIAgent`, because since 0.22.7 every CLI chat runs in the
gateway and a restricted capability does not reach the agent. That code was written and run
against the 0.23 line. `v1.0.0` (2026-12-08) and later are not tested here yet: move the pin
only after the offline suite and one supervised run on a test location pass on the new version.

## Install

```sh
git clone https://github.com/NousResearch/hermes-agent ~/.hermes/hermes-agent
git -C ~/.hermes/hermes-agent checkout a6d60eda2aa6d0bf59189a79647ca8e35600a141
# then follow the upstream README for the install step of that version
```

Then render the profile, the cron job and its script from `agent/config.yaml`:

```sh
node agent/scripts/hermes-render.mjs --out ~/.hermes/profiles/ghl
```

It writes `config.yaml`, `SOUL.md`, `cron/jobs.json` (only if absent) and
`scripts/ghl-agent-tick.sh`. Add the job with the Hermes CLI if the store already exists:
`hermes -p ghl cron add` with the fields of `cron/jobs.json.tmpl`.

## What we use from Hermes

- The profile (`profile/config.yaml.tmpl`): seven toolsets, no MCP servers, skills from
  `agent/hermes/skills/`.
- The cron scheduler, with a `no_agent` script job: the tick never opens a model session.
- `run_agent.AIAgent` from the file writer, for the spec author and the reviewer.
- `hermes send --to <target>` only when `notify.alerts.kind: hermes` (any platform the
  gateway is connected to).

## Credit

Hermes Agent is developed by Nous Research and released under the MIT License. This
repository only contains configuration templates and skills that run on it.

```
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
