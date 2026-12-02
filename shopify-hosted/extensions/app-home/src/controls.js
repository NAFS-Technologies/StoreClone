import {translate} from './i18n.js';
import {sourceIdentity} from './values.js';
export function matches(row,query){
 const q=String(query||'').trim().toLowerCase();
 return !q||[row.title,row.handle,row.input?.vendor,row.input?.productType,row.issue,...(row.input?.variants||[]).map(v=>v.inventoryItem?.sku)].some(v=>String(v||'').toLowerCase().includes(q));
}
export function nextBatch(plan,limit=250,blocked=[]){
 const denied=new Set(blocked.filter(r=>r[0]===plan.origin&&r[1]==='product').map(r=>r[2]));
 const eligible=plan.products.filter(p=>p.input&&!p.issue&&!p.existingId&&!denied.has(String(p.sourceId??p.handle))).slice(0,limit);
 const keep=new Set(eligible.map(p=>p.handle));return new Set(plan.products.filter(p=>!keep.has(p.handle)).map(p=>p.handle));
}
export function mappingSuggestions(plan){
 const norm=v=>String(v||'').normalize('NFKC').trim().toLowerCase();
 const result=[];
 for(const [field,values] of [['vendor',plan.target.vendors],['productType',plan.target.types]]){
   const index=new Map();
   for(const v of values||[]){const k=norm(v),a=index.get(k)||[];a.push(v);index.set(k,a)}
   for(const v of new Set(plan.products.map(p=>p.input?.[field]).filter(Boolean))){
     const a=index.get(norm(v));if(a?.length===1&&a[0]!==v)result.push({field,source:v,target:a[0]});
   }
 }
 return result.slice(0,100);
}
export function transformPlan(plan,{markup=0,vendor='',type='',fields={},suggestions=false}={}){
 const multiplier=1+Number(markup)/100;
 if(!Number.isFinite(multiplier)||multiplier<0.01||multiplier>11)throw Error(translate('priceRange'));
 const maps={vendor:new Map(),productType:new Map()};
 if(suggestions)for(const s of mappingSuggestions(plan))maps[s.field].set(s.source,s.target);
 const products=plan.products.map(r=>{
   if(!r.input)return r;
   const input={...r.input,variants:r.input.variants?.map(v=>({...v}))};
   if(fields.description===false)delete input.descriptionHtml;
   if(fields.vendor===false)delete input.vendor;
   else if(vendor||maps.vendor.has(input.vendor))input.vendor=vendor||maps.vendor.get(input.vendor);
   if(type||maps.productType.has(input.productType))input.productType=type||maps.productType.get(input.productType);
   if(fields.tags===false)delete input.tags;
   if(fields.images===false){delete input.files;for(const v of input.variants||[])delete v.file;}
   if(multiplier!==1)for(const v of input.variants||[])for(const k of ['price','compareAtPrice'])if(v[k]!=null){
     const n=Number(v[k])*multiplier;if(!Number.isFinite(n)||n<0||n>999999999)return {...r,input:undefined,issue:translate('tx')};
     v[k]=n.toFixed(2);
   }
   return {...r,input};
 });
 const collections=fields.collections===false?[]:plan.collections.map(r=>r.input&&fields.images===false?{...r,input:{...r.input,image:undefined}}:r);
 return {...plan,products,collections};
}

export function collectionsOnly(plan,{all=false}={}){
 const deps=new Map();
 for(const p of plan.products){
  if(!p.existingId||p.issue)continue;
  const sourceId=p.sourceId??p.handle;
  if(plan.platform==='woocommerce'&&plan.target.productMappings?.get(sourceIdentity(plan.origin,sourceId))?.id!==p.existingId)continue;
  deps.set(p.handle,{handle:p.handle,destinationHandle:p.destinationHandle,existingId:p.existingId,sourceId});
 }
 const candidates=plan.collections.map(c=>!c.input?c:c.handles.some(h=>!deps.has(h))?{...c,input:undefined,issue:translate('memberDeps'),needsReview:true}:c);
 const ready=candidates.filter(c=>c.input&&!c.issue),collections=all?candidates:ready.slice(0,250);
 const warnings=[...plan.warnings];if(!all&&candidates.some(c=>c.issue))warnings.push(translate('memberDeps'));
 return {...plan,products:[],collections,dependencies:[...deps.values()],warnings};
}
