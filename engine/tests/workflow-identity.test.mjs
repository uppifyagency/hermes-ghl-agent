import { eseguiScrittura } from '../src/ghl/scrittura.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { difettoIdentitaWorkflow } from '../src/ghl/workflow-identity.mjs';

test('workflow envelope aliases must all agree while optional scope and nested node IDs remain valid', () => {
  const id='workflow01',location='location01';
  const valid={id,_id:id,workflowId:id,workflow_id:id,locationId:location,location_id:location};
  assert.equal(difettoIdentitaWorkflow(id,valid,location),null);
  assert.equal(difettoIdentitaWorkflow(id,{type:'workflow',workflowData:{templates:[{_id:'node01',workflow_id:'linked-workflow'}]},settings:{_id:'settings01'}},location),null);
  for(const key of ['id','_id','workflowId','workflow_id'])assert.match(difettoIdentitaWorkflow(id,{...valid,[key]:'OTHER'},location),/diverso/);
  for(const key of ['locationId','location_id'])assert.match(difettoIdentitaWorkflow(id,{...valid,[key]:'OTHER'},location),/location diversa/);
});


test('the API write boundary refuses conflicting envelope aliases before its sink', async () => {
  const id='workflow001',location='syntheticlocation001';
  for(const patch of [{},{location_id:'OTHER'},{workflow_id:'OTHER'},{workflowId:'OTHER'}]){
    let writes=0;
    const doc={id,type:'workflow',status:'draft',version:1,workflowData:{templates:[]},...patch};
    const read=async(method,path)=>{
      assert.equal(method,'GET');
      if(path.includes('/list?'))return {rows:[{id,name:'Synthetic',type:'workflow',status:'draft'}],hasMore:false};
      if(path.includes('/trigger?'))return {ok:true,status:200,data:{triggers:[]}};
      return doc;
    };
    const write=()=>eseguiScrittura({metodo:'POST',path:'/workflow/'+location+'/'+id+'/commit-auto-save',corpo:()=>({locationId:location})},
      {location,leggiIdentita:async()=>{},chiama:read,scrivi:async()=>{writes++;return {ok:true};}});
    if(Object.keys(patch).length){await assert.rejects(write);assert.equal(writes,0);}
    else{await write();assert.equal(writes,1);}
  }
});
