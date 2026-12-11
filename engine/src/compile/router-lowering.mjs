import { A, uid } from '../ghl/wf-schema.mjs';
const INVERSI = new Map([['==','!='],['!=','=='],['index-of-true','index-of-false'],['index-of-false','index-of-true'],['has_value','has_no_value'],['has_no_value','has_value']]);
export class RouterLoweringError extends Error {
 constructor(message) { super(message); this.code = 'ROUTER_LOWERING_UNPROVEN'; }
}
export function inverseRouterCondition(condition) {
 const inverse=INVERSI.get(condition.conditionOperator);
 if(!inverse) throw new RouterLoweringError(`Router: inversione non governata per ${condition.conditionOperator}`);
 return {...condition,id:uid(),conditionOperator:inverse};
}
/**
 * Preserve the ordered decision list with nine source branches and one continuation.
 * NOT(any previous branch) = AND of negated conjunctions: each segment is their OR.
 * No source action is duplicated. Legacy router OR segments need independent evidence.
 */
export function lowerRouter(options,{allowDisjunctiveSegments=false}={}) {
 const {rami=[],name}=options;
 if(rami.length<=10) return A.ramifica(options);
 const coda=rami.length-9*Math.ceil((rami.length-10)/9);
 const build=offset=>{
  if(rami.length-offset<=10) return A.ramifica({...options,rami:rami.slice(offset),name:offset?`${name} — continua ${offset+1}`:name});
  const group=rami.slice(offset,offset+9);
  const segments=group.map(branch=>{
   if(!branch.condizioni?.length) throw new RouterLoweringError(`Router ${name}: ramo senza predicati governati`);
   const sposta=`Spostalo fra gli ultimi ${coda} rami, che non si negano, o riduci i rami a dieci`;
   if(branch.segmenti) throw new RouterLoweringError(`Router ${name}: il ramo "${branch.nome}" ha condizioni in OR, e la continuazione oltre dieci rami sa negare solo un AND. ${sposta}`);
   // day_week == si negherebbe in !=, operatore mai provato su date_time.
   if(branch.condizioni.some(c=>c.conditionType==='date_time')) throw new RouterLoweringError(`Router ${name}: il ramo "${branch.nome}" confronta giorno o ora (date_time), e la continuazione oltre dieci rami dovrebbe negarlo con un operatore mai provato. ${sposta}`);
   if(branch.condizioni.length>1&&!allowDisjunctiveSegments) throw new RouterLoweringError(`Router ${name}: la continuazione richiede segmenti OR non ancora provati sul router legacy`);
   return {id:uid(),operator:branch.condizioni.length>1?'or':'and',conditions:branch.condizioni.map(inverseRouterCondition)};
  });
  return A.ramifica({...options,name:offset?`${name} — continua ${offset+1}`:name,rami:[...group,{
   nome:`Nessuna delle condizioni ${offset+1}–${offset+9}`,segmenti:segments,passi:[build(offset+9)]
  }]});
 };
 return build(0);
}
