import test from 'node:test';
import assert from 'node:assert/strict';
import { usageCount } from '../src/run/cleanup-safety.mjs';
import { verificaAskaiCorrente } from '../src/run/askai-current.mjs';

test('Ask AI current draft proof requires explicitly inactive triggers',async()=>{
  for(const active of [undefined,null,0,'false']) {
    const back={id:'workflow001',locationId:'syntheticlocation001',name:'Synthetic',status:'draft',templates:[],settings:{},parentId:null,listParentId:null,triggers:[{id:'trigger001',type:'contact_tag',active}]};
    const result=await verificaAskaiCorrente({id:back.id,ok:true},{locationId:back.locationId,readHistorical:async()=>JSON.parse(JSON.stringify(back)),readCurrent:async()=>back});
    assert.equal(result.currentProof.verified,false);
  }
});

test('cleanup zero usage must not ignore explicit incomplete pagination evidence',()=>{
  for(const evidence of [
    {events:[],hasMore:true},
    {events:[],meta:{hasMore:true,total:0}},
    {events:[],pagination:{hasMore:true}},
    {events:[],pagination:{total:7}},
    {events:[],pagination:[]},
    {events:[],hasMore:'false'},
  ]) {
    if(evidence.pagination?.total===7) assert.equal(usageCount(evidence,'events'),7);
    else assert.throws(()=>usageCount(evidence,'events'));
  }
});
test('cleanup known empty and used pagination evidence retain useful counts',()=>{
  assert.equal(usageCount({events:[],hasMore:false},'events'),0);
  assert.equal(usageCount({events:[],meta:{total:0},pagination:{total:0,hasMore:false}},'events'),0);
  assert.equal(usageCount({events:[{id:'event001'}],pagination:{total:7,hasMore:true}},'events'),7);
});
