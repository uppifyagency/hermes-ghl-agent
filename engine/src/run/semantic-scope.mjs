import {readFileSync,existsSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {assertNoSymlinkComponent,assertExistingPathInside} from '../paths.mjs';
import {semanticExecutionPlan,SEMANTIC_REVIEW_VERSION} from './semantic-review.mjs';

// verificaContratto: false solo per leggere una consegna gia' fatta (completionStatus). Un contratto
// cambiato dopo l'approvazione ferma le scritture nuove, non disfa una consegna.
export function loadSemanticExecution({root,artifactsDir,spec,specPath,client,locationId,run=spec.run,turno,verificaContratto=true}) {
 const stateFile=join(artifactsDir,'turno.json');
 if (!turno && existsSync(stateFile)) turno=JSON.parse(readFileSync(stateFile,'utf8'));
 if (!turno || turno.run!==run) {if(spec.authoring_progress?.fragments)throw new Error('stato semantico corrente assente per spec strutturato');return null;}
 const required=turno.authoringPacket?.semanticPolicy==='groups-v2' || turno.author?.semanticPolicy==='groups-v2' || !!turno.author?.semanticReviewSha256;
 const reviewPath=turno.author?.reviewPath;
 const path=reviewPath ? resolve(root,reviewPath) : null;
 if (!path) { if(required) throw new Error('review semantica per requisito assente: nessuna mutazione'); return null; }
 assertNoSymlinkComponent(path,'review semantica');
 assertExistingPathInside(root,path,'review semantica');
 const reviewBytes=readFileSync(path);
 const review=JSON.parse(reviewBytes);
 if(review.version!==SEMANTIC_REVIEW_VERSION) {if(required)throw new Error('contratto review v'+SEMANTIC_REVIEW_VERSION+' richiesto');return null;}
 if(dirname(path)!==resolve(artifactsDir))throw new Error('review semantica fuori dal cliente');
 const reviewDigest=createHash('sha256').update(reviewBytes).digest('hex');
 if(turno.author?.semanticReviewSha256!==reviewDigest)throw new Error('review semantica modificata dopo approvazione');
 const digest=createHash('sha256').update(readFileSync(specPath)).digest('hex');
 const sourcePath=join(root,spec.source_doc??'');
 assertNoSymlinkComponent(sourcePath,'fonte semantica');
 assertExistingPathInside(root,sourcePath,'fonte semantica');
 const sourceSha256=createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
 if(turno.slug!==client||turno.intake?.locationId!==locationId||turno.intake?.markdownSha256!==sourceSha256
    ||turno.author?.status!=='approved'||turno.author.specSha256!==digest){
  const canonical=`specs/${client}.run-${run}.json`;
  const canonicalPath=join(root,canonical);
  if(turno.slug===client&&turno.intake?.locationId===locationId&&turno.intake?.markdownSha256===sourceSha256
     &&turno.author?.status==='approved'&&existsSync(canonicalPath)&&resolve(canonicalPath)!==resolve(specPath)
     &&createHash('sha256').update(readFileSync(canonicalPath)).digest('hex')===turno.author.specSha256)
   throw new Error(`approvazione semantica non attuale: lo spec approvato per ${run} e' ${canonical}. Per riscrivere i draft della run rilancia con --spec ${canonical}; uno spec nuovo per la stessa run non si approva da qui`);
  throw new Error('approvazione semantica non attuale per cliente/location/fonte/spec');
 }
 if(verificaContratto&&turno.author.approvalProofVersion===1){
  if(!Array.isArray(turno.author.approvalEvidence)||!turno.author.approvalEvidence.length)throw new Error('prove contratto approvato assenti');
  for(const row of turno.author.approvalEvidence){
    const path=resolve(root,row.path);
    assertNoSymlinkComponent(path,'contratto approvato');
    if(row.sha256===null){if(existsSync(path))throw new Error('contratto aggiunto dopo approvazione');}
    else{
      assertExistingPathInside(root,path,'contratto approvato');
      if(createHash('sha256').update(readFileSync(path)).digest('hex')!==row.sha256)throw new Error('contratto cambiato dopo approvazione');
    }
  }
 }
 const plan=semanticExecutionPlan({spec,review,digest,sourceSha256,client,run,locationId,sourceLineCount:readFileSync(sourcePath,'utf8').split('\n').length});
 return {...plan,specSha256:digest,sourceSha256,reviewSha256:reviewDigest,
   residuals:plan.residuals.map(row=>({...row,sourceDoc:spec.source_doc,sourceSha256})),
   decisionSha256:createHash('sha256').update(JSON.stringify({plan,reviewDigest})).digest('hex')};
}
export {SEMANTIC_REVIEW_VERSION};
