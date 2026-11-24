import {matchesFields,matchesVariant} from './fidelity.mjs';
export function incrementalPlan(plan){
  const operations=plan.operations.map(op=>{
    if(op.kind!=='product'||op.action!=='update'||!op.before)return op;
    const input=Object.fromEntries(Object.entries(op.input||{}).filter(([k,v])=>!matchesFields({[k]:op.before.product[k]},{[k]:v})));
    const priorVariants=new Map(op.before.variants.map(v=>[v.id,v]));
    const variantUpdates=(op.variantUpdates||[]).filter(v=>{
      const prior=priorVariants.get(v.id);if(!prior)return true;
      return !matchesVariant({...prior,inventoryItem:{...prior.inventoryItem,unitCost:{amount:prior.inventoryItem?.cost}}},v);
    });
    if(!Object.keys(input).length&&!variantUpdates.length&&!op.quantityUpdates?.length&&!op.appendImages?.length&&!op.metafields?.length&&!op.variantMetadata?.some(x=>x.fields.length))return {...op,action:'skip',input:{},variantUpdates:[],quantityUpdates:[]};
    return {...op,input,variantUpdates,before:{...op.before,product:Object.fromEntries(Object.entries(op.before.product).filter(([k])=>Object.hasOwn(input,k))),variants:op.before.variants.filter(v=>variantUpdates.some(x=>x.id===v.id))}};
  });
  return {...plan,operations};
}
