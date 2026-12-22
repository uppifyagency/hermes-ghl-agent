import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initializeManifest,recordPhase,sha256File,validateManifest,loadManifest} from '../src/run/manifest.mjs';
import {reviseSpecManifest,sameCompiledWorkflow} from '../src/run/spec-revision.mjs';
import {evidenceRowsForResults} from '../src/run/rirun.mjs';
import {recoveryDesiredHash} from '../src/run/recovery.mjs';

test('verified reuse remains successful in the persisted result while drift stays failed',()=>{
  const memory=new Map([['W',{name:'W',ok:true,impronta:'old'}]]);
  const reused={name:'W',ok:true,scritto:false,riusato:true,impronta:'old',version:4};
  assert.deepEqual(evidenceRowsForResults([reused],memory),[reused]);
  const blocked=evidenceRowsForResults([{name:'W',ok:false,scritto:false,error:'drift',impronta:'new'}],memory)[0];
  assert.equal(blocked.ok,false);assert.equal(blocked.impronta,'old');assert.equal(blocked.saltatoPerche,'drift');
});

// Corte AI1, 04/10: la ricevuta dice da quale payload del piano nasce ogni riga che prova
// qualcosa. Una riga fallita non prova niente; un ricordo non riscritto resta del suo piano.
test('only rows written or reused and conforming carry the current plan payload',()=>{
  const plan=[{name:'W',steps:[{type:'wait',attributes:{value:1}}],triggers:[]},{name:'F',steps:[{type:'wait',attributes:{value:2}}],triggers:[]},
    {name:'S',steps:[{type:'wait',attributes:{value:3}}],triggers:[]},{name:'R',steps:[{type:'wait',attributes:{value:4}}],triggers:[]}];
  const hash=name=>recoveryDesiredHash(plan.find(w=>w.name===name));
  const memory=new Map([['S',{name:'S',ok:true,nostro:true,impronta:'old',desiredHash:'prior-plan-hash'}],['R',{name:'R',ok:true,desiredHash:'prior-plan-hash'}]]);
  const rows=Object.fromEntries(evidenceRowsForResults([
    {name:'W',ok:true,scritto:true},
    {name:'F',id:'created',cleanedUp:true,ok:false,error:'save rejected'},
    {name:'S',ok:false,scritto:false,saltato:true,error:'drift'},
    {name:'R',ok:true,scritto:false,riusato:true,desiredHash:'prior-plan-hash'},
  ],memory,plan).map(row=>[row.name,row]));
  assert.equal(rows.W.desiredHash,hash('W'));
  assert.equal('desiredHash' in rows.F,false);
  assert.equal(rows.S.desiredHash,'prior-plan-hash');
  assert.equal(rows.R.desiredHash,hash('R'));
});

test('compiled equality ignores generated node ids and preserves asset ids and duration',()=>{
  const a={steps:[{id:'00000000-0000-4000-8000-000000000001',type:'wait',attributes:{value:47,pipeline_id:'ASSET0000000000000001'}}]};
  const b=structuredClone(a);b.steps[0].id='00000000-0000-4000-8000-000000000002';
  assert.equal(sameCompiledWorkflow(a,b),true);
  b.steps[0].attributes.pipeline_id='ASSET0000000000000002';assert.equal(sameCompiledWorkflow(a,b),false);
  b.steps[0].attributes.pipeline_id=a.steps[0].attributes.pipeline_id;b.steps[0].attributes.value=48;
  assert.equal(sameCompiledWorkflow(a,b),false);
});

test('explicit revision archives exact old proofs and starts a fresh unverified manifest',()=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'revision-test-'));
  try {
    const dir=join(root,'artifacts','client');mkdirSync(dir,{recursive:true});
    const source=join(root,'source.md');writeFileSync(source,'source');
    const prior={client:'Client',run:'C01',source_doc:'source.md',source_sha256:sha256File(source),setup:{},workflows:[{name:'W',steps:[{type:'wait',value:47.5,unit:'hours'}]}]};
    const path=join(root,'spec.json');writeFileSync(path,JSON.stringify(prior));
    const args={root,artifactsDir:dir,client:'client',location:'LOCATION',run:'C01',specPath:path,spec:prior,workflowNames:['[C01] W']};
    const original=initializeManifest(args);
    const identity=join(dir,'identity.run-C01.json');writeFileSync(identity,JSON.stringify({status:'PASS',client:'client',locationId:'LOCATION',manifestId:original.manifest.manifestId,companyId:null,actorId:'actor'}));
    recordPhase({root,manifestFilePath:original.file,phase:'identity',artifactFile:identity,status:'passed',extra:{manifestId:original.manifest.manifestId,companyId:null,actorId:'actor'}});
    const plan=join(dir,'plan.run-C01.json');writeFileSync(plan,'{}');recordPhase({root,manifestFilePath:original.file,phase:'plan',artifactFile:plan,status:'passed'});
    const before=join(root,'prior.json');writeFileSync(before,JSON.stringify(prior));
    const changed=structuredClone(prior);changed.workflows[0].steps[0]={type:'wait',value:2850,unit:'minutes'};writeFileSync(path,JSON.stringify(changed));
    assert.throws(()=>initializeManifest({...args,spec:changed}),/specSha256/);
    const previousBytes=readFileSync(original.file);
    const current=reviseSpecManifest({...args,spec:changed},before);
    assert.notEqual(current.manifest.manifestId,original.manifest.manifestId);
    assert.equal(current.manifest.phases.apply.status,'not_run');
    const archive=join(root,current.manifest.specRevision.archiveRoot);
    assert.deepEqual(readFileSync(join(archive,'original-manifest.json')),previousBytes);
    const old=loadManifest(join(archive,'artifacts','client','run-manifest.run-C01.json'));
    assert.deepEqual(validateManifest(old,{root:archive,client:'client',location:'LOCATION',run:'C01',requiredPhases:['identity','plan']}),[]);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('un task archiviato senza scadenza equivale a quello che oggi il compilatore mette a 1 giorno, non a un altro', () => {
  const wf=(dueDate)=>({name:'W',triggers:[],steps:[{type:'task-notification',attributes:{title:'T',...(dueDate?{dueDate}:{})}}]});
  assert.equal(sameCompiledWorkflow(wf(),wf('1440')),true);
  assert.equal(sameCompiledWorkflow(wf(),wf('60')),false);
});
