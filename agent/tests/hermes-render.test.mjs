// Hermes integration files: templates render from config, the profile stays restricted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { AGENT_DIR, parseConfig } from '../src/config.mjs';
import { render, renderAll } from '../scripts/hermes-render.mjs';

test('profile: seven toolsets, no MCP server, skills from the repo, model from config', () => {
  const files = renderAll(parseConfig({ author: { provider: 'anthropic', model: 'claude-opus-5-5' }, timezone: 'Europe/Rome' }), { node: '/usr/bin/node' });
  const profile = parse(files['config.yaml']);
  assert.deepEqual(profile.platform_toolsets.cli, ['file', 'terminal', 'skills', 'memory', 'session_search', 'todo', 'cronjob']);
  for (const off of ['browser', 'web', 'code_execution', 'delegation', 'computer_use']) assert.ok(profile.agent.disabled_toolsets.includes(off), off);
  assert.deepEqual(profile.mcp_servers, {});
  assert.deepEqual([profile.model.provider, profile.model.default, profile.timezone], ['anthropic', 'claude-opus-5-5', 'Europe/Rome']);
  assert.ok(profile.skills.external_dirs[0].endsWith('/agent/hermes/skills'));
  assert.equal(profile.compression.checkpoint_required, false);
});

test('cron: a no-agent script job every five minutes running the deterministic tick', () => {
  const files = renderAll(parseConfig({}), { node: '/usr/bin/node' });
  const [job] = JSON.parse(files['cron/jobs.json']).jobs;
  assert.deepEqual([job.no_agent, job.schedule, job.script], [true, '*/5 * * * *', 'ghl-agent-tick.sh']);
  assert.match(files['scripts/ghl-agent-tick.sh'], /exec "\/usr\/bin\/node" agent\/scripts\/turno-tick\.mjs\n$/);
  assert.doesNotMatch(files['scripts/ghl-agent-tick.sh'], /DISPLAY/, 'no display unless configured');
  assert.match(renderAll(parseConfig({ host: { display: ':99' } }))['scripts/ghl-agent-tick.sh'], /export DISPLAY=:99\n/);
});

test('an unknown template key is an error, never an empty string', () => {
  assert.throws(() => render('{{nope}}', {}), /without a value: nope/);
});

test('UPSTREAM.md pins Hermes by version and commit and carries the MIT notice', () => {
  const text = readFileSync(join(AGENT_DIR, 'hermes', 'UPSTREAM.md'), 'utf8');
  assert.match(text, /\| Pinned version \| `v\d+\.\d+\.\d+`/);
  assert.match(text, /\| Pinned commit \| `[0-9a-f]{40}`/);
  assert.match(text, /MIT License\n\nCopyright \(c\) 2025 Nous Research/);
});

test('the rendered profile resolves implementer links from the skill directory', () => {
  const profile = parse(renderAll(parseConfig({}))['config.yaml']);
  const dir = join(profile.skills.external_dirs[0], 'ghl-implementer');
  const skill = readFileSync(join(dir, 'SKILL.md'), 'utf8');
  const paths = [...skill.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map(m => m[1]);
  for (const spec of ['spec-workflow.md', 'spec-setup.md']) {
    assert.ok(paths.some(path => join(dir, path) === join(AGENT_DIR, '../engine/knowledge', spec)), spec);
  }
  for (const path of paths) assert.ok(existsSync(join(dir, path)), path);
});
