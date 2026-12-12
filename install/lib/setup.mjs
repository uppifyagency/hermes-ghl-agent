// What `init` sets up and `doctor` checks: paths, the system dependency list, the Hermes pin,
// the secrets file, the systemd units. Pure functions over an `env` (HOME, XDG_*), so tests
// run them against a scratch home.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Every place init writes to, derived from the environment. Nothing goes inside the repo. */
export function paths(env = process.env, { repo = REPO } = {}) {
  const home = env.HOME;
  if (!home) throw new Error('HOME is not set');
  const config = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'hermes-ghl-agent');
  const data = join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'hermes-ghl-agent');
  return {
    repo,
    home,
    configDir: config,
    configFile: join(config, 'config.yaml'),
    secretsFile: join(config, 'secrets.env'),
    stateFile: join(config, 'install-state.json'),
    identityFile: env.AGENT_IDENTITY_FILE || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'ghl-engine', 'identity.env'),
    dataDir: data,
    unitDir: join(env.XDG_CONFIG_HOME || join(home, '.config'), 'systemd', 'user'),
    hermesDir: join(home, '.hermes', 'hermes-agent'),
    hermesBin: join(home, '.local', 'bin', 'hermes'),
  };
}

export const nodeVersion = (repo = REPO) => readFileSync(join(repo, 'engine', '.node-version'), 'utf8').trim();

/** install/system-deps.txt: [{ pkg, commands, why }]. `-` in the commands column means none. */
export function systemDeps(repo = REPO) {
  return readFileSync(join(repo, 'install', 'system-deps.txt'), 'utf8').split('\n')
    .filter(line => line.trim() && !line.startsWith('#'))
    .map(line => {
      const [pkg, commands, ...why] = line.trim().split(/\s+/);
      return { pkg, commands: commands === '-' ? [] : commands.split(','), why: why.join(' ') };
    });
}

/** The Hermes pin, read from agent/hermes/UPSTREAM.md: the one place it is written. */
export function hermesPin(repo = REPO) {
  const text = readFileSync(join(repo, 'agent', 'hermes', 'UPSTREAM.md'), 'utf8');
  const commit = text.match(/\| Pinned commit \| `([0-9a-f]{40})` \|/)?.[1];
  const version = text.match(/\| Pinned version \| `(v[0-9][^`]*)`/)?.[1];
  const upstream = text.match(/\| Upstream \| (https:\/\/github\.com\/[^\s|]+) \|/)?.[1];
  if (!commit || !version || !upstream) throw new Error('agent/hermes/UPSTREAM.md: pinned version, commit or upstream URL not found');
  const [owner, name] = new URL(upstream).pathname.slice(1).split('/');
  return { commit, version, upstream, installScript: `https://raw.githubusercontent.com/${owner}/${name}/${commit}/scripts/install.sh` };
}

/** Names of the environment variables the configured choices need. Values are never read here. */
export function secretNames(c) {
  const names = new Set();
  if (c.author.key_env) names.add(c.author.key_env);
  for (const which of ['review', 'alerts']) {
    const n = c.notify[which];
    if (n.kind === 'slack') names.add(n.slack.token_env);
    if (n.kind === 'webhook') names.add(n.webhook.url_env);
  }
  return [...names];
}

/** Parses KEY=value lines (no expansion, no quotes removed beyond util.parseEnv rules). */
export function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/**
 * Text of an env file that has every name in `names`, keeping the existing lines as they are.
 * Missing names are appended empty: the operator fills them, init never asks for a value.
 */
export function withNames(existingText, names, header) {
  const text = existingText ?? `${header}\n`;
  const present = new Set([...text.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)=/gm)].map(m => m[1]));
  const add = names.filter(n => !present.has(n));
  if (!add.length) return text;
  return `${text}${text.endsWith('\n') ? '' : '\n'}${add.map(n => `${n}=`).join('\n')}\n`;
}

export const SECRETS_HEADER = `# hermes-ghl-agent secrets: one VARIABLE=value per line, mode 600, outside the repository.
# The systemd units load this file. init adds the names your config needs and never writes values.`;

export const IDENTITY_HEADER = `# GoHighLevel login of the agent's service user, read by \`ghl session\` (engine/bin/ghl.mjs).
# Mode 600, outside the repository. GHL_PASSWORD may stay empty: then log in by hand once.
# GHL_OTP_EMAIL / GHL_OTP_APP_PASSWORD: optional mailbox that receives the login code.`;

export const UNITS = {
  gateway: 'hermes-ghl-gateway.service',
  tick: 'hermes-ghl-tick.service',
  timer: 'hermes-ghl-tick.timer',
};

/** The systemd user units, as text. `hermesHome` is the rendered profile (author.hermes_home). */
export function unitFiles({ p, c, hermesBin = p.hermesBin }) {
  const env = `EnvironmentFile=-${p.secretsFile}\nEnvironment=AGENT_CONFIG=${p.configFile}\n`;
  return {
    [UNITS.gateway]: `# Written by hermes-ghl-agent init. The Hermes gateway of the agent's profile: chat platforms
# and \`notify.alerts.kind: hermes\`. The worker tick does not depend on it (see ${UNITS.timer}).
[Unit]
Description=Hermes gateway, profile ${c.author.hermes_profile} (hermes-ghl-agent)
After=network-online.target

[Service]
Type=simple
${env}ExecStart=${hermesBin} -p ${c.author.hermes_profile} gateway run --replace
# Hermes exits 0 to hand an in-chat restart or update back to the supervisor: restart always.
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`,
    [UNITS.tick]: `# Written by hermes-ghl-agent init. One worker tick: starts a detached worker when a slot is free.
# KillMode=process: the tick exits at once and the worker it started must outlive this unit.
[Unit]
Description=hermes-ghl-agent worker tick

[Service]
Type=oneshot
KillMode=process
${env}ExecStart=/bin/sh ${join(c.author.hermes_home, 'scripts', 'ghl-agent-tick.sh')}
`,
    [UNITS.timer]: `# Written by hermes-ghl-agent init. Every five minutes, like the cron job of agent/hermes/cron.
[Unit]
Description=hermes-ghl-agent worker tick every five minutes

[Timer]
OnCalendar=*:0/5
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}

/** What to run when there is no systemd user manager (containers, WSL without systemd). */
export function manualServices({ p, c, hermesBin = p.hermesBin }) {
  const tick = join(c.author.hermes_home, 'scripts', 'ghl-agent-tick.sh');
  return [
    `set -a; . ${p.secretsFile}; set +a; export AGENT_CONFIG=${p.configFile}`,
    `${hermesBin} -p ${c.author.hermes_profile} gateway run      # in tmux or screen`,
    `crontab: */5 * * * * set -a; . ${p.secretsFile}; set +a; AGENT_CONFIG=${p.configFile} /bin/sh ${tick}`,
  ];
}
