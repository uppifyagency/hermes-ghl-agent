import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const project=fileURLToPath(new URL('../',import.meta.url));
function fixture(t, { reserve = false } = {}) {
  const root=mkdtempSync(join(tmpdir(),'ghl-implement-chain-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  for(const folder of ['src','knowledge'])cpSync(join(project,folder),join(root,folder),{recursive:true});
  for(const folder of ['scripts','specs','client-docs/fixture','artifacts/fixture/discovery'])mkdirSync(join(root,folder),{recursive:true});
  cpSync(join(project,'scripts/lock.sh'),join(root,'scripts/lock.sh'));
  const inv=JSON.parse(readFileSync(join(project,'tests/fixtures/inventory.json')));
  const source='# Fixture\nAggiungi una nota.\n';
  writeFileSync(join(root,'client-docs/fixture/documento-operativo.md'),source);
  const spec={client:'Fixture',run:'B4',source_doc:'client-docs/fixture/documento-operativo.md',
    source_sha256:createHash('sha256').update(source).digest('hex'),setup:{},workflows:[{name:'Nota',
      trigger:{kind:'contact_created'},steps:[{type:'add_notes',name:'Nota',body:'Test'}]}]};
  if (reserve) spec.askai_reserve=[{name:'Voce non governata',source_section:'riga 1',reason:'capability non governata',prompt:'Costruisci il workflow richiesto dalla fonte.'}];
  writeFileSync(join(root,'specs/fixture.json'),JSON.stringify(spec));
  writeFileSync(join(root,'locations.allow.json'),JSON.stringify({[inv.location.id]:{client:'Fixture',allowWrite:true,laneAskAi:true}}));
  writeFileSync(join(root,'.ghl-session.json'),'{}');
  writeFileSync(join(root,'artifacts/fixture/discovery/inventory.json'),JSON.stringify(inv));
  const prefix="import {appendFileSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {ROOT,ARTIFACTS,CLIENT,LOCATION} from '../ghl/client.mjs';import {recordPhase} from '../run/manifest.mjs';";
  const mark=phase=>"appendFileSync(join(ROOT,'calls.log'),'"+phase+"\\n');";
  writeFileSync(join(root,'scripts/preflight-identity.mjs'),
    "import {writeFileSync,appendFileSync} from 'node:fs';const root=process.cwd();appendFileSync(root+'/calls.log','identity\\n');writeFileSync(root+'/artifacts/fixture/identity.run-B4.json',JSON.stringify({status:'PASS',client:'fixture',locationId:process.env.GHL_LOCATION_ID,manifestId:process.env.GHL_MANIFEST_ID,companyId:'company',actorId:'actor'}));");
  writeFileSync(join(root,'src/ghl/discover.mjs'),"import {appendFileSync,readFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';"+
    "const log=(x)=>appendFileSync(new URL('../../calls.log',import.meta.url),x+'\\n');"+
    "if(fileURLToPath(import.meta.url)===process.argv[1]||process.argv[1].endsWith('src/ghl/discover.mjs')){log('discovery');appendFileSync(new URL('../../argv.log',import.meta.url),'discovery '+process.argv.slice(2).join(' ')+'\\n');}"+
    "export async function inventory(){log('inventario-riletto');return JSON.parse(readFileSync(new URL('../../artifacts/fixture/discovery/inventory.json',import.meta.url),'utf8'));}");
  writeFileSync(join(root,'src/setup/setup.mjs'),prefix+ "export async function runSetupCli(_spec,_path,opzioni={}){"+mark('setup')+
    "if(opzioni.standardVendite!==true)throw Error('Manca lo standard vendite');"+
    "writeFileSync(join(ROOT,'setup-inventario.json'),JSON.stringify(opzioni.inventario??null));"+
    "const file=join(ARTIFACTS,'setup.run-B4.json');writeFileSync(file,'{}');recordPhase({root:ROOT,manifestFilePath:join(ARTIFACTS,'run-manifest.run-B4.json'),phase:'setup',artifactFile:file,status:'passed'});"+
    "return {created:process.env.FIXTURE_SETUP_CREA?{pipelines:[],stages:[],tags:['nuovo'],fields:[],lostReasons:[],calendars:[],forms:[],customValues:[],failed:[]}:null};}");
  writeFileSync(join(root,'src/run/run.mjs'),prefix+mark('api')+"appendFileSync(join(ROOT,'argv.log'),'api '+process.argv.slice(2).join(' ')+'\\n');"+
    "for(const phase of ['plan','apply']){const file=join(ARTIFACTS,(phase==='apply'?'applied':'plan')+'.run-B4.json');writeFileSync(file,'{}');recordPhase({root:ROOT,manifestFilePath:join(ARTIFACTS,'run-manifest.run-B4.json'),phase,artifactFile:file,status:'passed'});}process.exitCode=Number(process.env.FIXTURE_API_EXIT||0);");
  writeFileSync(join(root,'src/run/review.mjs'),prefix+mark('review')+
    "const file=join(ARTIFACTS,'review.run-B4.json');writeFileSync(file,'{}');recordPhase({root:ROOT,manifestFilePath:join(ARTIFACTS,'run-manifest.run-B4.json'),phase:'review',artifactFile:file,status:'passed'});process.exitCode=Number(process.env.FIXTURE_REVIEW_EXIT||0);");
  mkdirSync(join(root,'bin'),{recursive:true});
  writeFileSync(join(root,'bin/ghl.mjs'),"import {appendFileSync} from 'node:fs';appendFileSync(process.cwd()+'/calls.log','reserve:'+process.argv.slice(2).join(' ')+'\\n');");
  writeFileSync(join(root,'scripts/prova-visuale.mjs'),"import {appendFileSync} from 'node:fs';appendFileSync(process.cwd()+'/calls.log','ui\\n');");
  writeFileSync(join(root,'src/run/deliver.mjs'),"import {appendFileSync} from 'node:fs';appendFileSync(process.cwd()+'/calls.log','delivery\\n');");
  writeFileSync(join(root,'deny-network.mjs'),"globalThis.fetch=()=>{throw Error('NETWORK_FORBIDDEN');};");
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GHL_')));
  Object.assign(env,{GHL_CLIENT:'fixture',GHL_LOCATION_ID:inv.location.id,GHL_COMPANY_ID:'company',GHL_USER_ID:'actor'});
  const run=args=>spawnSync(process.execPath,['--import','./deny-network.mjs','src/run/implement.mjs','--spec','specs/fixture.json',...args],{cwd:root,env,encoding:'utf8'});
  return {root,spec,env,run};
}
const calls=f=>readFileSync(join(f.root,'calls.log'),'utf8').trim().split('\n');
test('implement --apply: dopo la review viene la consegna, senza visita UI', { skip: SOLO_LINUX },t=>{
  const f=fixture(t),r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/implementazione completa e verificata/);
  const dashboard=JSON.parse(readFileSync(join(f.root,'artifacts/fixture/dashboard.run-B4.json')));
  assert.equal(dashboard.location,f.env.GHL_LOCATION_ID);
  const kpi=JSON.parse(readFileSync(join(f.root,'artifacts/fixture/kpi.run-B4.json')));
  assert.deepEqual([kpi.esito,dashboard.esito],['fallito','non creata']); // rete vietata nella fixture, nessuna falsa conferma
  assert.deepEqual(calls(f),['discovery','identity','setup','api','review','delivery']);
  assert.equal(existsSync(join(f.root,'.locks/clienti/fixture.d/implement.pid')),false);
});
test('metadata sospesa dopo apply riuscito conserva la prova advisory e raggiunge review e delivery', { skip: SOLO_LINUX },t=>{
  const f=fixture(t),file=join(f.root,'artifacts/fixture/discovery/inventory.json');
  const inv=JSON.parse(readFileSync(file,'utf8'));
  inv.location={...inv.location,activeStatusDetails:{isActive:false,reason:'stripe subscription webhook'},suspendedInfo:{paused:true}};
  writeFileSync(file,JSON.stringify(inv));
  const r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(calls(f),['discovery','identity','setup','api','review','delivery']);
  const access=JSON.parse(readFileSync(join(f.root,'artifacts/fixture/recovery-access.json'),'utf8'));
  assert.deepEqual([access.client,access.locationId,access.state,access.evidence],['fixture',inv.location.id,'blocked','ACCOUNT_SUSPENDED']);
});
test('--publish su un account sospeso si ferma prima di ogni lettura o scrittura GHL', { skip: SOLO_LINUX },t=>{
  const f=fixture(t),file=join(f.root,'artifacts/fixture/discovery/inventory.json');
  const inv=JSON.parse(readFileSync(file,'utf8'));
  inv.location={...inv.location,activeStatusDetails:{isActive:false},suspendedInfo:{paused:true}};
  writeFileSync(file,JSON.stringify(inv));
  const r=f.run(['--apply','--publish']);
  assert.equal(r.status,2,r.stdout+r.stderr);
  assert.match(r.stderr,/--publish rifiutato/);
  assert.equal(existsSync(join(f.root,'calls.log')),false,'no identity, discovery, setup or api step ran');
});
test('un account sano non lascia nessun blocco d\'accesso', { skip: SOLO_LINUX },t=>{
  const f=fixture(t),r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(existsSync(join(f.root,'artifacts/fixture/recovery-access.json')),false);
});
test('una review rossa ferma la catena prima della consegna', { skip: SOLO_LINUX },t=>{
  const f=fixture(t);f.env.FIXTURE_REVIEW_EXIT='1';
  const r=f.run(['--apply']);
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stderr,/la review non passa/);
  assert.deepEqual(calls(f),['discovery','identity','setup','api','review']);
});
test('una review parziale prosegue verso la consegna, che dira\' partial', { skip: SOLO_LINUX },t=>{
  const f=fixture(t);f.env.FIXTURE_REVIEW_EXIT='3';
  const r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(calls(f).slice(-2),['review','delivery']);
});

test('la riserva resta manuale anche se la review boccia un workflow saltato', { skip: SOLO_LINUX },t=>{
  const f=fixture(t,{reserve:true}); f.env.FIXTURE_API_EXIT='3'; f.env.FIXTURE_REVIEW_EXIT='1';
  const r=f.run(['--apply']);
  assert.equal(r.status,1,r.stdout+r.stderr);
  const entries=calls(f);
  assert.ok(entries.includes('review'));
  assert.ok(!entries.some(x=>x.startsWith('reserve:')), entries.join('\n'));
  assert.match(r.stdout+r.stderr,/Ask AI UI is not shipped/);
});

const argv=f=>readFileSync(join(f.root,'argv.log'),'utf8').trim().split('\n');
test('implement legge l inventario una volta: discovery senza forme, setup e piano dall inventario letto', { skip: SOLO_LINUX },t=>{
  const f=fixture(t),r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const [discovery,api]=argv(f);
  assert.match(discovery,/^discovery .*--solo-inventario/);
  const letto=createHash('sha256').update(readFileSync(join(f.root,'artifacts/fixture/discovery/inventory.json'))).digest('hex');
  assert.match(api,new RegExp(`^api .*--inventario-letto ${letto}( |$)`));
  assert.deepEqual(JSON.parse(readFileSync(join(f.root,'setup-inventario.json'),'utf8')),
    JSON.parse(readFileSync(join(f.root,'artifacts/fixture/discovery/inventory.json'),'utf8')));
  assert.ok(!calls(f).includes('inventario-riletto'), calls(f).join(','));
});
test('un setup che crea qualcosa rilegge l inventario una volta, prima del piano', { skip: SOLO_LINUX },t=>{
  const f=fixture(t);f.env.FIXTURE_SETUP_CREA='1';
  const r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(calls(f).slice(0,6),['discovery','identity','setup','inventario-riletto','api','review']);
});


test('implement ripristina il contesto della riserva senza nome prima della discovery', {skip:SOLO_LINUX},t=>{
 const f=fixture(t);
 assert.equal(f.run(['--apply']).status,0);
 const manifestPath=join(f.root,'artifacts/fixture/run-manifest.run-B4.json');
 const interrupted=JSON.parse(readFileSync(manifestPath));
 interrupted.phases.review={status:'not_run',evidence:{present:false}};
 writeFileSync(manifestPath,JSON.stringify(interrupted));
 const file=join(f.root,'src/ghl/discover.mjs');
 const gate="const saved=JSON.parse(readFileSync(new URL('../../artifacts/fixture/run-manifest.run-B4.json',import.meta.url)));if(process.env.RUN!==saved.run||process.env.GHL_SPEC_SHA256!==saved.specSha256||process.env.GHL_MANIFEST_ID!==saved.manifestId)throw Error('owned unnamed shell: discovery context missing');\n";
 writeFileSync(file,gate+readFileSync(file,'utf8'));
 const result=f.run(['--apply']);
 assert.equal(result.status,0,result.stdout+result.stderr);
 assert.match(result.stdout,/implementazione completa e verificata/);
});

test('metadata GET advisory lascia la riserva pendente e la review API eseguibile', { skip: SOLO_LINUX },t=>{
  const f=fixture(t,{reserve:true}),file=join(f.root,'artifacts/fixture/discovery/inventory.json');
  const inv=JSON.parse(readFileSync(file)); inv.location.suspendedInfo={paused:true};
  writeFileSync(file,JSON.stringify(inv));
  const r=f.run(['--apply']);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const entries=calls(f);
  assert.deepEqual(entries,['discovery','identity','setup','api','review','delivery']);
  const reserve=JSON.parse(readFileSync(join(f.root,'artifacts/fixture/askai-reserve.run-B4.json')));
  assert.equal(reserve.status,'pending');
  assert.equal(reserve.items.length,1);
  assert.ok(existsSync(join(f.root,reserve.promptsPath)));
  assert.equal(existsSync(join(f.root,'artifacts/fixture/applied.run-B4R.json')),false);
});

test('un diniego API registrato ferma implement prima di discovery o scritture', { skip: SOLO_LINUX },t=>{
  const f=fixture(t);
  const access={schemaVersion:3,artifactType:'ghl-recovery-access',client:'fixture',locationId:f.env.GHL_LOCATION_ID,
    surface:'api',state:'blocked',evidence:'HTTP_DENIED',source:'PUT /workflows/wf',httpStatus:403};
  writeFileSync(join(f.root,'artifacts/fixture/recovery-access.json'),JSON.stringify(access));
  const r=f.run(['--apply']);
  assert.notEqual(r.status,0);
  assert.equal(existsSync(join(f.root,'calls.log')),false);
});
