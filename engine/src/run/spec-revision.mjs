import { readFileSync, mkdirSync, copyFileSync, renameSync } from 'node:fs';
import { resolve, dirname, relative, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { layoutNames } from './workflow-layout.mjs';
import { assertExistingPathInside, assertNoSymlinkComponent } from '../paths.mjs';
import { initializeManifest, validateManifest, sha256File, writeArtifactJson } from './manifest.mjs';

function appendOnlySetup(before,after) {
  if(Array.isArray(before))return Array.isArray(after) && after.length>=before.length
    && before.every((value,index)=>isDeepStrictEqual(value,after[index]));
  if(before && typeof before==='object')return after && typeof after==='object' && !Array.isArray(after)
    && Object.keys(before).every(key=>Object.hasOwn(after,key) && appendOnlySetup(before[key],after[key]));
  return isDeepStrictEqual(before,after);
}

function revisionAppend(prior,spec,old,layout,workflowNames) {
  const added=[];
  for(const [collection,lane] of [['workflows','deterministic'],['askai_reserve','reserve']]) {
    const previous=prior[collection] ?? [],current=spec[collection] ?? [];
    if(!Array.isArray(previous) || !Array.isArray(current) || current.length<previous.length
        || previous.some((row,index)=>row.name!==current[index]?.name)) {
      throw new Error('selective revision cannot remove reorder or rename workflows');
    }
    added.push(...current.slice(previous.length).map(row=>({logicalName:row.name,lane})));
  }
  if(!added.length)return {appendedWorkflowNames:[],appendedReserveNames:[]};
  for(const collection of ['workflows','askai_reserve']) {
    if((prior[collection] ?? []).some((row,index)=>!isDeepStrictEqual(row,spec[collection][index]))) {
      throw new Error('append revision cannot change existing workflow payloads');
    }
  }
  const saved=old.workflowLayout;
  if(!saved || !layout || saved.schemaVersion!==layout.schemaVersion
      || saved.run!==layout.run || saved.prefix!==layout.prefix || !Array.isArray(layout.workflows)) {
    throw new Error('append revision requires a frozen workflow layout');
  }
  const key=row=>JSON.stringify([row.lane,row.logicalName]);
  const current=new Map(layout.workflows.map(row=>[key(row),row]));
  if(current.size!==layout.workflows.length || saved.workflows.some(row=>!isDeepStrictEqual(row,current.get(key(row))))) {
    throw new Error('append revision changed a frozen workflow identity');
  }
  const items=[...(spec.workflows ?? []).map((row,index)=>({logicalName:row.name,lane:'deterministic',index})),
    ...(spec.askai_reserve ?? []).map((row,index)=>({logicalName:row.name,lane:'reserve',index}))];
  if(items.length!==layout.workflows.length || layout.workflows.some(row=>typeof row.finalName!=='string'
      || !row.finalName.trim() || !row.finalName.startsWith(layout.prefix)) || items.some((row,index)=>key(row)!==key(layout.workflows[index])
      || row.index!==layout.workflows[index].index) || !isDeepStrictEqual(layoutNames(layout),workflowNames)
      || new Set(layout.workflows.map(row=>String(row.finalName).trim().toLowerCase())).size!==items.length) {
    throw new Error('append revision layout does not match current workflows');
  }
  return {
    appendedWorkflowNames:added.filter(row=>row.lane==='deterministic').map(row=>current.get(key(row)).finalName),
    appendedReserveNames:added.filter(row=>row.lane==='reserve').map(row=>current.get(key(row)).finalName),
  };
}

export function reviseSpecManifest(args, previousSpecPath) {
  const {root,artifactsDir,client,location,run,spec,specPath,workflowNames}=args;
  const file=join(artifactsDir,`run-manifest.run-${run}.json`);
  const old=JSON.parse(readFileSync(file));
  if(old.specSha256===sha256File(specPath))return initializeManifest(args);
  const priorPath=assertExistingPathInside(root,resolve(root,previousSpecPath),'previous spec');
  if(sha256File(priorPath)!==old.specSha256)throw new Error('previous spec hash mismatch');
  const prior=JSON.parse(readFileSync(priorPath));
  if(prior.client!==spec.client || prior.run!==spec.run || prior.source_doc!==spec.source_doc || prior.source_sha256!==spec.source_sha256)
    throw new Error('spec revision changed client/run/source binding');
  if(!appendOnlySetup(prior.setup ?? {},spec.setup ?? {}))throw new Error('selective revision cannot change existing setup');
  if(prior.source_doc && sha256File(assertExistingPathInside(root,resolve(root,prior.source_doc),'revision source'))!==prior.source_sha256)
    throw new Error('revision source hash mismatch');
  if(old.workflowLayout && !isDeepStrictEqual(layoutNames(old.workflowLayout),old.expectedWorkflowNames))
    throw new Error('previous layout names do not match manifest');
  const append=revisionAppend(prior,spec,old,args.workflowLayout,workflowNames);
  const errors=validateManifest(old,{root,client,location,run,workflowNames:old.expectedWorkflowNames,requiredPhases:['identity','plan'],allowPartialPhases:true});
  if(old.companyId!==(process.env.GHL_COMPANY_ID||null))errors.push('revision company binding mismatch');
  if(errors.length)throw new Error(`previous evidence invalid: ${errors.join('; ')}`);
  const archive=join(artifactsDir,'history',`revision-${randomUUID()}`);
  const destination=path=>{
    if(typeof path!=='string' || path.startsWith('/') || path.split(/[\\/]/).includes('..'))throw new Error('archive path must be relative and contained');
    const to=resolve(archive,path),rel=relative(archive,to);
    if(!rel || rel.startsWith('..') || rel.startsWith('/'))throw new Error('archive destination escapes root');
    assertNoSymlinkComponent(to,'archive destination');return to;
  };
  const copy=(from,path)=>{const to=destination(path);mkdirSync(dirname(to),{recursive:true,mode:0o700});copyFileSync(from,to);};
  for(const phase of Object.values(old.phases)) {
    if(phase.evidence?.present)copy(assertExistingPathInside(root,resolve(root,phase.evidence.path),'phase evidence'),phase.evidence.path);
  }
  copy(priorPath,old.specPath);
  if(old.sourceDoc)copy(assertExistingPathInside(root,resolve(root,old.sourceDoc),'source'),old.sourceDoc);
  const archivedManifest=destination(relative(root,file));mkdirSync(dirname(archivedManifest),{recursive:true,mode:0o700});
  copyFileSync(file,archivedManifest);
  const archiveErrors=validateManifest(old,{root:archive,client,location,run,workflowNames:old.expectedWorkflowNames,requiredPhases:['identity','plan'],allowPartialPhases:true});
  if(archiveErrors.length)throw new Error(`archive not valid: ${archiveErrors.join('; ')}`);
  renameSync(file,join(archive,'original-manifest.json'));
  const current=initializeManifest(args);
  current.manifest.specRevision={previousManifestId:old.manifestId,previousSpecSha256:old.specSha256,archiveRoot:relative(root,archive),...append,at:new Date().toISOString()};
  writeArtifactJson(current.file,current.manifest);
  return current;
}

export function normalizedCompiledWorkflow(value) {
    const ids=new Map();
    const transitionIds=new Map();
    const visit=(v,path='')=>{
      if(Array.isArray(v))return v.forEach((x,i)=>visit(x,`${path}[${i}]`));
      if(!v || typeof v!=='object')return;
      for(const [key,x]of Object.entries(v)) {
        const next=`${path}.${key}`;
        if(key==='id' && typeof x==='string' && /^[0-9a-f-]{36}$/i.test(x)) {
          if(/\.(steps|passi|rami|branches|segments|segmenti|conditions|filters)\[\d+\]\.id$/.test(next))ids.set(x,next);
          if(v.type==='transition' && /\.percorsi\[\d+\]\.nodo\.id$/.test(next))transitionIds.set(x,next);
        }
        // `__id` degli operatori di math_operation (tempo.mjs) e' un uid() nuovo a
        // ogni compilazione: senza, lo stesso spec non era mai "uguale" al piano archiviato
        // e la ripresa selettiva si fermava (cedar-tech AI1, Revisione Conforme).
        if(key==='__id' && typeof x==='string' && /^[0-9a-f-]{36}$/i.test(x) && /\.operators\[\d+\]\.__id$/.test(next)) {
          ids.set(x,next);
        }
        visit(x,next);
      }
    };
    visit(value);
    // L'id di una transizione e' identita' generata nelle sue posizioni strutturali:
    // transitions, paths, percorsi e come chiave di weightDistribution (workflow_split).
    // Altrove (body, tagId...) una stringa uguale resta letterale.
    // Senza, lo stesso split ricompilato non era mai uguale (sunrise-energy).
    const transitionPath=/(?:\.percorsi\[\d+\]\.nodo\.id|\.attributes\.(?:transitions|paths)\[\d+\]\.id)$/;
    const key=(k,path)=>ids.has(k)?`<generated:${ids.get(k)}>`
      :transitionIds.has(k) && /\.extras\.weightDistribution$/.test(path)?`<transition:${transitionIds.get(k)}>`:k;
    const replace=(v,path='')=>{
      if(typeof v==='string' && ids.has(v))return `<generated:${ids.get(v)}>`;
      if(typeof v==='string' && transitionIds.has(v) && transitionPath.test(path))return {generatedTransition:transitionIds.get(v)};
      if(Array.isArray(v))return v.map((x,i)=>replace(x,`${path}[${i}]`));
      // I piani archiviati prima del 22/12/2026 hanno task senza scadenza; oggi il compilatore mette
      // un giorno. Senza, uno spec vecchio ricompilato risulterebbe cambiato.
      if(v?.type==='task-notification' && v.attributes && v.attributes.dueDate===undefined)v={...v,attributes:{...v.attributes,dueDate:'1440'}};
      if(v && typeof v==='object')return Object.fromEntries(Object.keys(v).map(k=>[key(k,path),replace(v[k],`${path}.${k}`)]).sort(([a],[b])=>a<b?-1:a>b?1:0));
      return v;
    };
    return JSON.stringify(replace(value));
}

export function sameCompiledWorkflow(left,right) {
  return normalizedCompiledWorkflow(left)===normalizedCompiledWorkflow(right);
}
