import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {SEMANTIC_REVIEW_VERSION} from '../src/run/semantic-review.mjs';

// The client lock (scripts/lock.sh) needs flock(1) and /proc: Linux only, like the hosts the engine runs on.
const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) and /proc: the client lock runs on Linux only';
const project = new URL('../', import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const transport = `
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {eseguiScrittura} from './scrittura.mjs';
export const ROOT=resolve(fileURLToPath(new URL('../../',import.meta.url))),CLIENT='fixture',LOCATION='FIXTURELOCATION0001',COMPANY='company',USER='actor',ARTIFACTS=join(ROOT,'artifacts',CLIENT),SESSION_FILE=join(ROOT,'.ghl-session.json'),PIT=undefined,ACTOR_EMAIL='service@example.test',ACTOR_ROLE='admin';
export const hasSession=()=>true;
export const isMain=url=>resolve(fileURLToPath(url))===resolve(process.argv[1]??'');
const statePath=join(ROOT,'server.json');
const ok=data=>({ok:true,status:200,data});
export async function ghl(method,path,options={}) {
 const s=JSON.parse(readFileSync(statePath,'utf8')), url=new URL(path,'https://offline.invalid'),p=url.pathname;
 appendFileSync(join(ROOT,'requests.jsonl'),JSON.stringify({method,path:p,body:options.body})+'\\n');
 const save=()=>writeFileSync(statePath,JSON.stringify(s));
 if(p.endsWith('/auto-save/settings')) return ok({isActive:true});
 if(p==='/locations/'+LOCATION) return ok({location:{id:LOCATION,settings:{allowDuplicateOpportunity:true}}});
 if(p==='/locations/'+LOCATION+'/tags'){
  if(method==='POST'){const tag={id:'tag-'+(s.tags.length+1),name:options.body.name};s.tags.push(tag);save();return ok({tag});}
  return ok({tags:s.tags});
 }
 if(url.searchParams.has('workflowId')&&p.endsWith('/trigger')) return ok({triggers:s.triggers[url.searchParams.get('workflowId')]??[]});
 if(p.includes('/list')) return {hasMore:false,rows:s.workflows.filter(w=>!w.deleted&&!w.nascondi&&w.name&&(w.parentId??'root')===(url.searchParams.get('parentId')??'root')).map(w=>({id:w.id,name:w.name,type:w.type,status:w.status,parentId:w.parentId}))};
 if(p.endsWith('/trigger')&&method==='POST'){const t={...options.body,workflow_id:options.body.workflowId,deleted:false,id:'trigger-'+(++s.seq)};(s.triggers[t.workflowId]??=[]).push(t);save();return {id:t.id};}
 const id=p.split('/')[3]??p.split('/')[2],w=s.workflows.find(w=>w.id===id);
 if(method==='POST'&&p==='/workflow/'+LOCATION){const id='wf'+String(++s.seq).padStart(8,'0');s.workflows.push({id,...options.body,version:0,workflowData:{templates:[]}});s.triggers[id]=[];save();return {id};}
 if(p.endsWith('/auto-save')){assertWorkflow(w,p);if(options.body.version!==w.version)throw Error('stale autosave');w.version++;save();return ok({});}
 if(p.endsWith('/commit-auto-save')){assertWorkflow(w,p);return ok({msg:'Workflow committed successfully'});}
 if(p.endsWith('/validate-workflows')){
  if(process.env.GHL_TEST_RIGA_ASSENTE==='1'){w.nascondi=true;w.status='published';save();}
  return ok({valid:true});
 }
 if(w&&method==='GET') return structuredClone(w);
 if(w&&method==='PUT'){if(options.body.version!==w.version)throw Error('stale workflow version');Object.assign(w,options.body);w.version++;save();return {};}
 if(w&&method==='DELETE'){w.deleted=true;save();return ok({});}
 throw Error('Unexpected offline request '+method+' '+p);
}
function assertWorkflow(w,path){if(!w)throw Error('Missing workflow '+path);}
export const pit=ghl;
export const muta=r=>eseguiScrittura(r,{leggiIdentita:async()=>{},chiama:ghl,location:LOCATION,scrivi:body=>ghl(r.metodo,r.path,{body,raw:r.raw,beforeWrite:r.beforeWrite})});
export const pitOk=async(method,path,options)=>{const r=await pit(method,path,options);if(!r.ok)throw Error('offline HTTP error');return r.data;};
`;
function fixture(t,{dependent=false,coupled=false,wrongBinding=false,reserve=false,baseline=process.env.BASELINE_SEMANTIC_CLI==='1'}={}) {
 const root=mkdtempSync(join(tmpdir(),'semantic-cli-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const path of ['src','knowledge'])cpSync(new URL(path,project),join(root,path),{recursive:true});
 const put=(path,value)=>{mkdirSync(dirname(join(root,path)),{recursive:true});writeFileSync(join(root,path),value);};
 for(const path of ['scripts/lock.sh']){mkdirSync(dirname(join(root,path)),{recursive:true});cpSync(new URL(path,project),join(root,path));}
 const source=Array.from({length:250},(_,i)=>i===238?'Proposta al partner traslochi.':i===244?'Dopo 20 minuti senza risposta, contatta tutti i partner.':i===249?'Autoscale: registra una nota indipendente.':'').join('\n');
 const workflows=[{name:'Autoscale',source_section:'riga 250',trigger:{kind:'manual'},steps:[{type:'add_notes',body:'Richiesta autoscala'}]},{name:'Traslochi',source_section:'righe 239-245',trigger:{kind:'manual'},steps:[{type:'add_notes',body:'Bozza traslochi incompleta'}]}];
 if(dependent)workflows[0].steps=[{type:'add_to_workflow',workflow:'Traslochi'}];
 if(coupled){const stage={pipeline:'Gestione Lead Commerciali',stage:'Offerta inviata'};workflows[0].trigger={kind:'pipeline_stage_entered',...stage};workflows[1].steps.push({type:'update_opportunity',...stage});}
 const spec={client:'Fixture',run:'SEMCLI',source_doc:'client-docs/fixture/documento-operativo.md',source_sha256:hash(source),setup:{tags:['asset-approved','asset-blocked']},workflows,
  authoring_progress:{version:1,complete:true,items:[{id:'autoscale',kind:'requirement',refs:['/workflows/0']},{id:'traslochi',kind:'requirement',refs:['/workflows/1']}]}};
 if(reserve){spec.askai_reserve=[{name:'Riserva bloccata',source_section:'riga 245',reason:'Capacita non governata',prompt:'Costruisci la sequenza richiesta dalla fonte.'}];spec.authoring_progress.items[1].refs.push('/askai_reserve/0');}
 put('specs/fixture.json',JSON.stringify(spec));put(spec.source_doc,source);
 const binding={client:'fixture',run:spec.run,locationId:wrongBinding?'foreign-location':'FIXTURELOCATION0001'};
 const review={version:SEMANTIC_REVIEW_VERSION,specSha256:hash(JSON.stringify(spec)),sourceSha256:spec.source_sha256,binding,globalIssues:[],requirements:[{id:'autoscale',sourceLines:[250,250],decision:'approved',reason:'Indipendente'},{id:'traslochi',sourceLines:[239,245],decision:'blocked',reason:'Sequenza partner mancante'}]};
 const dir=join(root,'artifacts/fixture'),reviewPath=join(dir,'semantic-review.fixture.json');
 put('artifacts/fixture/semantic-review.fixture.json',JSON.stringify(review));
 put('artifacts/fixture/turno.json',JSON.stringify({slug:'fixture',run:spec.run,intake:{locationId:'FIXTURELOCATION0001',markdownSha256:spec.source_sha256},authoringPacket:{semanticPolicy:'groups-v2'},author:{status:'approved',specSha256:review.specSha256,reviewPath,semanticPolicy:'groups-v2',semanticReviewSha256:hash(JSON.stringify(review))}}));
 const inv=JSON.parse(readFileSync(new URL('tests/fixtures/inventory.json',project)));inv.location.name='Fixture';inv.location.companyId='company';inv.tags=[];inv.workflowsPublic=[];
 // Il client finto non crea campi: la location ha già gli UTM standard anche sull'opportunità.
 inv.customFields.push(...['Source','Medium','Campaign','Term','Content'].map(n=>({id:'opp-utm-'+n,name:'UTM '+n,dataType:'TEXT',model:'opportunity'})));
 put('artifacts/fixture/discovery/inventory.json',JSON.stringify(inv));
 put('server.json',JSON.stringify({seq:0,tags:[],workflows:[],triggers:{}}));
 put('locations.allow.json',JSON.stringify({'FIXTURELOCATION0001':{client:'Fixture',allowWrite:true,laneAskAi:true}}));
 put('.ghl-session.json','{}');put('src/ghl/client.mjs',transport);
 put('deny-network.mjs',"globalThis.fetch=()=>{throw Error('NETWORK_FORBIDDEN');};");
 put('src/ghl/discover.mjs',`import {readFileSync,writeFileSync} from 'node:fs';import {ROOT,ARTIFACTS} from './client.mjs';export async function inventory(){const inv=JSON.parse(readFileSync(ARTIFACTS+'/discovery/inventory.json'));const s=JSON.parse(readFileSync(ROOT+'/server.json'));inv.tags=s.tags;inv.workflowsPublic=s.workflows.filter(w=>w.name&&!w.deleted).map(w=>({id:w.id,name:w.name,status:w.status}));writeFileSync(ARTIFACTS+'/discovery/inventory.json',JSON.stringify(inv));return inv;}await inventory();`);
 put('scripts/preflight-identity.mjs',`import {writeFileSync} from 'node:fs';writeFileSync('artifacts/fixture/identity.run-SEMCLI.json',JSON.stringify({status:'PASS',client:'fixture',locationId:'FIXTURELOCATION0001',manifestId:process.env.GHL_MANIFEST_ID,companyId:'company',actorId:'actor'}));`);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GHL_')&&!['GIT_DIR','GIT_INDEX_FILE','GIT_WORK_TREE'].includes(k)));
 Object.assign(env,{GHL_CLIENT:'fixture',GHL_LOCATION_ID:'FIXTURELOCATION0001',GHL_COMPANY_ID:'company',GHL_USER_ID:'actor',GHL_FROM_NAME:'Fixture',GHL_FROM_EMAIL:'fixture@example.test'});
 if(baseline)for(const path of ['src/run/implement.mjs','src/run/run.mjs','src/run/askai-reserve.mjs']){
  const r=spawnSync('git',['show','f2c4f45:'+path],{cwd:new URL('.',project),encoding:'utf8'});assert.equal(r.status,0,r.stderr);put(path,r.stdout);
 }
 const run=(...extra)=>spawnSync(process.execPath,['--import','./deny-network.mjs','src/run/implement.mjs','--spec','specs/fixture.json','--apply',...extra],{cwd:root,env,encoding:'utf8',timeout:20000});
 const requests=()=>existsSync(join(root,'requests.jsonl'))?readFileSync(join(root,'requests.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 return{root,dir,spec,review,env,run,requests,server:()=>read(join(root,'server.json'))};
}
test('ordinary implement writes and rereads only the independent workflow and the whole setup (offline synthetic source)',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t),r=f.run();assert.ok([0,1,3].includes(r.status),r.stdout+r.stderr);
 assert.deepEqual(f.server().tags.map(x=>x.name),['asset-approved','asset-blocked'],r.stdout+r.stderr);
 const workflows=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.equal(workflows.length,1,r.stdout+r.stderr);assert.equal(typeof workflows[0].name,'string',r.stdout+r.stderr+JSON.stringify(f.requests()));assert.match(workflows[0].name,/Autoscale$/);
 assert.ok(f.requests().some(x=>x.method==='POST'&&x.path.endsWith('/validate-workflows')),r.stdout+r.stderr);
 assert.equal(f.requests().some(x=>x.body?.name?.endsWith('Traslochi')),false);
 const delivery=join(f.dir,'delivery.run-SEMCLI.md');assert.ok(existsSync(delivery),r.stdout+r.stderr);assert.match(readFileSync(delivery,'utf8'),/consegna parziale|in attesa|da sistemare/i);
 const plan=read(join(f.dir,'plan.run-SEMCLI.json'));assert.equal(plan.workflowResults.find(x=>x.name.endsWith('Traslochi')).applicable,false);
 assert.deepEqual(plan.workflowLayout?.workflows?.map(x=>x.logicalName)??read(join(f.dir,'run-manifest.run-SEMCLI.json')).workflowLayout.workflows.map(x=>x.logicalName),['Autoscale','Traslochi']);
});
test('delivery lists an approved workflow whose entry stage only a blocked workflow emits',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t,{coupled:true}),r=f.run();
 assert.equal(f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow').length,1,r.stdout+r.stderr);
 const delivery=join(f.dir,'delivery.run-SEMCLI.md');assert.ok(existsSync(delivery),r.stdout+r.stderr);
 assert.match(readFileSync(delivery,'utf8'),/Autoscale parte, ma la fase Gestione Lead Commerciali > Offerta inviata la emette un workflow non consegnato \(Traslochi\)/);
 assert.match(readFileSync(delivery,'utf8'),/Rilievo semantico \(requisito bloccato dalla review\)/);
});
test('dependency closure prevents all workflow shells or writes',t=>{
 const f=fixture(t,{dependent:true}),r=f.run();
 assert.equal(f.server().workflows.length,0,r.stdout+r.stderr);
 assert.equal(f.server().tags.length,0,r.stdout+r.stderr);
 assert.equal(f.requests().some(x=>x.method!=='GET'),false,r.stdout+r.stderr);
});
test('wrong semantic client/location binding prevents any remote mutation',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t,{wrongBinding:true}),r=f.run();assert.notEqual(r.status,0);
 assert.equal(f.requests().some(x=>x.method!=='GET'),false,r.stdout+r.stderr);
 assert.match(r.stderr+r.stdout,/binding|location/);
});
test('blocked reserve never starts a generation or writes prompt inventory',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t,{reserve:true}),r=f.run();
 assert.equal(existsSync(join(f.dir,'askai-reserve.run-SEMCLI.json')),false,r.stdout+r.stderr);
 assert.equal(f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow').length,1,r.stdout+r.stderr);
});
test('recovery does not resurrect a blocked workflow even with an old successful owned receipt',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t),first=f.run();assert.equal(f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow').length,1,first.stdout+first.stderr);
 const script=`
 import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';
 import {loadSemanticExecution} from './src/run/semantic-scope.mjs';import {planRecovery} from './src/run/recovery.mjs';import {snapshot} from './src/ghl/wf.mjs';
 const root=process.cwd(),dir=root+'/artifacts/fixture',read=p=>JSON.parse(readFileSync(p));
 const spec=read(root+'/specs/fixture.json'),manifest=read(dir+'/run-manifest.run-SEMCLI.json'),applied=read(dir+'/applied.run-SEMCLI.json');
 const missing=manifest.workflowLayout.workflows.find(w=>w.logicalName==='Traslochi').finalName;
 const state=read(root+'/server.json');state.workflows.push({id:'oldblocked01',name:missing,type:'workflow',status:'draft',version:1,workflowData:{templates:[]}});state.triggers.oldblocked01=[];writeFileSync(root+'/server.json',JSON.stringify(state));
 const live=state.workflows.filter(w=>w.type==='workflow'&&!w.deleted).map(w=>({id:w.id,name:w.name,status:w.status}));
 const liveSnapshots={};for(const row of live)liveSnapshots[row.id]=await snapshot(row.id,row.status);
 const previous=[...applied.filter(w=>w.name!==missing),{name:missing,id:'oldblocked01',ok:true,nostro:true,...liveSnapshots.oldblocked01}];
 const scope=loadSemanticExecution({root,artifactsDir:dir,spec,specPath:root+'/specs/fixture.json',client:'fixture',locationId:'FIXTURELOCATION0001'});
 const plan=planRecovery({spec,manifest,applied:previous,live,liveSnapshots,semanticExecution:scope});
 assert.equal(plan.decisions.find(row=>row.name===missing).action,'repair_spec');
 assert.equal(plan.decisions.find(row=>row.name===missing).errorCode,'semantic_blocked');
 assert.equal(plan.selected.includes(missing),false);
 assert.equal(plan.decisions.find(row=>row.name.endsWith('Autoscale')).action,'reuse');
 `;
 const before=f.requests().filter(r=>r.method!=='GET').length;
 const result=spawnSync(process.execPath,['--import','./deny-network.mjs','--input-type=module','-e',script],{cwd:f.root,env:f.env,encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.equal(f.requests().filter(r=>r.method!=='GET').length,before);
});
test('ordinary rerun keeps admitted workflow identity and frozen names without duplicating blocked work',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t);const first=f.run();
 const before=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.equal(before.length,1,first.stdout+first.stderr);
 const layout=read(join(f.dir,'run-manifest.run-SEMCLI.json')).workflowLayout;
 const second=f.run();const after=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.deepEqual(after.map(w=>({id:w.id,name:w.name})),before.map(w=>({id:w.id,name:w.name})),second.stdout+second.stderr);
 assert.deepEqual(read(join(f.dir,'run-manifest.run-SEMCLI.json')).workflowLayout,layout);
 assert.equal(f.requests().filter(r=>r.method==='POST'&&r.path==='/workflow/FIXTURELOCATION0001'&&r.body?.type==='workflow').length,1);
});
test('changing review decisions for the same spec invalidates admission before any mutation',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t);f.review.requirements[1].decision='approved';
 writeFileSync(join(f.dir,'semantic-review.fixture.json'),JSON.stringify(f.review));
 const result=f.run();assert.notEqual(result.status,0);
 assert.equal(f.requests().filter(r=>r.method!=='GET').length,0,result.stdout+result.stderr);
 assert.match(result.stdout+result.stderr,/review|semantica/);
});

test('append revision admits an omitted workflow without rewriting the verified independent workflow',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t);
 const install=()=>{
  const bytes=JSON.stringify(f.spec);writeFileSync(join(f.root,'specs/fixture.json'),bytes);f.review.specSha256=hash(bytes);
  const reviewBytes=JSON.stringify(f.review);writeFileSync(join(f.dir,'semantic-review.fixture.json'),reviewBytes);
  const state=read(join(f.dir,'turno.json'));Object.assign(state.author,{status:'approved',specSha256:hash(bytes),semanticPolicy:'groups-v2',semanticReviewSha256:hash(reviewBytes)});
  writeFileSync(join(f.dir,'turno.json'),JSON.stringify(state));
 };
 const omitted=f.spec.workflows.pop();f.spec.authoring_progress.items[1].refs=[];install();
 const sourceBefore=readFileSync(join(f.root,f.spec.source_doc));
 const first=f.run(),firstLive=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.equal(firstLive.length,1,first.stdout+first.stderr);const verified={id:firstLive[0].id,name:firstLive[0].name};
 const previous='artifacts/fixture/spec-before-append.json',previousBytes=readFileSync(join(f.root,'specs/fixture.json'));
 writeFileSync(join(f.root,previous),previousBytes);
 const originalWorkflow=JSON.stringify(f.spec.workflows[0]);
 f.spec.workflows.push({...omitted,steps:[{type:'add_notes',body:'Parte traslochi aggiunta nella revisione controllata'}]});
 f.spec.authoring_progress.items[1].refs=['/workflows/1'];
 f.review.requirements[1].decision='approved';f.review.requirements[1].reason='Nuova parte rendicontata';install();
 const cutoff=f.requests().length,second=f.run('--previous-spec',previous),after=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.equal(after.length,2,second.stdout+second.stderr);
 assert.deepEqual(after.filter(w=>w.id===verified.id).map(w=>({id:w.id,name:w.name})),[verified],second.stdout+second.stderr);
 const secondRequests=f.requests().slice(cutoff);
 assert.equal(secondRequests.some(r=>r.method!=='GET'&&r.path.includes('/'+verified.id)),false,JSON.stringify(secondRequests));
 const added=after.find(w=>w.id!==verified.id);assert.match(added.name,/Traslochi$/);
 assert.ok(secondRequests.some(r=>r.method==='POST'&&r.path.endsWith('/'+added.id+'/validate-workflows')),second.stdout+second.stderr);
 assert.equal(JSON.stringify(f.spec.workflows[0]),originalWorkflow);
 const manifest=read(join(f.dir,'run-manifest.run-SEMCLI.json'));
 assert.ok(manifest.specRevision?.archiveRoot,second.stdout+second.stderr);
 assert.equal(manifest.specRevision.previousSpecSha256,hash(previousBytes));
 const archive=join(f.root,manifest.specRevision.archiveRoot);
 assert.ok(existsSync(join(archive,'original-manifest.json')));
 assert.ok(existsSync(join(archive,'artifacts/fixture/plan.run-SEMCLI.json')));
 assert.equal(hash(readFileSync(join(archive,'specs/fixture.json'))),hash(previousBytes));
 assert.deepEqual(readFileSync(join(f.root,f.spec.source_doc)),sourceBefore);
 assert.equal(manifest.sourceSha256,hash(sourceBefore));
 assert.equal(manifest.client,'fixture');assert.equal(manifest.locationId,'FIXTURELOCATION0001');
});

test('direct recover-identities cannot reserve a semantically blocked workflow before compilation',{ skip: SOLO_LINUX },t=>{
 const f=fixture(t),first=f.run();const before=f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow');
 assert.equal(before.length,1,first.stdout+first.stderr);
 const manifest=read(join(f.dir,'run-manifest.run-SEMCLI.json'));
 const blocked=manifest.workflowLayout.workflows.find(w=>w.logicalName==='Traslochi').finalName;
 const cutoff=f.requests().length;
 const recovery=spawnSync(process.execPath,['--import','./deny-network.mjs','src/run/run.mjs','--spec','specs/fixture.json','--apply','--recover-identities','--only-workflow',blocked],{cwd:f.root,env:f.env,encoding:'utf8',timeout:20000});
 assert.notEqual(recovery.status,0,'Blocked selection must be refused');
 const mutations=f.requests().slice(cutoff).filter(r=>r.method!=='GET');
 assert.deepEqual(mutations,[],recovery.stdout+recovery.stderr+JSON.stringify(mutations));
 assert.deepEqual(f.server().workflows.filter(w=>!w.deleted&&w.type==='workflow').map(w=>({id:w.id,name:w.name})),before.map(w=>({id:w.id,name:w.name})));
});

test('la lista finale senza la riga non prova il draft',{ skip: SOLO_LINUX }, t => {
  const f = fixture(t, { coupled: true });
  f.env.GHL_TEST_RIGA_ASSENTE = '1';
  const result = f.run();
  const row = read(join(f.dir, 'applied.run-SEMCLI.json')).find(w => w.id);
  assert.equal(row.statusOk, false);
  assert.equal(row.status, undefined);
  assert.equal(row.ok, false);
  assert.notEqual(result.status, 0);
  const delivery = join(f.dir, 'delivery.run-SEMCLI.md');
  if (existsSync(delivery)) assert.doesNotMatch(readFileSync(delivery, 'utf8'), /Tutto in draft/);
});
