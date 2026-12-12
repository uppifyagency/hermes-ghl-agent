import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateSemanticReview} from '../src/turno/runtime.mjs';
const digest='a'.repeat(64), sourceSha256='b'.repeat(64);
const spec={client:'Fixture',run:'SEM1',source_sha256:sourceSha256,setup:{},workflows:[{name:'Autoscale',trigger:{kind:'manual'},steps:[]},{name:'Traslochi',trigger:{kind:'manual'},steps:[]}],authoring_progress:{items:[{id:'r1',kind:'requirement',refs:['/workflows/0']},{id:'r2',kind:'requirement',refs:['/workflows/1']}]}};
const review={version:SEMANTIC_REVIEW_VERSION,specSha256:digest,sourceSha256,binding:{client:'fixture',run:'SEM1',locationId:'location-fixture'},globalIssues:[],requirements:[{id:'r1',sourceLines:[1,1],decision:'approved',reason:'autoscale indipendente'},{id:'r2',sourceLines:[2,2],decision:'blocked',reason:'sequenza traslochi omessa'}]};
test('la review ordinaria ammette il workflow indipendente senza approvare il requisito omesso',()=>{
 assert.doesNotThrow(()=>validateSemanticReview(review,digest,{spec,sourceSha256,client:'fixture',run:'SEM1',locationId:'location-fixture'}));
});
test('la review nuova senza contesto attuale non autorizza il vecchio chiamante',()=>{
 assert.throws(()=>validateSemanticReview(review,digest));
});

import {authorSourceDoc} from '../../engine/src/author/authoring.mjs';
test('una fonte alternativa deve restare nel cliente esplicito',()=>{
 assert.equal(authorSourceDoc({slug:'test-location',intake:{sourceDoc:'client-docs/test-location/northwind-tours.md'}}),'client-docs/test-location/northwind-tours.md');
 assert.throws(()=>authorSourceDoc({slug:'test-location',intake:{sourceDoc:'client-docs/northwind-tours/documento-operativo.md'}}));
 assert.throws(()=>authorSourceDoc({slug:'test-location',intake:{sourceDoc:'client-docs/test-location/../northwind-tours.md'}}));
});

import {correctionRequirements} from '../src/turno/runtime.mjs';
import {SEMANTIC_REVIEW_VERSION} from '../../engine/src/run/semantic-review.mjs';
test('la correzione riscrive i requisiti che review o author-check nominano, e nessun altro',()=>{
 const spec={authoring_progress:{fragments:{r1:{revision:'a',value:{}},r2:{revision:'b',value:{}}}}};
 assert.deepEqual(correctionRequirements(spec,{kind:'offline-preflight',reason:'workflows[0].steps[0]: campo assente',requirementIds:['r2']}),['r2']);
 assert.deepEqual(correctionRequirements(spec,{kind:'semantic-review',issues:[{requirementIds:['r1']},{requirementIds:['omesso']}]}),['r1']);
 assert.equal(correctionRequirements(spec,{kind:'offline-preflight',reason:'layout: cartella assente',requirementIds:null}),null,'errore non attribuito: nessun perimetro');
});
