import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadSemanticExecution} from '../../engine/src/run/semantic-scope.mjs';
import {prepareReserve,resumeReserve} from '../../engine/src/run/askai-reserve.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
function requirement(id,line,decision) {
 return {id,sourceLines:[line,line],decision,reason:decision==='approved'?'Verificato':'Requisito mancante'};
}
function fixture(t,{allBlocked=false}={}) {
 const root=mkdtempSync(join(tmpdir(),'semantic-safety-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const artifactsDir=join(root,'artifacts','customer');
 mkdirSync(artifactsDir,{recursive:true});mkdirSync(join(root,'client-docs','customer'),{recursive:true});mkdirSync(join(root,'specs'));
 const source='Primo requisito\nSecondo requisito';
 const spec={client:'Fixture',run:'B',source_doc:'client-docs/customer/documento-operativo.md',source_sha256:hash(source),setup:{},workflows:[],
  askai_reserve:[{name:'Primo',source_section:'riga 1',reason:'Capacita non governata',prompt:'Trigger inserimento manuale. Aggiungi la prima nota richiesta.'},
                {name:'Secondo',source_section:'riga 2',reason:'Capacita non governata',prompt:'Trigger inserimento manuale. Aggiungi la seconda nota richiesta.'}],
  authoring_progress:{version:1,items:[{id:'one',kind:'requirement',refs:['/askai_reserve/0']},{id:'two',kind:'requirement',refs:['/askai_reserve/1']}]}};
 const specPath=join(root,'specs','customer.run-B.json');
 writeFileSync(specPath,JSON.stringify(spec));writeFileSync(join(root,spec.source_doc),source);
 writeFileSync(join(root,'locations.allow.json'),JSON.stringify({L:{allowWrite:true,laneAskAi:true}}));
 const options={root,artifactsDir,client:'customer',locationId:'L',run:'B',spec,specPath};
 // Represents a previously prepared lane before a stricter current semantic decision.
 const reserve=prepareReserve(options);
 const reviewPath=join(artifactsDir,'semantic-review.fixture.json');
 const first=allBlocked?'blocked':'approved';
 const review={version:SEMANTIC_REVIEW_VERSION,specSha256:hash(JSON.stringify(spec)),sourceSha256:hash(source),binding:{client:'customer',run:'B',locationId:'L'},globalIssues:[],
  requirements:[requirement('one',1,first),requirement('two',2,'blocked')]};
 const reviewText=JSON.stringify(review);
 writeFileSync(reviewPath,reviewText);
 const state={slug:'customer',run:'B',intake:{locationId:'L',markdownSha256:hash(source)},authoringPacket:{semanticPolicy:'groups-v2'},
  author:{status:'approved',specSha256:review.specSha256,reviewPath,semanticPolicy:'groups-v2',semanticReviewSha256:hash(reviewText)}};
 writeFileSync(join(artifactsDir,'turno.json'),JSON.stringify(state));
 return {...options,reserve,review,reviewPath,state};
}

test('changed review decisions on the same spec are rejected before admission',t=>{
 const f=fixture(t);
 assert.deepEqual(loadSemanticExecution(f).approved,['Primo']);
 f.review.requirements[1].decision='approved';
 writeFileSync(f.reviewPath,JSON.stringify(f.review));
 assert.throws(()=>loadSemanticExecution(f),/modificata|review|approvazione/);
});

test('downgrading a groups-v2 review to a legacy approval cannot remove current restrictions',t=>{
 const f=fixture(t);
 writeFileSync(f.reviewPath,JSON.stringify({approved:true,specSha256:f.review.specSha256,issues:[]}));
 assert.throws(()=>loadSemanticExecution(f),/contratto|review|gruppi/);
});

test('AskAI resume without supplied spec reloads canonical eligibility and excludes blocked prompts',async t=>{
 const f=fixture(t),commands=[];
 const result=await resumeReserve({root:f.root,artifactsDir:f.artifactsDir,client:f.client,locationId:f.locationId,run:f.run,voci:[{n:1},{n:2}]},
  (_label,args)=>{commands.push(args);return 1;},{runDelivery:false});
 const writer=commands.find(args=>args[1]==='askai');
 assert.ok(writer,'the approved prompt remains eligible');
 assert.equal(writer[writer.indexOf('--only')+1],'1');
 assert.deepEqual(result.lastResume.semanticExcluded,[2]);
 assert.deepEqual(result.ripreseTempo.at(-1).inviate,[1]);
});

test('AskAI resume cannot execute any callback when all current reserve groups are blocked',async t=>{
 const f=fixture(t,{allBlocked:true}),commands=[];
 assert.equal(prepareReserve(f),null,'initial writer also has no admitted reserve');
 const result=await resumeReserve({root:f.root,artifactsDir:f.artifactsDir,client:f.client,locationId:f.locationId,run:f.run,voci:[{n:1},{n:2}]},
  (_label,args)=>{commands.push(args);return 1;},{runDelivery:false});
 assert.deepEqual(commands,[]);
 assert.equal(result.status,'partial');
 assert.deepEqual(result.lastResume.semanticExcluded,[1,2]);
});

import {completionStatus} from '../src/turno/lifecycle.mjs';
test('groups-v2 cannot inherit historical completion without its current manifest',()=>{
 const state={slug:'semantic-no-manifest-proof',run:'NOMANIFEST',authoringPacket:{semanticPolicy:'groups-v2'},author:{semanticPolicy:'groups-v2',semanticReviewSha256:'a'.repeat(64)},reviewFileId:'review',esito:{pulito:true},fasi:{consegna:{sha256:'report'},drive03:{},slack:{status:'sent'}},slackDelivery:{recipient:{id:'user'},messages:{channel:{status:'sent',ts:'1'},dm:{status:'sent',ts:'2'}}}};
 assert.equal(completionStatus(state),'blocked');
});

import {corpoSlack} from '../src/turno/messaggio-slack.mjs';
import {SEMANTIC_REVIEW_VERSION} from '../../engine/src/run/semantic-review.mjs';
test('un requisito del tutto omesso non diventa un workflow fantasma nella consegna',()=>{
 const humanHandoff={saved:13,expected:13,residui:[{id:'missing',name:'Affidamento mancante',text:'Affidamento mancante',disposition:'semantic-blocked',attesa:'semantic_blocked',sourceDoc:'strategia.md',source_lines:[1,2]}]};
 const testo=corpoSlack({cliente:'X',humanHandoff},{esito:'parziale',stato:null,attesi:13,link:'L'});
 assert.match(testo,/^X: 13 automazioni su 13 sono scritte nel CRM, ancora spente\.\n\n/);
 assert.doesNotMatch(testo,/Manca|Mancano|Affidamento/);
 assert.match(testo,/\nNella review trovi 1 richiesta del documento non fatta\.$/);
});

test('uno spec nuovo per una run approvata nomina lo spec approvato da rilanciare',t=>{
 const f=fixture(t);
 const candidato={...f.spec,manual_checklist:['Controllare il calendario']};
 const candidatoPath=join(f.root,'specs','customer.run-B.candidato.json');
 writeFileSync(candidatoPath,JSON.stringify(candidato));
 assert.throws(()=>loadSemanticExecution({...f,spec:candidato,specPath:candidatoPath}),
  {message:"approvazione semantica non attuale: lo spec approvato per B e' specs/customer.run-B.json. Per riscrivere i draft della run rilancia con --spec specs/customer.run-B.json; uno spec nuovo per la stessa run non si approva da qui"});
});

test('senza lo spec approvato sul disco il messaggio resta quello generico',t=>{
 const f=fixture(t);
 const candidato={...f.spec,manual_checklist:['Controllare il calendario']};
 const candidatoPath=join(f.root,'specs','customer.run-B.candidato.json');
 writeFileSync(candidatoPath,JSON.stringify(candidato));
 writeFileSync(f.specPath,JSON.stringify({...f.spec,manual_checklist:['Altro']}));
 assert.throws(()=>loadSemanticExecution({...f,spec:candidato,specPath:candidatoPath}),
  {message:'approvazione semantica non attuale per cliente/location/fonte/spec'});
});
