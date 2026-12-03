import {translate} from './i18n.js';
import {fingerprint,positiveId} from './values.js';
import {appendCustomerProof,startCustomerProof,verifyPartialCustomerProof} from './customer-resume-proof.js';

const active = (typeof STORECLONE_SINGLE_PAGE==='undefined'||STORECLONE_SINGLE_PAGE)&&new WeakMap();

export function observeCustomerOwner(plan,id){
 const state=active.get(plan);
 if(state)state.owner=id;
}

export async function createCustomerWitness(plan,key){
 const {entity,page,sourceFingerprint}=plan;
 const {runId,requireExistingCursor}=plan.settledCustomerWitness;
 const held=()=>Error(translate('z4k'));
 if(!['customers','customer_merge'].includes(entity)||!positiveId(page)||page>10000||
  typeof runId!=='string'||! /^[a-f0-9-]{16,80}$/.test(runId)||
  typeof sourceFingerprint!=='string'||! /^[a-f0-9]{64}$/.test(sourceFingerprint)||
  key!==await fingerprint([runId,entity,page]))throw held();
 const scoped={...plan},state={owner:undefined};
 active.set(scoped,state);
 const initial=await startCustomerProof(runId,entity,page,sourceFingerprint);
 return {plan:scoped,requireExistingCursor:requireExistingCursor===true,start:cursor=>({...cursor,customerProof:initial}),
  reset(){state.owner=undefined},
  async verify(cursor,resolve){
   if(!cursor.customerProof&&!cursor.outcomes.length)return;
   await verifyPartialCustomerProof(runId,entity,page,plan,cursor,resolve);
  },
  async advance(next,row,status,nativeId){
   const owner=nativeId??state.owner;
   const kind=nativeId?(status==='review'?'createdReview':'created'):status==='review'?'review':
    owner==='deferred'?'deferred':'bound';
   if((kind==='deferred'&&entity!=='customer_merge')||(kind==='createdReview'&&entity!=='customers'))throw held();
   return {...next,customerProof:await appendCustomerProof(next.customerProof??initial,row.position,kind,
    kind==='review'||kind==='deferred'?null:owner)};
  },
 };
}
