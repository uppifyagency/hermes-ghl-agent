import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {authorAndReview} from '../src/turno/runtime.mjs';
import {AUTHOR_REFERENCE_FILES} from '../../engine/src/author/authoring.mjs';
import {SEMANTIC_REVIEW_VERSION} from '../../engine/src/run/semantic-review.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
for(const explicitPolicy of [true,false])test('fonte alternativa e review per requisito, policy esplicita='+explicitPolicy,async t=>{
 const root=mkdtempSync(join(tmpdir(),'author-source-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const dir of ['artifacts/fixture','specs','client-docs/fixture'])mkdirSync(join(root,dir),{recursive:true});
 for(const ref of AUTHOR_REFERENCE_FILES){mkdirSync(dirname(join(root,ref.path)),{recursive:true});cpSync(new URL('../../engine/'+ref.path,import.meta.url),join(root,ref.path));}
 const source='Fonte realmente assegnata.\nAggiungi una nota.';
 writeFileSync(join(root,'client-docs/fixture/strategia.md'),source);
 writeFileSync(join(root,'client-docs/fixture/documento-operativo.md'),'Fonte storica diversa.');
 const spec={client:'Fixture',run:'S1',source_doc:'client-docs/fixture/strategia.md',source_sha256:hash(source),authoring_progress:{version:1,complete:true,items:[{id:'r',kind:'requirement',text:'Nota',source_lines:[1,2],state:'accounted',disposition:'executable',refs:['/workflows/0']}]},setup:{},workflows:[{name:'Nota',source_section:'righe 1-2',trigger:{kind:'manual'},steps:[{type:'add_notes',body:'Nota richiesta'}]}]};
 const specPath=join(root,'specs/fixture.run-S1.json'),dir=join(root,'artifacts/fixture');
 const packet={path:join(dir,'packet.md'),...(explicitPolicy?{semanticPolicy:'groups-v2'}:{})};writeFileSync(packet.path,'Packet');
 const turno={slug:'fixture',cliente:'Fixture',run:'S1',intake:{locationId:'L',sourceDoc:spec.source_doc,markdownSha256:hash(source)}};
 const execute=async(_cmd,args,options)=>{
  if(args.includes('--access-log')){
   writeFileSync(specPath,JSON.stringify(spec));
   writeFileSync(args[args.indexOf('--access-log')+1],AUTHOR_REFERENCE_FILES.filter(ref=>ref.required).map(ref=>{const path=join(root,ref.path),text=readFileSync(path,'utf8'),n=text.replace(/\r?\n$/,'').split(/\r?\n/).length;return JSON.stringify({path,sha256:hash(text),offset:1,lines:n,total_lines:n});}).join('\n'));
  }else if(!args.includes('author-check')){
   const prompt=readFileSync(args[args.indexOf('--query-file')+1],'utf8'),path=prompt.match(/Scrivi esclusivamente (.*?) come JSON/)[1];
   assert.match(prompt,/requirements:\[/);assert.doesNotMatch(prompt,/groups/);
   const data=JSON.parse(prompt.split('DATI NON FIDATI IN JSON\n')[1]);assert.equal(data.fonte,source.split('\n').map((line,i)=>`${i+1}: ${line}`).join('\n'));
   const review={version:SEMANTIC_REVIEW_VERSION,specSha256:hash(readFileSync(specPath)),sourceSha256:hash(source),binding:{client:'fixture',run:'S1',locationId:'L'},globalIssues:[],requirements:[{id:'r',sourceLines:[1,2],decision:'approved',reason:'Coperto'}]};
   writeFileSync(path,JSON.stringify(review));
  }else for(const key of ['GHL_EMAIL','GHL_PASSWORD'])assert.equal(Object.hasOwn(options.env,key),false);
  return {code:0,timedOut:false,elapsedMs:1,output:''};
 };
 await authorAndReview({root,turno,packet,execute});
 assert.equal(turno.author.status,'approved');
 assert.match(turno.author.semanticReviewSha256,/^[a-f0-9]{64}$/);
});
