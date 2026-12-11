import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
// The client lock (scripts/lock.sh) needs flock(1) and /proc: Linux only, like the hosts the engine runs on.
const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) and /proc: the client lock runs on Linux only';
const ROOT=fileURLToPath(new URL('../',import.meta.url)).replace(/\/$/,'');
const { eseguiScrittura }=await import(ROOT+'/src/ghl/scrittura.mjs');
const { acquireRunLock }=await import(ROOT+'/src/run/run-lock.mjs');
test('candidate #5 ordinary PUT must not write while a live trigger is active',async()=>{
 const location='syntheticlocation001',id='workflow001';let writes=0,denied=null;
 const doc={id,type:'workflow',name:'Synthetic',status:'draft',locationId:location,version:1,workflowData:{templates:[]}};
 const chiama=async(method,path)=>{
  if(path.includes('/list?'))return {rows:[{id,name:'Synthetic',status:'draft',type:'workflow'}],hasMore:false};
  if(path.includes('/trigger?'))return {ok:true,status:200,data:{triggers:[{id:'trigger001',active:true,workflowId:id}]}};
  return doc;
 };
 try{await eseguiScrittura({metodo:'PUT',path:`/workflow/${location}/${id}`,leggi:{doc:true},corpo:()=>({...doc,status:'draft'})},{location,leggiIdentita:async()=>({}),chiama,scrivi:async()=>{writes++;return {};}});}catch(error){denied=error;}
 assert.equal(writes,0);assert.ok(denied,'active trigger must deny mutation');
});
test('candidate #8 marker release failure must still release the owned client lock',{ skip: SOLO_LINUX },()=>{
 const root=mkdtempSync(join(tmpdir(),'council-repair2-lock-'));
 const env={};for(const k of ['GHL_RUN_LOCK_OWNER','GHL_RUN_LOCK_MARKER_PID','GHL_RUN_LOCK_MARKER_TOKEN','PATH'])env[k]=process.env[k];
 let release;
 try{
  for(const k of ['GHL_RUN_LOCK_OWNER','GHL_RUN_LOCK_MARKER_PID','GHL_RUN_LOCK_MARKER_TOKEN'])delete process.env[k];
  mkdirSync(join(root,'scripts'));copyFileSync(ROOT+'/scripts/lock.sh',join(root,'scripts/lock.sh'));
  release=acquireRunLock({root,client:'synthetic',phase:'offline-candidate'});
  const bin=join(root,'deny');mkdirSync(bin);writeFileSync(join(bin,'flock'),'#!/bin/sh\nif [ "$1" = -w ]; then exit 1; fi\nexec /usr/bin/flock "$@"\n',{mode:0o755});process.env.PATH=bin+':'+env.PATH;
  assert.throws(release);
  assert.equal(existsSync(join(root,'.locks/clienti/synthetic.d')),false);
 }finally{
  process.env.PATH=env.PATH;
  try{release?.();}catch{}
  for(const[k,v]of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v;
  rmSync(root,{recursive:true,force:true});
 }
});
