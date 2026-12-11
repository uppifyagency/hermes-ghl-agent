import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planWorkflowLayout,loadWorkflowLayout,layoutNames} from '../src/run/workflow-layout.mjs';
import {initializeManifest,recordPhase,sha256File,validateManifest,loadManifest} from '../src/run/manifest.mjs';
import {reviseSpecManifest} from '../src/run/spec-revision.mjs';

const workflow = name => ({name,trigger:{kind:'pipeline_stage_entered',pipeline:'P',stage:'Nuovo'},
  source_section:'righe 1-2',steps:[{type:'add_notes',body:name}]});
const base = () => ({client:'Fixture',run:'APP',setup:{pipelines:[{name:'P',stages:['Nuovo','Vinto']}],tags:['Existing']},
  workflows:[workflow('Nuovo')],askai_reserve:[]});

test('explicit append preserves frozen names folders and indexes with reordered live stages',()=>{
  const prior=base(),saved=planWorkflowLayout(prior);
  const changed=structuredClone(prior);changed.workflows.push(workflow('Partner'));
  assert.throws(()=>planWorkflowLayout(changed,{priorManifest:{workflowLayout:saved}}),/incoerente/);
  const current=planWorkflowLayout(changed,{priorManifest:{workflowLayout:saved},allowAppend:true,
    inventory:{pipelines:[{name:'P',stages:['Vinto','Nuovo']}]}});
  assert.deepEqual(current.workflows[0],saved.workflows[0]);
  assert.equal(current.workflows[1].finalName,'[APP] 01.1 Partner');
  assert.equal(current.workflows[1].index,1);
  assert.equal(current.workflows[1].folderName,'P');
  assert.equal(new Set(current.workflows.map(w=>w.finalName)).size,2);
});

test('append is per lane and preserves reserve indexes and allocated subnumbers',()=>{
  const prior=base();prior.askai_reserve=[{name:'Signature',fase:{pipeline:'P',stage:'Nuovo'},source_order:10}];
  const saved=planWorkflowLayout(prior),changed=structuredClone(prior);
  changed.workflows.push({...workflow('Partner'),source_order:5});
  changed.askai_reserve.push({name:'Callback',fase:{pipeline:'P',stage:'Nuovo'},source_order:20});
  const current=planWorkflowLayout(changed,{priorManifest:{workflowLayout:saved},allowAppend:true});
  for(const row of saved.workflows)assert.deepEqual(current.workflows.find(w=>w.logicalName===row.logicalName),row);
  assert.equal(current.workflows.find(w=>w.logicalName==='Partner').finalName,'[APP] 01.2 Partner');
  assert.equal(current.workflows.find(w=>w.logicalName==='Callback').finalName,'[APP] 01.3 Callback');
  assert.equal(current.workflows.find(w=>w.logicalName==='Signature').index,0);
});

test('explicit append refuses removal reorder rename duplicate and historical unbound layout',()=>{
  const prior=base();prior.workflows.push(workflow('Secondary'));
  const saved=planWorkflowLayout(prior);
  for(const names of [['Nuovo'],['Secondary','Nuovo','New'],['Renamed','Secondary'],['Nuovo','Secondary','nuovo']]){
    const changed=structuredClone(prior);changed.workflows=names.map(workflow);
    assert.throws(()=>planWorkflowLayout(changed,{priorManifest:{workflowLayout:saved},allowAppend:true}));
  }
  const changed=base();changed.workflows.push(workflow('New'));
  assert.throws(()=>planWorkflowLayout(changed,{priorManifest:{expectedWorkflowNames:['[APP] Nuovo']},allowAppend:true}));
});

test('loadWorkflowLayout forwards explicit append while default remains frozen',()=>{
  const root=mkdtempSync(join(realpathSync(tmpdir()),'semantic-layout-'));
  try{
    const prior=base(),saved=planWorkflowLayout(prior),changed=structuredClone(prior);
    changed.workflows.push(workflow('Partner'));
    writeFileSync(join(root,'run-manifest.run-APP.json'),JSON.stringify({workflowLayout:saved}));
    assert.throws(()=>loadWorkflowLayout(changed,{artifactsDir:root}));
    assert.equal(loadWorkflowLayout(changed,{artifactsDir:root,allowAppend:true}).workflows.length,2);
  }finally{rmSync(root,{recursive:true,force:true});}
});

function fixture(){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'semantic-append-')),dir=join(root,'artifacts','fixture');
  mkdirSync(dir,{recursive:true});
  const source=join(root,'source.md');writeFileSync(source,'First requirement\nPartner requirement');
  const prior={...base(),source_doc:'source.md',source_sha256:sha256File(source)};
  const specPath=join(root,'spec.json');writeFileSync(specPath,JSON.stringify(prior));
  const workflowLayout=planWorkflowLayout(prior),args={root,artifactsDir:dir,client:'fixture',location:'LOCATION',
    run:'APP',specPath,spec:prior,workflowLayout,workflowNames:layoutNames(workflowLayout)};
  const first=initializeManifest(args),companyId=first.manifest.companyId;
  const identity=join(dir,'identity.run-APP.json');
  writeFileSync(identity,JSON.stringify({status:'PASS',client:'fixture',locationId:'LOCATION',
    manifestId:first.manifest.manifestId,companyId,actorId:'actor'}));
  recordPhase({root,manifestFilePath:first.file,phase:'identity',artifactFile:identity,status:'passed',
    extra:{manifestId:first.manifest.manifestId,companyId,actorId:'actor'}});
  const plan=join(dir,'plan.run-APP.json');writeFileSync(plan,JSON.stringify({plan:[{name:'[APP] 01. Nuovo'}]}));
  recordPhase({root,manifestFilePath:first.file,phase:'plan',artifactFile:plan,status:'passed'});
  const previousSpecPath=join(root,'previous.json');writeFileSync(previousSpecPath,JSON.stringify(prior));
  const old=loadManifest(first.file),bytes=readFileSync(first.file),planBytes=readFileSync(plan);
  return{root,dir,source,prior,args,first,old,bytes,planBytes,previousSpecPath};
}

test('append-only revision archives exact old proof and starts new names with frozen existing layout',()=>{
  const f=fixture();
  try{
    const spec=structuredClone(f.prior);spec.workflows.push(workflow('Partner'));
    spec.setup.tags.push('Partner');spec.setup.user_map={Andrea:'user-fixture'};
    writeFileSync(f.args.specPath,JSON.stringify(spec));
    const layout=planWorkflowLayout(spec,{priorManifest:f.old,allowAppend:true});
    const current=reviseSpecManifest({...f.args,spec,workflowLayout:layout,workflowNames:layoutNames(layout)},f.previousSpecPath);
    assert.deepEqual(current.manifest.expectedWorkflowNames,['[APP] 01. Nuovo','[APP] 01.1 Partner']);
    assert.deepEqual(current.manifest.workflowLayout.workflows[0],f.old.workflowLayout.workflows[0]);
    assert.equal(current.manifest.phases.apply.status,'not_run');
    assert.deepEqual(current.manifest.specRevision.appendedWorkflowNames,['[APP] 01.1 Partner']);
    assert.deepEqual(current.manifest.specRevision.appendedReserveNames,[]);
    assert.equal(current.manifest.specRevision.previousSpecSha256,f.old.specSha256);
    const archive=join(f.root,current.manifest.specRevision.archiveRoot);
    assert.deepEqual(readFileSync(join(archive,'original-manifest.json')),f.bytes);
    assert.deepEqual(readFileSync(join(archive,'artifacts/fixture/plan.run-APP.json')),f.planBytes);
    const old=loadManifest(join(archive,'artifacts/fixture/run-manifest.run-APP.json'));
    assert.deepEqual(validateManifest(old,{root:archive,client:'fixture',location:'LOCATION',run:'APP',
      workflowNames:f.old.expectedWorkflowNames,requiredPhases:['identity','plan']}),[]);
    assert.equal(sha256File(join(archive,'source.md')),f.prior.source_sha256);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});

test('append revision rejects previous workflow changes and setup edits without archiving current proof',()=>{
  for(const kind of ['workflow','setup','source','layout']){
    const f=fixture();
    try{
      const spec=structuredClone(f.prior);spec.workflows.push(workflow('Partner'));
      const layout=planWorkflowLayout(spec,{priorManifest:f.old,allowAppend:true});
      if(kind==='workflow')spec.workflows[0].steps[0].body='Changed old payload';
      if(kind==='setup')spec.setup.tags[0]='Replaced';
      if(kind==='source')writeFileSync(f.source,'Changed source');
      if(kind==='layout')layout.workflows[0].finalName='[APP] Renamed';
      writeFileSync(f.args.specPath,JSON.stringify(spec));
      assert.throws(()=>reviseSpecManifest({...f.args,spec,workflowLayout:layout,workflowNames:layoutNames(layout)},f.previousSpecPath));
      assert.deepEqual(readFileSync(f.first.file),f.bytes);
    }finally{rmSync(f.root,{recursive:true,force:true});}
  }
});

test('append revision preserves existing setup map values and refuses unbound new layout names',()=>{
  const f=fixture();
  try{
    const spec=structuredClone(f.prior);spec.workflows.push(workflow('Partner'));
    const layout=planWorkflowLayout(spec,{priorManifest:f.old,allowAppend:true});
    writeFileSync(f.args.specPath,JSON.stringify(spec));
    assert.throws(()=>reviseSpecManifest({...f.args,spec,workflowLayout:layout,workflowNames:['unbound']},f.previousSpecPath));
    assert.deepEqual(readFileSync(f.first.file),f.bytes);
  }finally{rmSync(f.root,{recursive:true,force:true});}
});
