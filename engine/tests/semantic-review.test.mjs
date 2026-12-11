import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceResiduals, sourceResidualText } from '../src/run/source-residuals.mjs';
import { semanticExecutionPlan, validateSemanticReview, constrainPlan, fuseCorrectionReview, SEMANTIC_REVIEW_VERSION, IN_BREVE_MAX } from '../src/run/semantic-review.mjs';
const digest='a'.repeat(64), sourceSha256='b'.repeat(64);
function fixture() {
 const spec={client:'Fixture',run:'A',source_sha256:sourceSha256,setup:{tags:['ok','blocked']},
  workflows:[{name:'Indipendente',trigger:{kind:'manual'},steps:[{type:'add_contact_tag',tags:['ok']}]},{name:'Partner',trigger:{kind:'manual'},steps:[{type:'add_contact_tag',tags:['blocked']}]}],
  askai_reserve:[],authoring_progress:{items:[{id:'send',kind:'requirement',text:'Invia la conferma',refs:['/workflows/0']},{id:'partner',kind:'requirement',text:'Contatta il partner',refs:['/workflows/1']}]}};
 const review={version:SEMANTIC_REVIEW_VERSION,specSha256:digest,sourceSha256,binding:{client:'fixture',run:'A',locationId:'location'},globalIssues:[],requirements:[{id:'send',sourceLines:[1,1],decision:'approved',reason:'Invio completo'},{id:'partner',sourceLines:[2,2],decision:'blocked',reason:'Manca sequenza'}]};
 const args={spec,review,digest,sourceSha256,client:'fixture',run:'A',locationId:'location'};
 return {spec,review,args};
}
const call=(spec,step)=>{spec.workflows[0].steps=[{type:'if_else',branches:[{steps:[step]}]}];};
test('a blocked requirement stops only its workflow and filters compiled writes',()=>{
 const {spec,args}=fixture(),p=semanticExecutionPlan(args);
 assert.deepEqual(p.approved,['Indipendente']);
 assert.deepEqual(p.blocked.map(r=>[r.name,r.cause,r.requirementIds]),[['Partner','requisito-bloccato',['partner']]]);
 assert.equal(p.partial,true);
 assert.deepEqual(p.residuals.map(r=>[r.id,r.disposition,r.cause,r.text,r.workflows]),[['partner','semantic-blocked','requisito-bloccato','Contatta il partner',['Partner']]]);
 const layout={workflows:[{logicalName:'Indipendente',finalName:'[A] 1. Indipendente'},{logicalName:'Partner',finalName:'[A] 2. Partner'}]};
 const c={plan:[{name:'[A] 1. Indipendente'},{name:'[A] 2. Partner'}],workflowResults:[{name:'[A] 1. Indipendente',applicable:true},{name:'[A] 2. Partner',applicable:true}]};
 const constrained=constrainPlan(c,p,layout);
 assert.deepEqual(constrained.plan.map(w=>w.name),['[A] 1. Indipendente']);
 assert.equal(constrained.workflowResults[1].applicable,false);
 assert.equal(constrained.workflowResults[1].outcome,'semantic-blocked');
 assert.equal(c.plan.length,2);
});
test('un requisito approvato che condivide un workflow con uno bloccato resta in consegna e dice chi lo ferma',()=>{
 const {spec,args}=fixture();spec.authoring_progress.items[0].refs.push('/workflows/1');
 const p=semanticExecutionPlan(args);
 assert.deepEqual(p.approved,['Indipendente']);
 assert.deepEqual(p.residuals.map(r=>[r.id,r.cause,r.workflows,r.reason]),[['send','workflow-condiviso',['Partner'],'Partner fermato da partner: Manca sequenza'],['partner','requisito-bloccato',['Partner'],'Manca sequenza']]);
 const righe=sourceResiduals(spec,{phases:{plan:{semanticExecution:{residuals:p.residuals.map(r=>({...r,sourceDoc:'fonte.md'}))}}}}).map(sourceResidualText);
 assert.equal(righe[0],'Rilievo semantico (workflow condiviso con un requisito bloccato): Invia la conferma | Fonte: fonte.md, righe 1-1 | Partner fermato da partner: Manca sequenza');
});
test('global binding error prevents all admission',()=>{const {args}=fixture();args.locationId='other';assert.throws(()=>semanticExecutionPlan(args),/binding|location/);});
test('a blocked requirement without workflow is a residual and blocks nothing',()=>{
 const {spec,args}=fixture();spec.workflows.pop();spec.authoring_progress.items[1].refs=[];
 const p=semanticExecutionPlan(args);assert.deepEqual(p.approved,['Indipendente']);
 assert.deepEqual(p.residuals.map(r=>[r.id,r.cause,r.workflows]),[['partner','requisito-bloccato',[]]]);
});
test('a requirement added by the reviewer becomes an omitted residual without blocking',()=>{
 const {review,args}=fixture();review.requirements[1].decision='approved';
 for(const decision of ['blocked','approved'])review.requirements.push({id:'omitted-'+decision,sourceLines:[3,3],decision,reason:'Non implementato'});
 const p=semanticExecutionPlan(args);
 assert.deepEqual(p.approved,['Indipendente','Partner']);
 assert.deepEqual(p.residuals.map(r=>[r.id,r.cause,r.text]),[['omitted-blocked','omesso','Non implementato'],['omitted-approved','omesso','Non implementato']]);
});
test('nested add and remove calls to a blocked workflow block the caller',()=>{
 for(const step of [{type:'add_to_workflow',workflow:'Partner'},{type:'remove_from_workflow',workflowIds:['Partner']}]){
  const {spec,args}=fixture();call(spec,step);
  const p=semanticExecutionPlan(args);
  assert.deepEqual(p.approved,[]);
  assert.deepEqual(p.blocked.find(r=>r.name==='Indipendente').cause,'chiama-bloccato');
  assert.deepEqual(p.residuals.find(r=>r.id==='send')?.workflows,['Indipendente']);
 }
});
test('calls cascade transitively and nothing else does',()=>{
 const {spec,args}=fixture();
 spec.workflows.push({name:'Ponte',trigger:{kind:'manual'},steps:[{type:'add_to_workflow',workflow:'Partner'}]});
 spec.workflows.push({name:'Esterno',trigger:{kind:'manual'},steps:[{type:'add_to_workflow',workflow:'Remote unknown'},{type:'custom_code',code:'external'}]});
 spec.workflows.push({name:'Lettore',trigger:{kind:'tag_added',tag:'blocked'},steps:[{type:'if_else',branches:[{conditions:[{contactField:'Esito',value:'ok'}],steps:[{type:'add_notes',body:'Nota'}]}]}]});
 spec.workflows[1].steps.push({type:'update_contact_field',fields:[{field:'Esito',value:'ok'}]});
 call(spec,{type:'add_to_workflow',workflow:'Ponte'});
 const p=semanticExecutionPlan(args);
 assert.deepEqual(p.approved,['Esterno','Lettore']);
 assert.deepEqual(p.blocked.map(r=>[r.name,r.cause]),[['Indipendente','chiama-bloccato'],['Partner','requisito-bloccato'],['Ponte','chiama-bloccato']]);
});
test('an approved workflow entering a stage that only blocked workflows emit is listed as a coupling',()=>{
 const {spec,args}=fixture();
 spec.workflows[0].trigger={kind:'pipeline_stage_entered',pipeline:'P',stage:'Accettato'};
 spec.workflows[1].steps.push({type:'internal_create_opportunity',pipeline:'P',stage:'Accettato'});
 assert.deepEqual(semanticExecutionPlan(args).couplings,[{workflow:'Indipendente',stage:'P > Accettato',emittedBy:['Partner']}]);
 spec.workflows.push({name:'Manuale',trigger:{kind:'manual'},steps:[{type:'update_opportunity',pipeline:'P',stage:'Accettato'}]});
 assert.deepEqual(semanticExecutionPlan(args).couplings,[],'an approved emitter still feeds the stage');
});
test('a reserve referenced by a blocked requirement is blocked',()=>{
 const {spec,args}=fixture();spec.askai_reserve=[{name:'Riserva'}];spec.authoring_progress.items[1].refs.push('/askai_reserve/0');
 assert.deepEqual(semanticExecutionPlan(args).blocked.map(r=>r.name),['Partner','Riserva']);
});
for(const [name,change] of [
 ['stale hash',(s,r)=>{r.specSha256='c'.repeat(64);}],
 ['source hash',(s,r)=>{r.sourceSha256='c'.repeat(64);}],
 ['global issue',(s,r)=>{r.globalIssues=['Identita errata'];}],
 ['missing requirement',(s,r)=>{r.requirements.pop();}],
 ['missing reason',(s,r)=>{r.requirements[1].reason='';}],
 ['missing ledger',(s)=>{delete s.authoring_progress;}],
 ['ledger ref out of range',(s)=>{s.authoring_progress.items[0].refs=['/workflows/9'];}],
]){
 test(name+' fails closed',()=>{const {spec,review,args}=fixture();change(spec,review);assert.throws(()=>semanticExecutionPlan(args));});
}
test('legacy review contract stays global and v2 needs scope-aware validation',()=>{
 const {spec,args,review}=fixture();const legacy={approved:true,specSha256:digest,issues:[]};
 assert.doesNotThrow(()=>validateSemanticReview(legacy,digest));
 assert.deepEqual(semanticExecutionPlan({...args,review:legacy}).approved,spec.workflows.map(w=>w.name));
 assert.throws(()=>validateSemanticReview({...legacy,approved:false},digest),/bloccante|malformata/);
 assert.throws(()=>validateSemanticReview(review,digest),/semanticExecutionPlan|contesto|scope/);
 assert.doesNotThrow(()=>validateSemanticReview(review,digest,args));
});

test('compiled entries absent from semantic admission cannot survive the filter',()=>{
 const {args}=fixture();const p=semanticExecutionPlan(args);
 const constrained=constrainPlan({plan:[{name:'Indipendente'},{name:'Stale extra'}],workflowResults:[{name:'Stale extra',applicable:true}]},p);
 assert.deepEqual(constrained.plan,[{name:'Indipendente'}]);assert.equal(constrained.workflowResults[0].applicable,false);
});

const corrected=(spec,rewritten)=>{
 const fragments=revision=>Object.fromEntries(spec.authoring_progress.items.map(item=>[item.id,{revision:revision(item.id)}]));
 return [{...spec,authoring_progress:{...spec.authoring_progress,fragments:fragments(()=>'v1')}},
  {...spec,authoring_progress:{...spec.authoring_progress,fragments:fragments(id=>rewritten.includes(id)?'v2':'v1')}}];
};
test('the fused review keeps first decisions for untouched requirements and takes rewritten ones from the correction',()=>{
 const {spec,review,args}=fixture(),[firstSpec,correctedSpec]=corrected(spec,['partner']);
 const first={...review,requirements:[...review.requirements,{id:'omitted',sourceLines:[3,3],decision:'blocked',reason:'Omesso'}]};
 const correction={...review,requirements:[{id:'send',sourceLines:[1,1],decision:'blocked',reason:'Non richiesto'},{id:'partner',sourceLines:[2,2],decision:'approved',reason:'Corretto'}]};
 const fused=fuseCorrectionReview({first,correction,firstSpec,correctedSpec,firstReviewSha256:'f'.repeat(64)});
 assert.deepEqual(fused.requirements.map(row=>[row.id,row.decision,row.reason]),[['send','approved','Invio completo'],['omitted','blocked','Omesso'],['partner','approved','Corretto']]);
 const p=semanticExecutionPlan({...args,spec:correctedSpec,review:fused});
 assert.deepEqual(p.approved,['Indipendente','Partner']);assert.deepEqual(p.residuals.map(row=>[row.id,row.cause]),[['omitted','omesso']]);
});
test('an omitted requirement the correction declares covered leaves the residuals',()=>{
 const {spec,review,args}=fixture(),[firstSpec,correctedSpec]=corrected(spec,['partner']);
 const first={...review,requirements:[...review.requirements,{id:'omitted',sourceLines:[3,3],decision:'blocked',reason:'Omesso'}]};
 const correction={...review,requirements:[{id:'partner',sourceLines:[2,2],decision:'approved',reason:'Corretto'},{id:'omitted',sourceLines:[3,3],decision:'approved',reason:'Coperto da partner'}]};
 const p=semanticExecutionPlan({...args,spec:correctedSpec,review:fuseCorrectionReview({first,correction,firstSpec,correctedSpec,firstReviewSha256:'f'.repeat(64)})});
 assert.deepEqual(p.residuals,[]);assert.equal(p.partial,false);
});
test('a rewritten requirement without a decision from the correction rejects the fusion',()=>{
 const {spec,review}=fixture(),[firstSpec,correctedSpec]=corrected(spec,['partner']);
 assert.throws(()=>fuseCorrectionReview({first:review,correction:{...review,requirements:[]},firstSpec,correctedSpec,firstReviewSha256:'f'.repeat(64)}),/senza decisione per partner/);
});

test('la cascata risolve il bersaglio come il compilatore: maiuscole, spazi e prefisso della run non sbloccano il chiamante',()=>{
 for(const target of ['Partner','partner','Partner ','[A] Partner']){
  const {spec,args}=fixture();
  spec.workflows[0].steps=[{type:'add_to_workflow',workflow:target}];
  const p=semanticExecutionPlan(args);
  assert.deepEqual(p.approved,[],JSON.stringify(target));
  assert.deepEqual(p.blocked.map(r=>[r.name,r.cause]),[['Indipendente','chiama-bloccato'],['Partner','requisito-bloccato']],JSON.stringify(target));
  assert.deepEqual(p.residuals.filter(r=>r.cause==='chiama-bloccato').map(r=>[r.id,r.workflows]),[['send',['Indipendente']]],JSON.stringify(target));
 }
});
test('inBreve del requisito bloccato arriva nel residuo, e senza inBreve il residuo resta quello di prima',()=>{
 const {review,args}=fixture();
 const prima=semanticExecutionPlan(args).residuals;
 assert.equal('inBreve' in prima[0],false);
 review.requirements[1].inBreve='  Il partner non riceverebbe mai la chiamata promessa.  ';
 assert.equal(semanticExecutionPlan(args).residuals[0].inBreve,'Il partner non riceverebbe mai la chiamata promessa.');
});
test('inBreve malformato: la review passa e il residuo esce senza inBreve',()=>{
 const {args}=fixture();
 const atteso=semanticExecutionPlan(args);
 for (const inBreve of ['   ','',null,42,{frase:'no'}]) {
  const {review,args}=fixture();review.requirements[1].inBreve=inBreve;
  assert.deepEqual(semanticExecutionPlan(args),atteso,JSON.stringify(inBreve));
 }
 const {review,args:lunga}=fixture();review.requirements[1].inBreve='x'.repeat(160);
 assert.equal(semanticExecutionPlan(lunga).residuals[0].inBreve.length,160);
});
test('inBreve oltre IN_BREVE_MAX si taglia a IN_BREVE_MAX caratteri senza spezzare un carattere',()=>{
 const {review,args}=fixture();review.requirements[1].inBreve='  '+'x'.repeat(200)+'  ';
 assert.equal(semanticExecutionPlan(args).residuals[0].inBreve,'x'.repeat(IN_BREVE_MAX));
 const {review:conEmoji,args:emoji}=fixture();conEmoji.requirements[1].inBreve='x'.repeat(IN_BREVE_MAX-1)+'\u{1F600}\u{1F600}';
 assert.equal(semanticExecutionPlan(emoji).residuals[0].inBreve,'x'.repeat(IN_BREVE_MAX-1)+'\u{1F600}');
});
test('inBreve su un requisito approvato si ignora, qualunque cosa contenga',()=>{
 const {args}=fixture();
 const atteso=semanticExecutionPlan(args);
 const {review,args:conFrase}=fixture();
 for (const row of review.requirements.filter(row=>row.decision==='approved')) row.inBreve='Una frase che non deve arrivare a Slack.';
 assert.deepEqual(semanticExecutionPlan(conFrase),atteso);
});
