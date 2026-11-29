import {normalizeRules} from './planner.mjs';
export function automaticScheduleRules(plan,input){
  if(input.automatic!==true||input.automaticConfirm!==true)throw Error('Explicit automatic synchronization consent is required');
  if(plan.rules?.mode!=='merge'||plan.health?.blocking||plan.conflicts?.length||Object.keys(plan.rules.recordRules||{}).length)throw Error('Automatic sync requires a clean Merge preview with no individual overrides');
  const rules=normalizeRules(plan.rules);
  const targets=Object.fromEntries((plan.operations||[]).filter(o=>o.kind==='product'&&['update','skip'].includes(o.action)&&/^gid:\/\/shopify\/Product\/\d+$/.test(o.targetId||'')).map(o=>[o.sourceId,o.targetId]));
  if(!Object.keys(targets).length||Object.keys(targets).length>5000)throw Error('Automatic sync requires 1–5,000 reviewed matching products');
  const fields=rules.fields.filter(f=>['variants','inventory','cost'].includes(f)),variantFields=rules.variantFields.filter(f=>['price','compareAtPrice'].includes(f));
  if(!fields.includes('variants')||!variantFields.length&&!fields.some(f=>['inventory','cost'].includes(f)))throw Error('Select price, cost or inventory fields in the original preview');
  if(!rules.rights||!rules.currencyConfirmed)throw Error('Confirm source rights and currency first');
  return {...rules,mode:'merge',fields,variantFields,products:Object.keys(targets),excludedProducts:[],collections:[],assets:[],menus:[],imageMode:'preserve',automatedCollections:false,title:false,recordRules:{},assetRules:{},automatic:true,autoTargets:targets};
}
export function autoSyncDecision(plan,saved){
  if(saved?.automatic!==true)return {state:'manual'};
  if(plan.health?.blocking||plan.conflicts?.length)return {state:'blocked',reason:'Resolve readiness checks and conflicts before automatic updates'};
  const critical=new Set(['compatibility','pricing','sku','barcode','stock','currency','locations','stockMapping','costCurrency']);
  if(plan.health?.checks?.some(c=>c.count>0&&critical.has(c.key))||plan.warnings?.some(w=>/Unmatched variant|incomplete|not tracked/i.test(w)))return {state:'blocked',reason:'Source or destination data requires review'};
  const targets=saved.autoTargets||{},ops=plan.operations||[];
  if(!Object.keys(targets).length||ops.length!==Object.keys(targets).length)return {state:'blocked',reason:'Reviewed product membership changed'};
  const seen=new Set();
  for(const op of ops){
    if(op.kind!=='product'||!['skip','update'].includes(op.action)||!Object.hasOwn(targets,op.sourceId)||targets[op.sourceId]!==op.targetId||seen.has(op.sourceId)||Object.keys(op.input||{}).length||op.appendImages?.length||op.metafields?.length||op.variantMetadata?.some(v=>v.fields?.length))return {state:'blocked',reason:'A match or allowed write changed since the reviewed schedule'};
    seen.add(op.sourceId);
    for(const v of op.variantUpdates||[]){
      if(Object.keys(v).some(k=>!['id','price','compareAtPrice','inventoryItem'].includes(k))||Object.keys(v.inventoryItem||{}).some(k=>k!=='cost')||['price','compareAtPrice'].some(k=>Object.hasOwn(v,k)&&!saved.variantFields?.includes(k))||Object.hasOwn(v.inventoryItem||{},'cost')&&!saved.fields?.includes('cost'))return {state:'blocked',reason:'Unexpected variant mutation'};
    }
    if(op.quantityUpdates?.length&&!saved.fields?.includes('inventory')||(op.quantityUpdates||[]).some(q=>!Number.isInteger(q.quantity)||!Number.isInteger(q.changeFromQuantity)))return {state:'blocked',reason:'Stock requires a compare-and-swap snapshot'};
  }
  return ops.some(o=>o.action==='update')?{state:'ready'}:{state:'no_changes',reason:'All reviewed products already match'};
}
export function operationTotals(plan){
  const totals={};for(const o of plan.operations||[])totals[o.kind]=(totals[o.kind]||0)+1;return totals;
}
