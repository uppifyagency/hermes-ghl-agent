import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sessionFile = fileURLToPath(new URL(`../.ghl-session.test-${randomUUID()}.json`, import.meta.url));
process.on('exit', () => rmSync(sessionFile, { force: true }));
const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
writeFileSync(sessionFile, JSON.stringify({ 'token-id': `h.${payload}.s` }));
Object.assign(process.env, {
  GHL_SESSION_FILE: sessionFile,
  GHL_LOCATION_ID: 'FIXTURELOCATION0001',
  GHL_COMPANY_ID: 'FixtureCompany',
  GHL_USER_ID: 'FixtureUser',
  GHL_EXPECTED_USER_EMAIL: 'fixture@example.invalid',
  GHL_EXPECTED_USER_ROLE: 'admin',
});
const { listWorkflows, createWorkflow } = await import('../src/ghl/wf.mjs');

const workflows = (n) => Array.from({ length: n }, (_, i) => ({
  id: `wf-${String(i).padStart(4, '0')}`, name: `Workflow ${String(i).padStart(4, '0')}`, type: 'workflow',
}));

// GET su test-location del 04/10/2026: la lista risponde { rows, count }, e count resta 47 con ogni limit da 10 a 1000.
function server(t, all, { cap = Infinity, shape = (rows) => ({ rows, count: all.length }) } = {}) {
  const requests = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const { searchParams } = new URL(url);
    const limit = Number(searchParams.get('limit'));
    const offset = Number(searchParams.get('offset'));
    requests.push({ limit, offset });
    if ((searchParams.get('parentId') ?? 'root') !== 'root') return new Response(JSON.stringify({rows:[],count:0}), {status:200});
    const rows = all.slice(offset, offset + Math.min(limit, cap));
    return new Response(JSON.stringify(shape(rows, offset)), { status: 200 });
  };
  t.after(() => { globalThis.fetch = original; });
  return requests;
}

const ids = (rows) => rows.map((w) => w.id);

test('una location da 47 workflow si legge con una richiesta', async (t) => {
  const all = workflows(47);
  const requests = server(t, all);
  assert.deepEqual(ids(await listWorkflows()), ids(all));
  assert.equal(requests.length, 1, `richieste: ${JSON.stringify(requests)}`);
});

test('piu workflow della pagina: tutte le righe, in ordine, senza buchi', async (t) => {
  const all = workflows(230);
  server(t, all);
  assert.deepEqual(ids(await listWorkflows()), ids(all));
});

test('un server che taglia a 5 righe per pagina viene paginato fino in fondo', async (t) => {
  const all = workflows(47);
  server(t, all, { cap: 5 });
  assert.deepEqual(ids(await listWorkflows()), ids(all));
});

test('una lista che finisce prima di count produce un errore', async (t) => {
  server(t, workflows(47), { shape: (rows) => ({ rows, count: 48 }) });
  await assert.rejects(listWorkflows(), /incompleta: lette 47 righe su 48/);
});

test('una cartella che count non conta non ferma la lista', async (t) => {
  const all = workflows(47);
  const folder = { id: 'dir-0001', name: 'Cartella', type: 'directory' };
  server(t, [folder, ...all], { shape: (rows) => ({ rows, count: all.length }) });
  assert.deepEqual(ids(await listWorkflows()), ids(all));
});

test('count che cambia fra una pagina e l\'altra produce un errore', async (t) => {
  server(t, workflows(150), { shape: (rows, offset) => ({ rows, count: offset === 0 ? 150 : 151 }) });
  await assert.rejects(listWorkflows(), /total variabile: 150 → 151/);
});

test('oltre maxPages pagine la lista si ferma con un errore', async (t) => {
  server(t, workflows(5), { cap: 1 });
  await assert.rejects(listWorkflows({ maxPages: 3 }), /oltre 3 pagine/);
});

test('senza count, un server che taglia e dichiara hasMore viene paginato fino in fondo', async (t) => {
  const all = workflows(47);
  server(t, all, { cap: 5, shape: (rows, offset) => ({ rows, hasMore: offset + rows.length < all.length }) });
  assert.deepEqual(ids(await listWorkflows()), ids(all));
});


test('ri-run trova workflow storico dentro cartella annidata e non emette POST', async t => {
  const requests=[];
  const original=globalThis.fetch;
  globalThis.fetch=async (url,options)=>{
    requests.push(options?.method || 'GET');
    assert.equal(options?.method || 'GET','GET');
    const query=new URL(url).searchParams;
    const parent=query.get('parentId');
    const offset=Number(query.get('offset'));
    const radice=[{id:'directory-1',name:'Manuale',type:'directory'}], figli=[{id:'workflow-historical',name:'[A] Nuovo lead',status:'draft',parentId:'directory-1',type:'workflow'}];
    const rows=parent===null ? [...radice,...figli] : parent==='root' ? radice : figli;
    return new Response(JSON.stringify({rows:rows.slice(offset),count:rows.length}),{status:200});
  };
  t.after(()=>{globalThis.fetch=original;});
  assert.equal(await createWorkflow('[A] Nuovo lead',{preserveIdentity:false}),'workflow-historical');
  assert.deepEqual(requests,['GET']);
});

test('count che esclude directory non tronca il confine di una pagina piena',async t=>{
 const all=[{id:'folder-boundary',name:'Manuale',type:'directory'},...workflows(100)];
 server(t,all,{shape:rows=>({rows,count:100})});
 assert.equal((await listWorkflows()).length,100);
});

test('count senza directory con cap server non tronca una pagina mista',async t=>{
 const directories=Array.from({length:4},(_,i)=>({id:`dir-cap-${i}`,name:`Cartella ${i}`,type:'directory'}));
 server(t,[...directories,...workflows(3)],{cap:5,shape:rows=>({rows,count:3})});
 assert.equal((await listWorkflows()).length,3);
});
