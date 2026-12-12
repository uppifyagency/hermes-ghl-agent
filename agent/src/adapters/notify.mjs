// Notify adapters. Two audiences:
//   review  the people who check a delivery: one message per delivery (channel, and a DM to the
//           reviewer the document names when the adapter can reach people);
//   alerts  the operator: a stuck run, a failed tick, an expired login.
//
// Kinds: slack (Web API with a bot token), webhook (JSON POST), stdout, and for alerts also
// hermes (the Hermes gateway's `send --to <target>`, any platform Hermes is connected to).
//
// The review adapter keeps the interface notifyReview (src/turno/notify-review.mjs) needs:
// canWrite, scrivi, trovaPersona, dm, riconcilia, initialize, close. `scrivi` returns a message
// id; `riconcilia` finds an earlier send by its marker, or returns null when the adapter has no
// history (webhook, stdout): an uncertain send then stays uncertain, never re-sent blindly.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { secret } from '../config.mjs';
import { normPersona } from '../turno/testi.mjs';

const SEND_TIMEOUT_MS = 60_000;

/** Slack Web API over fetch. `call(method, body)` returns the parsed response or throws. */
export function slackApi({ token, apiBase = 'https://slack.com/api', fetchImpl = globalThis.fetch, timeoutMs = SEND_TIMEOUT_MS }) {
  if (!token) throw new Error('Slack bot token missing: set the variable named by notify.*.slack.token_env');
  return async (method, body) => {
    const response = await fetchImpl(`${apiBase}/${method}`, {
      method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }));
    if (!data.ok) throw new Error(`Slack ${method}: ${data.error ?? 'error'}`);
    return data;
  };
}

/** Review notifier on Slack: the configured channel, plus DMs to people it resolved itself. */
export function slackReview({ channel, call, dm = true }) {
  const allowed = new Set([channel]);
  const people = new Map();
  const scrivi = async (canale, testo, thread) => {
    if (!allowed.has(canale)) throw new Error(`channel ${canale} is outside the write allowlist`);
    const r = await call('chat.postMessage', { channel: canale, text: testo, ...(thread ? { thread_ts: thread } : {}) });
    if (r.channel !== canale || !/^\d+\.\d+$/.test(r.ts ?? '')) throw new Error('Slack confirmation without the expected channel and ts');
    return r.ts;
  };
  return {
    channel,
    canWrite: c => allowed.has(c),
    initialize: async () => [],
    scrivi,
    async trovaPersona(nome) {
      const wanted = normPersona(nome);
      const candidates = [];
      let cursor;
      for (let page = 0; page < 20; page++) {
        const r = await call('users.list', { limit: 200, ...(cursor ? { cursor } : {}) });
        for (const u of r.members ?? []) {
          if (u.deleted || u.is_bot || !/^[UW][A-Z0-9]+$/.test(u.id)) continue;
          const names = [u.real_name, u.profile?.real_name, u.profile?.display_name, u.name].filter(Boolean);
          if (u.id === nome || names.some(n => normPersona(n) === wanted)) candidates.push(u);
        }
        cursor = r.response_metadata?.next_cursor;
        if (!cursor) break;
      }
      if (candidates.length !== 1) return { persona: null, motivo: `${candidates.length} Slack people match "${nome}" exactly` };
      const u = candidates[0];
      let dmChannelId = null;
      if (dm) {
        const opened = await call('conversations.open', { users: u.id });
        dmChannelId = opened.channel?.id ?? null;
        if (dmChannelId) allowed.add(dmChannelId);
      }
      const persona = { id: u.id, nome: u.real_name ?? u.profile?.real_name ?? u.name, dmChannelId };
      people.set(persona.id, persona);
      return { persona };
    },
    async dm(persona, testo) {
      const p = typeof persona === 'string' ? people.get(persona) : persona;
      if (!p?.dmChannelId) throw new Error('Slack DM not available');
      return scrivi(p.dmChannelId, testo);
    },
    async riconcilia(canale, marker) {
      let cursor; const matches = [];
      for (let page = 0; page < 10; page++) {
        const r = await call('conversations.history', { channel: canale, limit: 100, ...(cursor ? { cursor } : {}) });
        matches.push(...(r.messages ?? []).filter(m => m.text?.includes(marker) && /^\d+\.\d+$/.test(m.ts)));
        cursor = r.response_metadata?.next_cursor;
        if (!cursor) break;
      }
      if (matches.length > 1) throw new Error('more than one Slack message with the same delivery key');
      return matches.length === 1 ? { ts: matches[0].ts } : null;
    },
    close() {},
  };
}

/** A notifier without people or history: one pseudo-channel, every message goes to `send`. */
function plainReview(channel, send) {
  let n = 0;
  return {
    channel,
    canWrite: c => c === channel,
    initialize: async () => [],
    async scrivi(canale, testo) {
      if (canale !== channel) throw new Error(`channel ${canale} is outside the write allowlist`);
      await send(testo);
      return `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, '0')}`;
    },
    trovaPersona: async nome => ({ persona: null, motivo: `the ${channel} notifier cannot reach "${nome}" directly` }),
    dm: async () => { throw new Error(`the ${channel} notifier has no direct messages`); },
    riconcilia: async () => null,
    close() {},
  };
}

export function webhookPost({ url, fetchImpl = globalThis.fetch, timeoutMs = SEND_TIMEOUT_MS }) {
  if (!url) throw new Error('webhook URL missing: set the variable named by notify.*.webhook.url_env');
  return async (payload) => {
    const r = await fetchImpl(url, { method: 'POST', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    if (!r.ok) throw new Error(`webhook HTTP ${r.status}`);
  };
}

const writeStdout = (label) => async (text) => { process.stdout.write(`[notify:${label}]\n${text}\n[/notify:${label}]\n`); };

/** The review notifier for the configured kind. */
export function reviewNotifier(config, { env = process.env, fetchImpl } = {}) {
  const n = config.notify.review;
  if (n.kind === 'slack') return slackReview({ channel: n.slack.channel, dm: n.slack.dm, call: slackApi({ token: secret(n.slack.token_env, env), apiBase: n.slack.api_base, fetchImpl }) });
  if (n.kind === 'webhook') {
    const post = webhookPost({ url: secret(n.webhook.url_env, env), fetchImpl });
    return plainReview('webhook', text => post({ kind: 'review', text }));
  }
  return plainReview('stdout', writeStdout('review'));
}

/**
 * The alert sender for the configured kind. Synchronous on purpose: the worker alerts right
 * before it releases its locks and exits. Returns 'inviato' or 'non inviato: <reason>' (the
 * values turno.json and the 24-hour alert register already store).
 */
export function alertSender(config, { env = process.env } = {}) {
  const a = config.notify.alerts;
  if (a.kind === 'stdout') return file => { process.stdout.write(`[notify:alert]\n${readFileSync(file, 'utf8')}\n[/notify:alert]\n`); return 'inviato'; };
  if (a.kind === 'hermes') return file => {
    const hermes = a.hermes.bin || env.GHL_HERMES_BIN || join(homedir(), '.local/bin/hermes');
    const r = spawnSync(hermes, ['-p', a.hermes.profile, 'send', '--to', a.hermes.target, '--file', file], { encoding: 'utf8', timeout: SEND_TIMEOUT_MS });
    return r.status === 0 ? 'inviato' : `non inviato: ${(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').pop()}`;
  };
  // Slack and webhook alerts run their async send in a child node so the caller stays synchronous.
  const payload = a.kind === 'slack'
    ? { url: `${a.slack.api_base}/chat.postMessage`, auth: secret(a.slack.token_env, env), body: { channel: a.slack.channel }, slack: true }
    : { url: secret(a.webhook.url_env, env), auth: null, body: { kind: 'alert' }, slack: false };
  return file => {
    if (!payload.url || (payload.slack && !payload.auth)) return 'non inviato: alert destination not configured';
    const script = `const [url, body, slack] = JSON.parse(process.argv[1]); const auth = process.env.AGENT_ALERT_AUTH; const text = require('fs').readFileSync(process.argv[2], 'utf8');
fetch(url, { method: 'POST', signal: AbortSignal.timeout(${SEND_TIMEOUT_MS}), headers: { 'content-type': 'application/json; charset=utf-8', ...(auth ? { authorization: 'Bearer ' + auth } : {}) }, body: JSON.stringify({ ...body, text }) })
  .then(async r => { const d = slack ? await r.json() : {}; if (!r.ok || (slack && !d.ok)) { console.error(slack ? (d.error || 'slack error') : 'HTTP ' + r.status); process.exit(1); } })
  .catch(e => { console.error(e.message); process.exit(1); });`;
    const r = spawnSync(process.execPath, ['-e', script, JSON.stringify([payload.url, payload.body, payload.slack]), file],
      // The token goes through the environment, never argv (argv is visible in ps).
      { encoding: 'utf8', timeout: SEND_TIMEOUT_MS + 5000, env: { ...process.env, AGENT_ALERT_AUTH: payload.auth ?? '' } });
    return r.status === 0 ? 'inviato' : `non inviato: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`;
  };
}
