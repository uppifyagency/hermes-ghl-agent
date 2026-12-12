// Notify adapters (src/adapters/notify.mjs): Slack Web API, webhook, stdout and Hermes send.
// No network: Slack is a fake `call`, the webhook a local server in a child process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slackReview, slackApi, reviewNotifier, alertSender } from '../src/adapters/notify.mjs';
import { parseConfig } from '../src/config.mjs';

const fakeSlack = (handlers) => {
  const calls = [];
  const call = async (method, body) => { calls.push({ method, body }); return handlers[method](body, calls); };
  return { call, calls };
};

test('slack: writes only to the configured channel and to DMs it opened itself', async () => {
  const { call, calls } = fakeSlack({
    'chat.postMessage': b => ({ ok: true, channel: b.channel, ts: '1.2' }),
    'users.list': () => ({ ok: true, members: [{ id: 'U3', real_name: 'Marco Bianchi' }] }),
    'conversations.open': () => ({ ok: true, channel: { id: 'D3' } }),
  });
  const s = slackReview({ channel: 'CREVIEW', call });
  assert.equal(await s.scrivi('CREVIEW', 'ciao'), '1.2');
  await assert.rejects(() => s.scrivi('COTHER', 'no'), /allowlist/);
  await assert.rejects(() => s.dm({ id: 'U1', dmChannelId: 'DOUT' }, 'no'), /allowlist/);
  const { persona } = await s.trovaPersona('Marco Bianchi');
  assert.deepEqual(persona, { id: 'U3', nome: 'Marco Bianchi', dmChannelId: 'D3' });
  assert.equal(await s.dm(persona, 'review'), '1.2');
  assert.deepEqual(calls.filter(c => c.method === 'chat.postMessage').map(c => c.body.channel), ['CREVIEW', 'D3']);
});

test('slack: a namesake, a partial name or a bot is not a person', async () => {
  const members = [{ id: 'U1', real_name: 'Giulia Rossi' }, { id: 'U2', real_name: 'Giulia Rossi' }, { id: 'U3', real_name: 'Marco Bianchi' }, { id: 'B1', real_name: 'Marco Bianchi', is_bot: true }];
  const { call } = fakeSlack({ 'users.list': () => ({ ok: true, members }), 'conversations.open': () => ({ ok: true, channel: { id: 'D3' } }) });
  const s = slackReview({ channel: 'CREVIEW', call });
  assert.equal((await s.trovaPersona('Giulia Rossi')).persona, null);
  assert.equal((await s.trovaPersona('marco bianchi')).persona.id, 'U3');
  assert.equal((await s.trovaPersona('Marco')).persona, null);
});

test('slack: the people search follows the cursor across pages', async () => {
  const { call, calls } = fakeSlack({
    'users.list': b => b.cursor ? { ok: true, members: [{ id: 'U9', real_name: 'Ada Neri' }] } : { ok: true, members: [], response_metadata: { next_cursor: 'P2' } },
    'conversations.open': () => ({ ok: true, channel: { id: 'D9' } }),
  });
  assert.equal((await slackReview({ channel: 'C1', call }).trovaPersona('Ada Neri')).persona.id, 'U9');
  assert.deepEqual(calls.filter(c => c.method === 'users.list').map(c => c.body.cursor ?? null), [null, 'P2']);
});

test('slack: a confirmation without the same channel and a numeric ts is not a send', async () => {
  const { call } = fakeSlack({ 'chat.postMessage': () => ({ ok: true, channel: 'COTHER', ts: '1.2' }) });
  await assert.rejects(slackReview({ channel: 'C1', call }).scrivi('C1', 'x'), /confirmation/);
});

test('slack: reconciliation finds the marker across history pages, and refuses two proofs', async () => {
  const pages = { undefined: { ok: true, messages: [{ ts: '1.1', text: 'other' }], response_metadata: { next_cursor: 'N' } }, N: { ok: true, messages: [{ ts: '1.2', text: 'review [review:k]' }] } };
  const { call, calls } = fakeSlack({ 'conversations.history': b => pages[b.cursor] });
  assert.deepEqual(await slackReview({ channel: 'C1', call }).riconcilia('C1', '[review:k]'), { ts: '1.2' });
  assert.deepEqual(calls.map(c => c.body.cursor ?? null), [null, 'N']);
  const dup = fakeSlack({ 'conversations.history': () => ({ ok: true, messages: [{ ts: '1.1', text: '[review:k]' }, { ts: '1.2', text: '[review:k]' }] }) });
  await assert.rejects(slackReview({ channel: 'C1', call: dup.call }).riconcilia('C1', '[review:k]'), /more than one/);
});

test('slack api: the token goes in the header, an error response throws, no token refuses', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { json: async () => ({ ok: false, error: 'channel_not_found' }) }; };
  const call = slackApi({ token: 'test-token', apiBase: 'http://slack.invalid/api', fetchImpl });
  await assert.rejects(call('chat.postMessage', { channel: 'C1' }), /channel_not_found/);
  assert.equal(seen.url, 'http://slack.invalid/api/chat.postMessage');
  assert.equal(seen.init.headers.authorization, 'Bearer test-token');
  assert.throws(() => slackApi({ token: null }), /token/);
});

test('review notifier by kind: slack needs its token variable, webhook posts JSON, stdout prints', async () => {
  const slack = parseConfig({ notify: { review: { kind: 'slack', slack: { channel: 'CREVIEW', token_env: 'TEST_SLACK_TOKEN' } } } });
  assert.throws(() => reviewNotifier(slack, { env: {} }), /token/);
  assert.equal(reviewNotifier(slack, { env: { TEST_SLACK_TOKEN: 'x' } }).channel, 'CREVIEW');

  const posts = [];
  const fetchImpl = async (url, init) => { posts.push({ url, body: JSON.parse(init.body) }); return { ok: true }; };
  const hook = reviewNotifier(parseConfig({ notify: { review: { kind: 'webhook' } } }), { env: { AGENT_REVIEW_WEBHOOK_URL: 'http://hook.invalid/x' }, fetchImpl });
  assert.match(await hook.scrivi('webhook', 'consegna pronta'), /^\d+\.\d+$/);
  assert.deepEqual(posts, [{ url: 'http://hook.invalid/x', body: { kind: 'review', text: 'consegna pronta' } }]);
  assert.equal((await hook.trovaPersona('Ada')).persona, null);
  assert.equal(await hook.riconcilia('webhook', '[review:x]'), null, 'no history: an uncertain send stays uncertain');

  const out = reviewNotifier(parseConfig({}));
  const write = process.stdout.write;
  let printed = '';
  process.stdout.write = (chunk) => { printed += chunk; return true; };
  try { await out.scrivi('stdout', 'hello review'); } finally { process.stdout.write = write; }
  assert.match(printed, /\[notify:review\]\nhello review\n/);
});

test('alerts: hermes kind runs `send --to <target>` with the configured profile', t => {
  const dir = mkdtempSync(join(tmpdir(), 'alert-hermes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'hermes');
  writeFileSync(bin, `#!/bin/sh\necho "$@" > "${join(dir, 'args')}"\n`); chmodSync(bin, 0o755);
  const file = join(dir, 'alert.md'); writeFileSync(file, '# alert\n');
  const send = alertSender(parseConfig({ notify: { alerts: { kind: 'hermes', hermes: { bin, profile: 'ops', target: 'alert:42' } } } }));
  assert.equal(send(file), 'inviato');
  assert.equal(readFileSync(join(dir, 'args'), 'utf8').trim(), `-p ops send --to alert:42 --file ${file}`);
});

test('alerts: webhook kind posts the file text; a missing URL is reported, not thrown', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alert-hook-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const portFile = join(dir, 'port'), seenFile = join(dir, 'seen.json');
  // The server lives in its own process: the sender blocks this one with spawnSync.
  const server = spawn(process.execPath, ['-e', `const http=require('http');const fs=require('fs');
    const s=http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{fs.writeFileSync(${JSON.stringify(seenFile)},b);r.end('ok')})});
    s.listen(0,'127.0.0.1',()=>fs.writeFileSync(${JSON.stringify(portFile)},String(s.address().port)));`], { stdio: 'ignore' });
  t.after(() => server.kill());
  while (!existsSync(portFile)) await new Promise(r => setTimeout(r, 20));
  const file = join(dir, 'alert.md'); writeFileSync(file, '# giro fallito\n');
  const config = parseConfig({ notify: { alerts: { kind: 'webhook' } } });
  assert.equal(alertSender(config, { env: {} })(file), 'non inviato: alert destination not configured');
  const url = `http://127.0.0.1:${readFileSync(portFile, 'utf8')}/alert`;
  assert.equal(alertSender(config, { env: { AGENT_ALERT_WEBHOOK_URL: url } })(file), 'inviato');
  assert.deepEqual(JSON.parse(readFileSync(seenFile, 'utf8')), { kind: 'alert', text: '# giro fallito\n' });
});
