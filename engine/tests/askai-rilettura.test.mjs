import { SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { classifyAskAi } from '../src/askai/protocol.mjs';
import { osserva, generazioniDi } from '../src/askai/dialogo.mjs';
import { rivalutaVoce, rivalutaReferto } from '../src/run/askai-rilettura.mjs';
import { conservaGenerazione, verificaAskaiCorrente } from '../src/run/askai-current.mjs';
const sha = x => createHash('sha256').update(x).digest('hex');
function fixture(t, finalPatch = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rilettura-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'voce'); mkdirSync(dir);
  const prompt = { n: 1, nomeRichiesto: 'V', testo: 'Nome: V', richiedeTrigger: false };
  const back = { id: 'wf', locationId: 'loc', name: 'V', parentId: null, listParentId: null, version: 3, status: 'draft', templates: [{id:'a',type:'sms',attributes:{body:'ciao'}}], settings: {allowMultiple:true}, triggers: [], steps: 1, stepTypes:['sms'], triggerIds:[] };
  const finalization = {contractVersion:'workflow-authoring-result-v2',target:{workflowId:'wf',locationId:'loc'}, outcome:'complete', requirements:[],...finalPatch,candidate:{id:'wf',name:'V',workflowData:{templates:back.templates},triggers:[],allowMultiple:true}};
  const exchange = {method:'POST',url:'https://backend/workflow/loc/v3/ai/message',response:{status:200,complete:true,body:[{type:'tool-input-start',toolCallId:'f',toolName:'finalizeWorkflow'},{type:'tool-output-available',toolCallId:'f',output:finalization},{type:'finish',finishReason:'stop'}].map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n'}};
  const protocol = classifyAskAi(exchange);
  const journal = {schema:1,voce:{n:1,nome:'V'},workflowId:'wf',fine:{motivo:'chiudi',at:'old'},inizioPassaggio:0,giri:[{n:1,mossa:{kind:'prompt'}},{n:2,mossa:{kind:'chiudi'},osservazione:{...osserva({ richiesta: SENZA_RICHIESTA, exchange,readback:back}),conforme:false}}]};
  const row = {n:1,nomeRichiesto:'V',id:'wf',ok:false,protocol,finalization};
  const put = (file,value) => writeFileSync(join(dir,file),JSON.stringify(value));
  put('traffic.json',[exchange]);put('protocol.json',protocol);put('readback.json',back);put('dialogo.json',journal);put('esito.json',row);
  writeFileSync(join(root,'prompts.md'),'prompt');
  const receipt = {client:'c',locationId:'loc',run:'R',reserveRun:'RR',promptSha256:sha('prompt'),promptsPath:'prompts.md',items:[{name:'V'}]};
  writeFileSync(join(root,'receipt.json'),JSON.stringify(receipt));
  let reads=0;
  const destinatari = { destinatariAmmessi: [], servizio: null };
  const opts = {root,dir,client:'c',locationId:'loc',run:'RR',receiptFile:join(root,'receipt.json'),prompt,row,destinatari,
    destinatariDaVoce: () => destinatari,readWorkflow:async()=>{reads++;return structuredClone(back)}};
  return {opts,back,journal,put,row,receipt,root,dir,exchange,reads:()=>reads};
}
test('rilegge, conserva storia e generazioni, recupera derivati senza duplicare', async t => {
  const f=fixture(t); const before=readFileSync(join(f.dir,'readback.json'),'utf8');
  const first=await rivalutaVoce(f.opts);
  assert.equal(first.ok,true,first.errore);assert.equal(first.dialogo.stato,'chiusa');
  const journal=JSON.parse(readFileSync(join(f.dir,'dialogo.json')));
  assert.deepEqual(journal.giri.slice(0,-1),f.journal.giri);assert.deepEqual(journal.fine,f.journal.fine);
  assert.equal(generazioniDi(journal,false),generazioniDi(f.journal,false));
  f.put('esito.json',f.row);
  const second=await rivalutaVoce(f.opts);
  assert.equal(second.ok,true);assert.equal(JSON.parse(readFileSync(join(f.dir,'dialogo.json'))).giri.length,journal.giri.length);
  assert.equal(readFileSync(join(f.dir,'readback.json'),'utf8'),before);assert.equal(f.reads(),2);
});
test('referto derivato stale viene ricostruito solo dalle prove canoniche', async t => {
  const f = fixture(t);
  const canonical = structuredClone(f.row);
  const stale = { ...f.row.finalization, target: { workflowId: 'vecchio', locationId: 'altra' } };
  f.opts.row = { ...f.row, finalization: stale, protocol: { finalization: stale, target: stale.target } };
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true, result.errore);
  assert.deepEqual(result.finalization, canonical.finalization);
  assert.deepEqual(result.protocol, canonical.protocol);
  const persisted = JSON.parse(readFileSync(join(f.dir, 'esito.json')));
  assert.deepEqual(persisted.finalization, canonical.finalization);
  assert.deepEqual(persisted.protocol, canonical.protocol);
  f.opts.row = result;
  const repeated = await rivalutaVoce(f.opts);
  assert.equal(repeated.ok, true, repeated.errore);
  assert.deepEqual(repeated.rivalutazione, result.rivalutazione);
});
for(const [name,change] of [
 ['parent drift',f=>{f.back.templates[0].parent='other'}],
 ['settings drift',f=>{f.back.settings.allowMultiple=false}],
 ['version drift',f=>{f.back.version++}],
 ['published',f=>{f.back.status='published'}],
 ['ownership report',f=>{f.opts.row={...f.row,id:'other'}}],
 ['report numero',f=>{f.opts.row={...f.row,n:2}}],
 ['report nome',f=>{f.opts.row={...f.row,nomeRichiesto:'other'}}],
 ['source esito finalization',f=>{f.put('esito.json',{...f.row,finalization:{...f.row.finalization,target:{workflowId:'other',locationId:'loc'}}})}],
 ['source protocol finalization',f=>{f.put('protocol.json',{...f.row.protocol,finalization:{...f.row.finalization,target:{workflowId:'other',locationId:'loc'}}})}],
 ['source protocol target',f=>{f.put('protocol.json',{...f.row.protocol,target:{workflowId:'other',locationId:'loc'}})}],
 ['source journal finalization',f=>{f.journal.giri.at(-1).osservazione.finalizzazione={};f.put('dialogo.json',f.journal)}],
 ['receipt hash',f=>{writeFileSync(join(f.root,'prompts.md'),'changed')}],
 ['journal active',f=>{f.put('dialogo.json',{...f.journal,fine:null})}],
 ['truncated latest exchange',f=>{f.put('traffic.json',[{method:'POST',url:'https://backend/workflow/loc/v3/ai/message',response:{complete:false}}])}],
]) test(name+' resta incompleta senza modificare il giornale',async t=>{const f=fixture(t);change(f);const before=readFileSync(join(f.dir,'dialogo.json'),'utf8');const r=await rivalutaVoce(f.opts);assert.equal(r.ok,false);assert.match(r.rivalutazione.motivo,/./);assert.equal(readFileSync(join(f.dir,'dialogo.json'),'utf8'),before)});

for (const disposition of ['failed', 'not_applied']) test(disposition + ' resta incompleta anche con rilettura conforme', async t => {
  const f = fixture(t, { outcome: 'partially_applied', requirements: [{ id: 'r', disposition, sourceText: 'richiesta' }] });
  const canonical = structuredClone(f.row);
  f.opts.row = { ...f.row, finalization: { ...f.row.finalization, outcome: 'complete', requirements: [], target: { workflowId: 'vecchio', locationId: 'loc' } }, protocol: {} };
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, false); assert.equal(result.dialogo.stato, 'incompleta');
  assert.equal(result.generationOutcome.outcome, 'incomplete');
  const failed = await verificaAskaiCorrente(result, { locationId: 'loc', readHistorical: async () => f.back,
    readCurrent: async () => { throw Error('temporary observation'); } });
  const recoveredRead = await verificaAskaiCorrente(JSON.parse(JSON.stringify(failed)), {
    locationId: 'loc', readHistorical: async () => f.back, readCurrent: async () => f.back });
  assert.equal(recoveredRead.currentProof.verified, true);
  assert.equal(recoveredRead.ok, false);
  assert.deepEqual(recoveredRead.generationOutcome, result.generationOutcome);
  assert.equal(result.pendenze[0].disposizione, disposition);
  assert.deepEqual(result.finalization, canonical.finalization);
  assert.deepEqual(result.protocol, canonical.protocol);
});
test('setup_required resta verbatim e chiusura decide chiusa-con-pendenze', async t => {
  const f = fixture(t, { outcome: 'partially_applied', requirements: [{ id: 'r', disposition: 'setup_required', sourceText: 'campo originale', reason: 'configurare' }] });
  const result = await rivalutaVoce(f.opts);
  assert.equal(result.ok, true); assert.equal(result.dialogo.stato, 'chiusa-con-pendenze');
  assert.deepEqual(result.pendenze,[{id:'r',testo:'campo originale',disposizione:'setup_required',motivo:'configurare'}]);
});
test('non sceglie una finalizzazione favorevole prima della cattura tronca', async t => {
  const f = fixture(t); f.put('traffic.json', [f.exchange, {...f.exchange,response:{...f.exchange.response,complete:false}}]);
  const result=await rivalutaVoce(f.opts); assert.equal(result.ok,false); assert.equal(f.reads(),0);
});
test('target canonico di altro workflow rifiuta prima di leggere CRM', async t => {
  const f=fixture(t,{target:{workflowId:'other',locationId:'loc'}});
  const result=await rivalutaVoce(f.opts);assert.equal(result.ok,false);assert.equal(f.reads(),0);
});
test('prova alterata viene rifiutata senza append', async t => {
  const f=fixture(t);const result=await rivalutaVoce(f.opts);
  const proof=JSON.parse(readFileSync(result.rivalutazione.path));
  writeFileSync(result.rivalutazione.path,JSON.stringify({...proof,readbackFile:join(f.root,'bad.json')}));
  const result2=await rivalutaVoce(f.opts);assert.equal(result2.ok,false);
  assert.equal(JSON.parse(readFileSync(join(f.dir,'dialogo.json'))).giri.length,f.journal.giri.length+1);
});

test('inspect e acknowledge successivi non nascondono ultima generazione completa', async t => {
  const f=fixture(t);f.put('traffic.json',[f.exchange,...['inspect','acknowledge'].map(mode=>({...f.exchange,requestBody:JSON.stringify({state:{authoringControl:{mode}}}),response:{complete:true,body:'data: [DONE]\n\n'}}))]);
  const result=await rivalutaVoce(f.opts);assert.equal(result.ok,true,result.errore);
});
test('referto selettivo rilegge solo la voce richiesta da --only', async t => {
  const f=fixture(t);
  const artifactsDir=join(f.root,'artifacts','c');const base=join(artifactsDir,'askai','RR');mkdirSync(base,{recursive:true});
  renameSync(f.dir,join(base,'01-v'));
  const prompts='```text\nCrea un workflow chiamato "V"\n```\n';writeFileSync(join(f.root,'prompts.md'),prompts);
  writeFileSync(join(artifactsDir,'askai-reserve.run-R.json'),JSON.stringify({...f.receipt,promptSha256:sha(prompts)}));
  const untouched=conservaGenerazione({n:2,nomeRichiesto:'altra',id:'other',ok:false});
  f.row.generationOutcome = conservaGenerazione(f.row).generationOutcome;
  const report={client:'c',locationId:'loc',run:'RR',generatore:'ask-ai',promptsFile:'prompts.md',workflows:[f.row,untouched]};
  const result=await rivalutaReferto(report,{...f.opts,artifactsDir,only:'1'});
  assert.equal(result.workflows[0].ok,true,result.workflows[0].errore);assert.deepEqual(result.workflows[1],untouched);
  assert.equal(result.workflows[0].generationOutcome.outcome, 'complete');
  assert.equal(result.workflows[0].generationOutcome.source, 'protocol-reassessment-v1');
  assert.equal(f.reads(),1);
});

test('rivalutazione aggiorna aggregati obsoleti quando il referto arriva a quattro ok', async t => {
  const f = fixture(t);
  const artifactsDir = join(f.root, 'artifacts', 'c');
  const base = join(artifactsDir, 'askai', 'RR');
  mkdirSync(base, { recursive: true });
  renameSync(f.dir, join(base, '01-v'));
  const prompts = '```text\nCrea un workflow chiamato "V"\n```\n';
  writeFileSync(join(f.root, 'prompts.md'), prompts);
  writeFileSync(join(artifactsDir, 'askai-reserve.run-R.json'), JSON.stringify({ ...f.receipt, promptSha256: sha(prompts) }));
  const altre = [2, 3, 4].map(n => ({ n, nomeRichiesto: `V${n}`, id: `wf${n}`, attempted: true, ok: true, esito: 'ok', steps: 1, nomeRispettato: true }));
  const report = { client: 'c', locationId: 'loc', run: 'RR', generatore: 'ask-ai', promptsFile: 'prompts.md', workflows: [f.row, ...altre],
    eseguiti: 4, riusciti: 0, falliti: 4, vuoti: [{ n: 1 }], incompleti: [1, 2, 3, 4], riepilogo: 'esito askai: 0/4 con passi',
    nomiRispettatiDalBuilder: 0, rinomineFallite: [1], riepilogoNomi: 'obsoleto' };
  const result = await rivalutaReferto(report, { ...f.opts, artifactsDir, only: '1' });
  assert.equal(result.riusciti, 4);
  assert.equal(result.falliti, 0);
  assert.deepEqual(result.vuoti, []);
  assert.deepEqual(result.incompleti, []);
  assert.match(result.riepilogo, /^esito askai: 4\/4 con passi; vuoti: nessuno$/);
  assert.equal(result.nomiRispettatiDalBuilder, 4);
  assert.deepEqual(result.rinomineFallite, []);
  assert.notEqual(result.riepilogoNomi, 'obsoleto');
});
