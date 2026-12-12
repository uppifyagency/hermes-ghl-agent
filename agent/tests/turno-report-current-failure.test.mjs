import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';
import { notifyReview } from '../src/turno/notify-review.mjs';
const source = readFileSync(new URL('../scripts/turno.mjs', import.meta.url), 'utf8');
const start = source.indexOf('      const previousDelivery = delivery;', source.indexOf('} else if (fallback)'));
assert.ok(start > 0);
const fragment = source.slice(start, source.indexOf('\n    }', start));
const sha256 = b => createHash('sha256').update(b).digest('hex');
const stale = 'review semantica bloccante o malformata';
const current = 'Router structure is invalid: goto is not allowed inside a Router branch';
function render(change = () => {}) {
  const spec = Buffer.from('{"fixture":"spec approvato"}');
  const applied = Buffer.from(JSON.stringify([{name:'Attesa data',ok:false,error:current}]));
  const t = {cliente:'Fixture',run:'AI1',intake:{locationId:'location-fixture',markdownSha256:sha256('source')},
    author:{status:'approved',specSha256:sha256(spec),error:stale},esito:{errore:stale},
    fasi:{apply:{exit:1}},recovery:{},sourceResiduals:Array.from({length:35},(_,i)=>({id:i,kind:'engineering-gap'})),
    slackDelivery:{key:'received-key'},reviewFileId:'original-file'};
  const manifest={schemaVersion:2,type:'ghl-run-manifest',client:'fixture',run:'AI1',locationId:t.intake.locationId,specSha256:sha256(spec),
    sourceSha256:t.intake.markdownSha256,phases:{apply:{status:'failed',evidence:{sha256:sha256(applied)}}}};
  const files=new Map([['/fixture/spec.json',spec],['/fixture/manifest.json',JSON.stringify(manifest)],['/fixture/applied.run-AI1.json',applied]]);
  const options={incompleteGreen:false};
  change({t,manifest,files,options});
  if(files.has('/fixture/manifest.json')) files.set('/fixture/manifest.json',typeof manifest === 'object' && manifest !== null ? JSON.stringify(manifest) : String(manifest));
  if (options.manifestRaw !== undefined) files.set('/fixture/manifest.json', options.manifestRaw);
  const before=structuredClone(t),writes=[];
  const ctx={t,slug:'fixture',RUN:'AI1',dir:'/fixture',specPath:'/fixture/spec.json',manifestPath:'/fixture/manifest.json',reviewFile:'/fixture/review.run-AI1.md',
    ...options,delivery:null,join,sha256,existsSync:p=>files.has(p),readFileSync:p=>{if(!files.has(p))throw Error('missing');return files.get(p);},
    writeArtifactText:(p,b)=>writes.push([p,b]),coda:s=>s};
  vm.createContext(ctx); vm.runInContext(fragment,ctx,{timeout:1000});
  assert.deepEqual(t,before,'storico, budget, ricevute e engineering-gap immutati');
  assert.equal(writes.length,1);
  const report=writes[0][1];
  assert.match(report,/Stato: BLOCCATO, completamento non verificato/);
  return report.split('## Registrazioni apply')[0];
}
test('caller fallback reale: approvazione corrente, rifiuti storici e apply corrente',()=>{
  const report=render(); assert.ok(report.includes(current)); assert.ok(!report.includes(stale));
});
for(const key of ['client','run','locationId','specSha256','sourceSha256']) test(`manifest ${key} diverso non promuove dettaglio`,()=>{
  const report=render(({manifest})=>manifest[key]='wrong');
  assert.match(report,/causa dettagliata non verificata/);assert.ok(!report.includes(current));assert.ok(!report.includes(stale));
});
for(const key of ['schemaVersion','type']) test(`manifest ${key} corrotto`,()=>{
  assert.match(render(({manifest})=>manifest[key]='invalid'),/causa dettagliata non verificata/);
});
test('hash applied diverso',()=>assert.match(render(({manifest})=>manifest.phases.apply.evidence.sha256='wrong'),/causa dettagliata non verificata/));
test('manifest mancante',()=>assert.match(render(({files})=>files.delete('/fixture/manifest.json')),/causa dettagliata non verificata/));
test('manifest JSON null',()=>assert.match(render(({manifest})=>{manifest.toJSON=()=>null;}),/causa dettagliata non verificata/));
test('manifest JSON troncato',()=>assert.match(render(({options})=>{options.manifestRaw='{';}),/causa dettagliata non verificata/));
test('spec byte cambiati',()=>assert.match(render(({files})=>files.set('/fixture/spec.json','changed')),/causa dettagliata non verificata/));
test('intake source corrente cambiata',()=>assert.match(render(({t})=>t.intake.markdownSha256=sha256('changed')),/causa dettagliata non verificata/));
test('applied corrotto e hash corrispondente: fallback non esplode',()=>{
  const report=render(({files,manifest})=>{files.set('/fixture/applied.run-AI1.json','{');manifest.phases.apply.evidence.sha256=sha256('{');});
  assert.match(report,/causa dettagliata non verificata/);
});
test('status apply non failed',()=>assert.match(render(({manifest})=>manifest.phases.apply.status='passed'),/causa dettagliata non verificata/));
test('verde incompleto prevale',()=>assert.match(render(({options})=>options.incompleteGreen=true),/delivery apparentemente verde/));
test('approvazione corrente senza apply non ripropone lo stesso rifiuto storico',()=>{
  assert.ok(!render(({t})=>delete t.fasi.apply).includes(stale));
});
for(const status of ['rejected','approved-old']) test(`approvazione non corrente ${status} conserva errore`,()=>{
  assert.ok(render(({t})=>{delete t.fasi.apply;if(status==='rejected')t.author.status=status;else t.author.specSha256='old';}).includes(stale));
});
test('esito distinto resta visibile senza apply',()=>assert.match(render(({t})=>{delete t.fasi.apply;t.esito.errore='review corrente fallita';}),/review corrente fallita/));
test('latest failed recovery checkpoint remains the current report cause', () => {
  const report = render(({t}) => {
    t.fasi.apply.at = '2026-10-31T10:00:00Z';
    t.fasi.recovery = {exit:7, at:'2026-10-31T11:00:00Z'};
    t.esito.errore = 'recovery fallita (exit 7): consultare recovery.log';
  });
  assert.match(report, /recovery fallita \(exit 7\)/);
  assert.ok(!report.includes(stale));
});
for (const stamp of ['2026-10-31T09:00:00Z', 'invalid']) test(`older or unproved recovery ${stamp} does not displace current bound apply`, () => {
  const report = render(({t}) => {
    t.fasi.apply.at = '2026-10-31T10:00:00Z';
    t.fasi.recovery = {exit:7, at:stamp};
  });
  assert.ok(report.includes(current));
  assert.doesNotMatch(report, /recovery fallita \(exit 7\)/);
});

test('consumer notifyReview reale: nessun reinvio o riconciliazione ricevute sent',async()=>{
  const state={key:'existing',messages:{channel:{channel:'channel',status:'sent',ts:'original'},dm:{channel:'dm',status:'sent',ts:'original-dm'}}};
  const calls=[];
  const slack={scrivi:()=>{calls.push('send');throw Error('vietato');},riconcilia:()=>{calls.push('read');throw Error('vietato');},canWrite:()=>true};
  const result=await notifyReview({slack,state,save:()=>{},corpo:'Fixture: la consegna è da controllare.',recipient:{persona:{id:'person',dmChannelId:'dm'}},key:'existing',canale:'channel',now:()=> 'fixture-time'});
  assert.equal(result.status,'sent');assert.deepEqual(calls,[]);assert.equal(state.messages.channel.ts,'original');assert.equal(state.messages.dm.ts,'original-dm');
});
