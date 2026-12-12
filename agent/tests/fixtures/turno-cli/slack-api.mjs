// Mock Slack Web API for the worker fixtures. argv: <fixture root> <port file>.
// settings.json `missingRecipient: true` makes the people search find nobody.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const [root, portFile] = process.argv.slice(2);
const settings = () => JSON.parse(readFileSync(join(root, 'settings.json'), 'utf8'));
const server = createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    const method = req.url.split('/').pop();
    const args = body ? JSON.parse(body) : {};
    appendFileSync(join(root, 'commands.jsonl'), JSON.stringify({ tool: 'slack', name: method, args }) + '\n');
    let out;
    if (req.headers.authorization !== 'Bearer fixture-token') out = { ok: false, error: 'invalid_auth' };
    else if (method === 'users.list') out = { ok: true, members: settings().missingRecipient ? [] : [{ id: 'U123', real_name: 'Jordan Reed', profile: { display_name: 'Jordan Reed' } }] };
    else if (method === 'conversations.open') out = { ok: true, channel: { id: 'DTEST' } };
    else if (method === 'conversations.history') out = { ok: true, messages: [] };
    else if (method === 'chat.postMessage') out = { ok: true, channel: args.channel, ts: '123.456' };
    else out = { ok: false, error: 'unknown_method' };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(out));
  });
});
server.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(server.address().port)));
