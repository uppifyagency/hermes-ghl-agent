import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
process.env.GHL_LOCATION_ID = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url))).location.id;
const { A, chain, condizione } = await import('../src/ghl/wf.mjs');
const { lowerRouter, RouterLoweringError } = await import('../src/compile/router-lowering.mjs');
const equal = (value) => condizione({ tipo: 'opportunities', sottotipo: 'status', operatore: '==', valore: value });
const branch = (i, conditions = [equal(i)]) => ({ nome: `source-${i}`, condizioni: conditions, passi: [A.sms({ name: `action-${i}`, body: String(i) })] });
const evalCondition = (c, state) => c.conditionOperator === '==' ? state[c.conditionSubType] === c.conditionValue : state[c.conditionSubType] !== c.conditionValue;
const matches = (b, state) => (b.segmenti || [{ operator: 'and', conditions: b.condizioni }]).every((s) => s.operator === 'or' ? s.conditions.some((c) => evalCondition(c, state)) : s.conditions.every((c) => evalCondition(c, state)));
const run = (router, state) => { const hit = router.rami.find((b) => matches(b, state)); if (!hit) return 'none'; return hit.passi[0]?.rami ? run(hit.passi[0], state) : hit.nome; };
for (const count of [9,10,11,20,29]) test(`${count} branches retain graph and no-match`, () => {
 const rami = Array.from({length:count},(_,i)=>branch(i)); const router = lowerRouter({name:'Decision',rami}); const graph = chain([router]);
 assert.ok(graph.filter(n=>n.nodeType==='condition-node').every(n=>n.next.length<=10));
 assert.equal(graph.filter(n=>n.type==='sms').length,count);
 assert.equal(new Set(graph.map(n=>n.id)).size,graph.length);
 for(let value=-1;value<=count;value++) assert.equal(run(router,{status:value}),value>=0&&value<count?`source-${value}`:'none');
 assert.deepEqual(chain([router]),graph);
});
test('overlapping predicates and explicit final otherwise retain first match',()=>{
 const rami=Array.from({length:11},(_,i)=>branch(i)); rami[10]=branch(10,[equal(0)]); rami.push(branch(11,[{...equal(0),conditionOperator:'!='}]));
 const router=lowerRouter({name:'overlap',rami});
 assert.equal(run(router,{status:0}),'source-0'); assert.equal(run(router,{status:9}),'source-9'); assert.equal(run(router,{status:200}),'source-11');
});
test('conjunction CNF is evidence-gated and equivalent for every valuation',()=>{
 const other=value=>({...equal(value),conditionSubType:'pipelineId'});
 const rami=Array.from({length:20},(_,i)=>branch(i,[equal(i%4),other(i%3)]));
 assert.throws(()=>lowerRouter({name:'and',rami}),RouterLoweringError);
 const router=lowerRouter({name:'and',rami},{allowDisjunctiveSegments:true});
 for(let status=-1;status<=4;status++) for(let pipelineId=-1;pipelineId<=3;pipelineId++) {
  const expected=rami.find(b=>b.condizioni.every(c=>evalCondition(c,{status,pipelineId})))?.nome||'none';
  assert.equal(run(router,{status,pipelineId}),expected);
 }
 assert.equal(chain([router]).filter(n=>n.type==='sms').length,20);
});
test('nested routers preserve source action IDs',()=>{
 const nested=lowerRouter({name:'inner',rami:Array.from({length:11},(_,i)=>branch(i))});
 const rami=Array.from({length:11},(_,i)=>branch(i));rami[10].passi=[nested];
 const outer=lowerRouter({name:'outer',rami});const graph=chain([outer]);
 assert.equal(graph.filter(n=>n.nodeType==='condition-node').length,4);
 assert.ok(graph.filter(n=>n.nodeType==='condition-node').every(n=>n.next.length<=10));
 assert.equal(outer.rami[0].passi[0].id,rami[0].passi[0].id);
});

test('compiler lowers inside find_opportunity and rejects forbidden goal steps', async () => {
 const { compile }=await import('../src/compile/compile.mjs');
 const inv=JSON.parse(readFileSync(new URL('./fixtures/inventory.json',import.meta.url)));
 const branches=Array.from({length:11},(_,i)=>({
  name:`Branch ${i}`,conditions:[{opportunityStatus:'open'}],steps:[{type:'sms',name:`SMS ${i}`,body:'test'}]
 }));
 const spec={client:'fixture',run:'R',workflows:[{name:'nested finder',message_exit:{mode:'none',reason:'test'},steps:[{
  type:'find_opportunity',name:'find',branches:[{when:'found',steps:[{type:'if_else',name:'Route',branches}]}]
 }]}]};
 const result=compile(spec,inv,{fromName:'F',fromEmail:'f@example.invalid'});
 assert.deepEqual(result.errors,[]);
 const graph=chain(result.plan[0].steps);
 assert.equal(graph.filter(n=>n.type==='sms').length,11);
 assert.deepEqual(graph.filter(n=>n.nodeType==='condition-node').map(n=>n.next.length),[10,2]);
 branches[0].steps=[{type:'goal',name:'bad goal',tag:inv.tags[0],whenUnmet:'exit'}];
 const invalid=compile(spec,inv,{fromName:'F',fromEmail:'f@example.invalid'});
 assert.ok(invalid.errors.some(e=>e.includes('workflow_goal')&&e.includes('ramo')));
});
