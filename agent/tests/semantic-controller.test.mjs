import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';import{join,dirname}from'node:path';import{createHash}from'node:crypto';
import{buildAndReview,reviewHumanSpecCorrection,humanCorrectionCandidatePath}from'../src/turno/runtime.mjs';import{AUTHOR_REFERENCE_FILES}from'../../engine/src/author/authoring.mjs';
import {loadSemanticExecution} from '../../engine/src/run/semantic-scope.mjs';
import {codiceAttesa,recoveryAction} from '../src/turno/lifecycle.mjs';
import {authorFailed} from '../src/turno/author-recovery.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const ok={code:0,timedOut:false,elapsedMs:1};

// Autore e revisore finti dietro execute: il ciclo vero di buildAndReview, preflight e review.
// La prima review blocca `firstBlocks`; la review della correzione approva i requisiti che il
// prompt le chiede di decidere, oppure si rompe come dice `correction`.
function fixture(t,{correction='fixes',firstBlocks=['bad'],changedSource=false,changedReference=false}={}) {
 const root=mkdtempSync(join(tmpdir(),'semantic-controller-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const d of ['specs','artifacts/fixture','client-docs/fixture'])mkdirSync(join(root,d),{recursive:true});
 for(const ref of AUTHOR_REFERENCE_FILES){mkdirSync(dirname(join(root,ref.path)),{recursive:true});writeFileSync(join(root,ref.path),'Technical reference '+ref.path+'\n');}
 const source='Costruisci il percorso indipendente.\nCompleta il percorso partner.';
 const sourcePath=join(root,'client-docs/fixture/documento-operativo.md');writeFileSync(sourcePath,source);
 const dir=join(root,'artifacts/fixture'),stateFile=join(dir,'turno.json'),specPath=join(root,'specs/fixture.run-R.json');
 const packet={path:join(dir,'authoring.run-R.md'),semanticPolicy:'groups-v2',completionPolicy:'source-ledger-v1',
  catalogPath:join(dir,'author-catalog.run-R.json'),source_doc:'client-docs/fixture/documento-operativo.md',source_sha256:hash(source)};
 writeFileSync(packet.path,'Source-bound packet\n'+source);writeFileSync(packet.catalogPath,'{"cases":[]}');packet.catalogSha256=hash(readFileSync(packet.catalogPath));
 const turno={slug:'fixture',cliente:'Fixture',run:'R',intake:{locationId:'fixture-location',markdownSha256:hash(source)},fasi:{},authoringPacket:packet};
 writeFileSync(stateFile,JSON.stringify(turno));
 const spec=(badRevision,badBody)=>JSON.stringify({client:'Fixture',run:'R',source_doc:packet.source_doc,source_sha256:hash(source),setup:{},
  workflows:[{name:'Good',source_section:'riga 1',trigger:{kind:'manual'},steps:[{type:'add_notes',body:'Percorso indipendente'}]},
             {name:'Bad',source_section:'riga 2',trigger:{kind:'manual'},steps:[{type:'add_notes',body:badBody}]}],
  authoring_progress:{version:1,complete:true,items:[
   {id:'good',kind:'requirement',text:'Costruisci il percorso indipendente.',source_lines:[1,1],state:'accounted',disposition:'executable',refs:['/workflows/0']},
   {id:'bad',kind:'requirement',text:'Completa il percorso partner.',source_lines:[2,2],state:'accounted',disposition:'executable',refs:['/workflows/1']},
  ],fragments:{good:{revision:'good-1',value:{}},bad:{revision:badRevision,value:{}}}}});
 const firstBytes=spec('bad-1','Percorso ancora incompleto'),correctedBytes=spec('bad-2','Percorso partner completo');
 const lines={good:[1,1],bad:[2,2]},prompts=[],reviewPaths=[];
 let writerCalls=0,reviewCalls=0;
 const execute=async(_command,args)=>{
  if(args.includes('--access-log')) {
   writerCalls++;
   writeFileSync(specPath,writerCalls===1?firstBytes:correctedBytes);
   const accessLog=args[args.indexOf('--access-log')+1];
   writeFileSync(accessLog,AUTHOR_REFERENCE_FILES.filter(ref=>ref.required).map(ref=>{
    const path=join(root,ref.path),bytes=readFileSync(path,'utf8'),total=bytes.replace(/\r?\n$/,'').split(/\r?\n/).length;
    return JSON.stringify({path,sha256:hash(bytes),offset:1,lines:total,total_lines:total});
   }).join('\n')+'\n');
   if(writerCalls===2&&changedSource)writeFileSync(sourcePath,source+'\nFonte cambiata');
   if(writerCalls===2&&changedReference)writeFileSync(join(root,AUTHOR_REFERENCE_FILES[0].path),'Changed technical contract\n');
   return writerCalls>1&&correction==='writer-fails'?{code:1,timedOut:false,elapsedMs:1}:ok;
  }
  if(args.includes('author-check'))return {...ok,output:'SPEC_OK'};
  reviewCalls++;
  const prompt=readFileSync(args[args.indexOf('--query-file')+1],'utf8');prompts.push(prompt);
  const reviewPath=prompt.match(/Scrivi esclusivamente (.*?) come JSON/)[1];reviewPaths.push(reviewPath);
  const scope=prompt.match(/decidi soltanto i requisiti (\[.*?\])/);
  if(scope&&correction==='review-timeout')return {code:null,timedOut:true,elapsedMs:1};
  if(scope&&correction==='review-invalid'){writeFileSync(reviewPath,'{"version":');return ok;}
  const ids=scope?(correction==='review-incomplete'?[]:JSON.parse(scope[1])):['good','bad'];
  const decision=id=>scope?(correction==='still-blocked'?'blocked':'approved'):firstBlocks.includes(id)?'blocked':'approved';
  writeFileSync(reviewPath,JSON.stringify({version:Number(prompt.match(/\{version:(\d+),/)[1]),specSha256:hash(readFileSync(specPath)),sourceSha256:hash(source),
   binding:{client:'fixture',run:'R',locationId:'fixture-location'},globalIssues:scope&&correction==='global'?[{reason:'La fonte descrive un altro cliente',sourceLines:[1,2]}]:[],
   requirements:ids.map(id=>({id,sourceLines:lines[id],decision:decision(id),reason:(scope?'Correzione: ':'Prima review: ')+id}))}));
  return ok;
 };
 return {root,dir,stateFile,specPath,packet,turno,firstBytes,correctedBytes,execute,prompts,reviewPaths,
  writerCalls:()=>writerCalls,reviewCalls:()=>reviewCalls};
}
const admission=(f,turno)=>loadSemanticExecution({root:f.root,artifactsDir:f.dir,spec:JSON.parse(readFileSync(f.specPath,'utf8')),specPath:f.specPath,client:'fixture',locationId:'fixture-location',turno});

test('una correzione automatica sui requisiti bloccati, poi apply con la review fusa',async t=>{
 const f=fixture(t);
 const result=await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute});
 assert.equal(f.writerCalls(),2);assert.equal(f.reviewCalls(),2);
 assert.match(f.prompts[1],/decidi soltanto i requisiti \["bad"\]/);
 assert.equal(result.author.status,'approved');assert.equal(result.semanticCorrection.status,'fused');
 assert.equal(readFileSync(f.specPath,'utf8'),f.correctedBytes);
 assert.ok(!f.reviewPaths.includes(result.author.reviewPath),'la review in vigore e il file fuso, non una delle due review del modello');
 const fused=readFileSync(result.author.reviewPath);
 assert.equal(result.author.semanticReviewSha256,hash(fused));
 assert.deepEqual(JSON.parse(fused).requirements.map(row=>[row.id,row.decision,row.reason]),[['good','approved','Prima review: good'],['bad','approved','Correzione: bad']]);
 const plan=admission(f,result);
 assert.deepEqual(plan.approved,['Good','Bad']);assert.equal(plan.partial,false);
});

test('la correzione e una sola: un requisito ancora bloccato va in consegna come residuo',async t=>{
 const f=fixture(t,{correction:'still-blocked'});
 const result=await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute});
 assert.equal(f.writerCalls(),2);assert.equal(f.reviewCalls(),2);
 assert.equal(result.author.status,'approved');assert.equal(result.semanticCorrection.status,'fused');
 const plan=admission(f,result);
 assert.deepEqual(plan.approved,['Good']);assert.deepEqual(plan.residuals.map(row=>[row.id,row.reason]),[['bad','Correzione: bad']]);
});

for(const correction of ['writer-fails','review-timeout','review-invalid','review-incomplete'])test('una correzione rotta lascia in vigore la prima review e va all apply, '+correction,async t=>{
 const f=fixture(t,{correction});
 const result=await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute});
 assert.equal(f.writerCalls(),2,'una sola sessione di correzione');
 assert.equal(result.author.status,'approved');assert.equal(result.semanticCorrection.status,'failed');
 assert.equal(readFileSync(f.specPath,'utf8'),f.firstBytes);
 assert.equal(result.author.reviewPath,f.reviewPaths[0]);assert.equal(result.author.semanticReviewSha256,hash(readFileSync(f.reviewPaths[0])));
 const plan=admission(f,result);
 assert.deepEqual(plan.approved,['Good']);assert.deepEqual(plan.blocked.map(row=>row.name),['Bad']);
 assert.equal(recoveryAction(result),'implement');assert.equal(codiceAttesa(result),null);
});

test('author_failed solo con zero workflow approvati',async t=>{
 const f=fixture(t,{firstBlocks:['good','bad']});
 await assert.rejects(buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute}),/nessun workflow semanticamente approvato/);
 const state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.equal(state.author.status,'failed');assert.equal(state.semanticCorrection,undefined);
 assert.equal(codiceAttesa(state),'author_failed');
});

for(const changed of ['source','reference'])test('la prima review non torna in vigore dopo che cambia '+changed,async t=>{
 const f=fixture(t,{correction:'review-timeout',changedSource:changed==='source',changedReference:changed==='reference'});
 await assert.rejects(buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute}));
 const state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.notEqual(state.author.status,'approved');assert.equal(state.semanticCorrection.status,'failed');
});

test('un restart a correzione interrotta ripristina la prima review senza chiamare il modello',async t=>{
 const f=fixture(t,{correction:'writer-fails'});
 let interrupted;
 const execute=async(command,args,options)=>{
  if(args.includes('--access-log')&&f.writerCalls()===1)interrupted=readFileSync(f.stateFile,'utf8');
  return f.execute(command,args,options);
 };
 await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute});
 const crashed=JSON.parse(interrupted);
 assert.equal(crashed.semanticCorrection.status,'running');assert.equal(recoveryAction(crashed),'author');
 writeFileSync(f.stateFile,interrupted);writeFileSync(f.specPath,'{interrupted candidate');
 let calls=0;
 const resumed=await buildAndReview({root:f.root,turno:crashed,packet:f.packet,execute:async()=>{calls++;throw new Error('nessun nuovo tentativo ammesso');}});
 assert.equal(calls,0);assert.equal(resumed.author.status,'approved');assert.equal(resumed.semanticCorrection.status,'failed');
 assert.equal(readFileSync(f.specPath,'utf8'),f.firstBytes);
});

// `continua` rigenera il packet (inventario nuovo) prima di ogni ripresa dell'autore: dopo un
// crash a correzione in corso il packet e' sempre diverso da quello della prima review.
async function crashDuringCorrection(t) {
 const f=fixture(t,{correction:'writer-fails'});
 f.turno.author={attempts:2,status:'failed',error:'tentativi precedenti'};
 writeFileSync(f.stateFile,JSON.stringify(f.turno));
 let interrupted;
 const execute=async(command,args,options)=>{
  if(args.includes('--access-log')&&f.writerCalls()===1)interrupted=readFileSync(f.stateFile,'utf8');
  return f.execute(command,args,options);
 };
 await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute});
 writeFileSync(f.stateFile,interrupted);
 writeFileSync(f.packet.path,'Source-bound packet\nCostruisci il percorso indipendente.\nCompleta il percorso partner.\n{"tags":[{"id":"t9","name":"nuovo-tag-del-cliente"}]}');
 return {f,crashed:JSON.parse(interrupted)};
}

test('dopo un crash in correzione e un packet rigenerato, la prima review legata a cliente, run e fonte va all apply',async t=>{
 const {f,crashed}=await crashDuringCorrection(t);
 let calls=0;
 const resumed=await buildAndReview({root:f.root,turno:crashed,packet:f.packet,execute:async()=>{calls++;throw new Error('nessun modello');}});
 assert.equal(calls,0);
 assert.equal(resumed.author.status,'approved');assert.equal(resumed.semanticCorrection.status,'failed');
 assert.equal(recoveryAction(resumed),'implement');
 assert.deepEqual(admission(f,resumed).approved,['Good'],'le prove di approvazione reggono col packet nuovo');
});

test('una prima review non ripristinabile dopo il crash lascia un cliente con un attesa, non fermo',async t=>{
 const {f,crashed}=await crashDuringCorrection(t);
 writeFileSync(join(f.root,AUTHOR_REFERENCE_FILES[0].path),'Changed technical contract\n');
 await assert.rejects(buildAndReview({root:f.root,turno:crashed,packet:f.packet,execute:async()=>{throw new Error('nessun modello');}}));
 const state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.notEqual(state.author.status,'approved');
 state.recovery={attempts:1,action:recoveryAction(state),lastAttemptAt:'2026-11-01T10:00:00Z'};
 assert.ok(['author_retry','author_failed'].includes(codiceAttesa(state)),`attesa: ${codiceAttesa(state)}`);
});

test('un globalIssue nella review di correzione blocca lo spec intero, non riporta in vigore la prima review',async t=>{
 const f=fixture(t,{correction:'global'});
 await assert.rejects(buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute}),/globalIssues/);
 const state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.equal(f.writerCalls(),2);assert.equal(f.reviewCalls(),2);
 assert.notEqual(state.author.status,'approved');assert.equal(state.semanticCorrection.status,'blocked');
 assert.notEqual(recoveryAction(state),'implement');
 assert.throws(()=>admission(f,state),'nessun piano per l apply');
});

test('la correzione a mano sul contratto v3 dopo author_failed va all apply con i requisiti approvati',async t=>{
 const blocks=['good','bad'];
 const f=fixture(t,{firstBlocks:blocks});
 await assert.rejects(buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute}));
 let state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.equal(codiceAttesa(state),'author_failed');
 const candidate=JSON.parse(f.correctedBytes);candidate.workflows[1].steps[0].body='Percorso partner corretto a mano';
 writeFileSync(humanCorrectionCandidatePath(f.root,state),JSON.stringify(candidate,null,2));
 blocks.length=0;
 await reviewHumanSpecCorrection({root:f.root,turno:state,packet:state.authoringPacket,by: 'Sam',reason:'riga 2 della fonte: percorso partner',execute:f.execute});
 state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.equal(state.author.status,'approved');assert.equal(recoveryAction(state),'implement');
 assert.deepEqual(admission(f,state).approved,['Good','Bad']);
});

test('un contratto cambiato dopo l approvazione blocca le scritture nuove, non la lettura di una consegna fatta',async t=>{
 const f=fixture(t);
 const result=await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute});
 const riga=result.author.approvalEvidence.find(row=>row.sha256&&row.path!==f.specPath&&!row.path.endsWith('.md'))??result.author.approvalEvidence.find(row=>row.sha256&&row.path!==f.specPath);
 assert.ok(riga,'una prova di contratto oltre lo spec');
 writeFileSync(riga.path,readFileSync(riga.path,'utf8')+'\n// cambiato dopo la consegna\n');
 assert.throws(()=>admission(f,result),/contratto cambiato dopo approvazione/,'apply e recovery restano fermi');
 const letta=loadSemanticExecution({root:f.root,artifactsDir:f.dir,spec:JSON.parse(readFileSync(f.specPath,'utf8')),specPath:f.specPath,client:'fixture',locationId:'fixture-location',turno:result,verificaContratto:false});
 assert.equal(letta.partial,false,'lo stato di completamento legge la decisione approvata');
});

// sample-clinic AI-bis, 05/12: la prima review arriva al quarto tentativo. La correzione e'
// una sola per run e parte dopo un'approvazione: il budget dell autore non la ferma.
const allUltimoTentativo=(t,opts)=>{
 const f=fixture(t,opts);
 f.turno.author={attempts:3,status:'failed',error:'tentativi precedenti'};
 writeFileSync(f.stateFile,JSON.stringify(f.turno));
 return f;
};

test('una prima review al quarto tentativo riceve comunque la sua correzione automatica',async t=>{
 const f=allUltimoTentativo(t);
 const result=await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute});
 assert.equal(f.writerCalls(),2,'una sessione di correzione dopo l approvazione');
 assert.equal(result.semanticCorrection.status,'fused',result.semanticCorrection.error);
 assert.equal(result.author.status,'approved');assert.equal(result.author.attempts,5);
 assert.deepEqual(admission(f,result).approved,['Good','Bad']);
});

test('a budget finito la correzione resta una: un globalIssue porta ad author_failed, non a un altro autore',async t=>{
 const f=allUltimoTentativo(t,{correction:'global'});
 await assert.rejects(buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute:f.execute}),/globalIssues/);
 const state=JSON.parse(readFileSync(f.stateFile,'utf8'));
 assert.equal(f.writerCalls(),2);assert.equal(state.semanticCorrection.status,'blocked');
 assert.equal(recoveryAction(state),'report');assert.equal(codiceAttesa(state),'author_failed');
 await assert.rejects(buildAndReview({root:f.root,turno:state,packet:f.packet,execute:f.execute}),/tentativi autore consumati/);
 assert.equal(f.writerCalls(),2,'nessuna sessione oltre la correzione');
});

test('a budget finito una correzione interrotta dal crash ripristina la prima review senza modello',async t=>{
 const f=allUltimoTentativo(t,{correction:'writer-fails'});
 let interrupted;
 const execute=async(command,args,options)=>{
  if(args.includes('--access-log')&&f.writerCalls()===1)interrupted=readFileSync(f.stateFile,'utf8');
  return f.execute(command,args,options);
 };
 await buildAndReview({root:f.root,turno:f.turno,packet:f.packet,execute});
 const crashed=JSON.parse(interrupted);
 assert.equal(crashed.semanticCorrection.status,'running');assert.equal(recoveryAction(crashed),'author');
 assert.equal(authorFailed(crashed),false,'riprendi non la scambia per tentativi consumati');
 writeFileSync(f.stateFile,interrupted);
 let calls=0;
 const resumed=await buildAndReview({root:f.root,turno:crashed,packet:f.packet,execute:async()=>{calls++;throw new Error('nessun modello');}});
 assert.equal(calls,0);assert.equal(resumed.author.status,'approved');assert.equal(resumed.semanticCorrection.status,'failed');
 assert.equal(recoveryAction(resumed),'implement');
});
