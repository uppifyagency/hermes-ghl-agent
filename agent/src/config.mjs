// Agent configuration: one YAML file, every key documented in agent/config.example.yaml.
//
// Lookup: $AGENT_CONFIG, else agent/config.yaml, else defaults only. Secrets never live in the
// file: a key ending in `_env` names the environment variable that holds the secret.
// The config is parsed once per process and validated here (the boundary); the rest of the
// agent reads plain values.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { ENGINE_ROOT } from '@hermes-ghl-agent/engine';

export const AGENT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

const STAGE_DEFAULTS = {
  drive: { todo: '01-todo', doing: '02-in-progress', done: '03-done' },
  local: { todo: 'inbox', doing: 'in-progress', done: 'done' },
};

export const DEFAULTS = Object.freeze({
  workspace: null,
  language: 'en',
  timezone: 'UTC',
  app_origin: 'app.gohighlevel.com',
  service_account: { email: null },
  queue: { started_at: null },
  host: { display: null },
  source: { kind: 'local', stages: null, drive: { remote: 'gdrive', root: '' }, local: { path: 'queue' } },
  notify: {
    review: { kind: 'stdout', slack: { channel: null, token_env: 'SLACK_BOT_TOKEN', api_base: 'https://slack.com/api', dm: true }, webhook: { url_env: 'AGENT_REVIEW_WEBHOOK_URL' } },
    alerts: { kind: 'stdout', slack: { channel: null, token_env: 'SLACK_BOT_TOKEN', api_base: 'https://slack.com/api' }, webhook: { url_env: 'AGENT_ALERT_WEBHOOK_URL' }, hermes: { bin: null, profile: 'default', target: null } },
  },
  author: {
    provider: 'openai-codex', model: 'gpt-6.3-astra', reasoning: 'medium', key_env: null,
    hermes_profile: 'ghl', hermes_home: '~/.hermes/profiles/ghl', python: '/usr/bin/python3',
    author_seconds: 1200, review_seconds: 720,
  },
});

const LANGUAGES = new Set(['en', 'it']);
const SOURCE_KINDS = new Set(['drive', 'local']);
const REVIEW_KINDS = new Set(['slack', 'webhook', 'stdout']);
const ALERT_KINDS = new Set(['slack', 'webhook', 'stdout', 'hermes']);
const REASONING = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const STAGE_NAME = /^[^/\\:\0]+$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  if (!isObject(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObject(base?.[k]) ? merge(base[k], v) : v;
  return out;
}

const home = (p) => (p?.startsWith('~/') ? join(process.env.HOME ?? '', p.slice(2)) : p);

/** Parses and validates a config object. Throws with the key that is wrong. */
export function parseConfig(raw = {}, { baseDir = AGENT_DIR } = {}) {
  if (!isObject(raw)) throw new Error('agent config: the top level must be a mapping');
  const c = merge(DEFAULTS, raw);
  const fail = (key, why) => { throw new Error(`agent config: ${key} ${why}`); };
  if (!LANGUAGES.has(c.language)) fail('language', `must be one of ${[...LANGUAGES].join(', ')}`);
  try { new Intl.DateTimeFormat('en', { timeZone: c.timezone }); } catch { fail('timezone', `is not an IANA time zone: ${c.timezone}`); }
  if (!/^[a-z0-9.-]+$/i.test(c.app_origin)) fail('app_origin', 'must be a host name, without scheme');
  if (c.service_account.email !== null && !/^[^@\s]+@[^@\s]+$/.test(c.service_account.email)) fail('service_account.email', 'is not an email');
  if (c.queue.started_at !== null && !Number.isFinite(Date.parse(c.queue.started_at))) fail('queue.started_at', 'must be an ISO date-time');
  if (c.host.display !== null && !/^:[0-9]+(\.[0-9]+)?$/.test(c.host.display)) fail('host.display', 'must be an X display such as :99');
  if (!SOURCE_KINDS.has(c.source.kind)) fail('source.kind', 'must be drive or local');
  // An empty stage key means the default name for the source kind.
  const stages = { ...STAGE_DEFAULTS[c.source.kind], ...Object.fromEntries(Object.entries(c.source.stages ?? {}).filter(([, v]) => v != null)) };
  for (const [k, v] of Object.entries(stages)) if (typeof v !== 'string' || !STAGE_NAME.test(v)) fail(`source.stages.${k}`, 'must be a folder name');
  if (new Set(Object.values(stages)).size !== 3) fail('source.stages', 'must be three different folder names');
  if (c.source.kind === 'drive' && !/^[A-Za-z0-9_-]+$/.test(c.source.drive.remote)) fail('source.drive.remote', 'must be an rclone remote name');
  if (!REVIEW_KINDS.has(c.notify.review.kind)) fail('notify.review.kind', `must be one of ${[...REVIEW_KINDS].join(', ')}`);
  if (!ALERT_KINDS.has(c.notify.alerts.kind)) fail('notify.alerts.kind', `must be one of ${[...ALERT_KINDS].join(', ')}`);
  for (const which of ['review', 'alerts']) {
    const n = c.notify[which];
    if (n.kind === 'slack' && !/^[CGD][A-Z0-9]+$/.test(n.slack.channel ?? '')) fail(`notify.${which}.slack.channel`, 'must be a Slack channel id (C..., G... or D...)');
  }
  if (c.notify.alerts.kind === 'hermes' && !c.notify.alerts.hermes.target) fail('notify.alerts.hermes.target', 'is required (for example <platform>:<chat-id>)');
  if (!REASONING.has(c.author.reasoning)) fail('author.reasoning', `must be one of ${[...REASONING].join(', ')}`);
  for (const k of ['provider', 'model', 'hermes_profile']) if (!/^[A-Za-z0-9._:/-]+$/.test(c.author[k] ?? '')) fail(`author.${k}`, 'is required');
  if (c.author.key_env !== null && !/^[A-Z][A-Z0-9_]*$/.test(c.author.key_env)) fail('author.key_env', 'must be an environment variable name');
  for (const k of ['author_seconds', 'review_seconds']) if (!(Number.isInteger(c.author[k]) && c.author[k] > 0)) fail(`author.${k}`, 'must be a positive integer');
  const at = (p) => (isAbsolute(home(p)) ? home(p) : resolve(baseDir, p));
  const workspace = c.workspace ? at(c.workspace) : ENGINE_ROOT;
  return Object.freeze({
    ...c,
    workspace,
    source: { ...c.source, stages, local: { path: resolve(workspace, home(c.source.local.path)) } },
    author: { ...c.author, hermes_home: home(c.author.hermes_home) },
  });
}

/** Path of the config file in use, or null when only defaults apply. */
export function configPath(env = process.env) {
  if (env.AGENT_CONFIG) return resolve(env.AGENT_CONFIG);
  const local = join(AGENT_DIR, 'config.yaml');
  return existsSync(local) ? local : null;
}

export function loadConfig(env = process.env) {
  const file = configPath(env);
  const raw = file ? (parse(readFileSync(file, 'utf8')) ?? {}) : {};
  const config = parseConfig(raw, { baseDir: file ? dirname(file) : AGENT_DIR });
  // AGENT_WORKSPACE wins over the file: tests and one-off runs point the worker at a scratch root.
  return env.AGENT_WORKSPACE ? Object.freeze({ ...config, workspace: resolve(env.AGENT_WORKSPACE),
    source: { ...config.source, local: { path: raw.source?.local?.path && isAbsolute(home(raw.source.local.path)) ? config.source.local.path : resolve(env.AGENT_WORKSPACE, home(raw.source?.local?.path ?? DEFAULTS.source.local.path)) } } }) : config;
}

let cached;
/** The process-wide config. */
export const config = () => (cached ??= loadConfig());

/** A secret named by a `*_env` key, or null. Never logged. */
export const secret = (envName, env = process.env) => (envName && env[envName]) || null;
