import {normalizeRules} from './planner.mjs';
import {bulkProduct} from './bulk-rules.mjs';
const selected=(sel,id)=>sel==='all'||sel.includes(id);
const validMoney=x=>x!==undefined&&x!==null&&x!==''&&Number.isFinite(Number(x))&&Number(x)>=0;
export function readiness(scan,raw,destination={locations:[]}){
  const rules=normalizeRules(raw),checkpoints=[],issues=[];
  const issue=(key,label,severity,count,examples=[])=>{checkpoints.push({key,label,severity:count?severity:'pass',count,examples:examples.slice(0,8)})};
  const items=scan.products.filter(p=>selected(rules.products,p.id)&&!rules.excludedProducts.includes(p.id)&&rules.recordRules[p.id]?.mode!=='exclude'&&!bulkProduct(p,rules).excluded);
  const f=new Set(rules.fields),recordFields=p=>new Set(rules.recordRules[p.id]?.fields||rules.fields);
  const incomplete=items.filter(p=>p.incomplete||p.options?.length>3||p.variants?.length>250);
  issue('compatibility','Unsupported or incomplete products','warning',incomplete.length,incomplete.map(p=>p.title));
  const invalidPrices=items.filter(p=>recordFields(p).has('variants')&&(rules.recordRules[p.id]?.variantFields||rules.variantFields).includes('price')&&(p.variants||[]).some(v=>!validMoney(v.price)));
  issue('pricing','Missing or invalid source prices','warning',invalidPrices.length,invalidPrices.map(p=>p.title));
  const noImages=items.filter(p=>recordFields(p).has('images')&&!(p.images||[]).length);
  issue('images','Products without discovered images','warning',noImages.length,noImages.map(p=>p.title));
  for(const [key,label] of [['sku','Duplicate SKUs'],['barcode','Duplicate barcodes']]){
    const counts=new Map();
    for(const p of items)for(const v of p.variants||[])if(v[key])counts.set(v[key],(counts.get(v[key])||0)+1);
    const duplicates=[...counts].filter(([,n])=>n>1);
    issue(key,label,'warning',duplicates.length,duplicates.map(([v,n])=>v+' ('+n+')'));
  }
  const inventory=items.filter(p=>recordFields(p).has('inventory')&&!p.incomplete&&!p.inventoryUnsupported);
  const sourceLocations=new Set(inventory.flatMap(p=>(p.variants||[]).filter(v=>v.tracked===true).flatMap(v=>(v.inventory||[]).map(l=>l.location))));
  const destIds=new Set((destination.locations||[]).map(x=>x.id));
  const missing=[...sourceLocations].filter(id=>!Object.hasOwn(rules.locationMap,id)||!destIds.has(rules.locationMap[id]));
  issue('locations','Inventory locations without a valid destination','blocking',missing.length,missing);
  const shared=inventory.filter(p=>(p.variants||[]).some(v=>{const list=(v.inventory||[]).map(l=>rules.locationMap[l.location]).filter(Boolean);return new Set(list).size!==list.length}));
  issue('stockMapping','Overlapping inventory locations','blocking',shared.length,shared.map(p=>p.title));
  const unavailable=items.filter(p=>recordFields(p).has('inventory')&&p.inventoryUnsupported);
  issue('stock','Products with unsupported tracked stock','warning',unavailable.length,unavailable.map(p=>p.title));
  const invalidCategory=items.filter(p=>{if(!recordFields(p).has('category'))return false;const key=p.category||p.productType,cat=Object.hasOwn(rules.categoryMap,key)?rules.categoryMap[key]:p.category;return !!cat&&!/^gid:\/\/shopify\/TaxonomyCategory\/[a-z0-9-]+$/i.test(cat)});
  issue('taxonomy','Invalid destination taxonomy IDs','blocking',invalidCategory.length,invalidCategory.map(p=>p.title));
  const fileSource=['csv','backup'].includes(scan.platform);
  issue('private','Private fields unavailable in file sources','blocking',fileSource&&['inventory','cost','metafields'].some(k=>f.has(k))?1:0);
  issue('costCurrency','Cost currency differs from destination','blocking',f.has('cost')&&scan.currency&&destination.currency&&scan.currency!==destination.currency?1:0);
  issue('currency','Currency conversion requires review','warning',f.has('variants')&&(!scan.currency||scan.currency!==destination.currency)&&rules.fxRate===1?1:0);
  const active=checkpoints.filter(x=>x.count>0);
  return {selectedProducts:items.length,blocking:active.filter(x=>x.severity==='blocking').length,warnings:active.filter(x=>x.severity==='warning').length,checks:checkpoints,issues};
}
const key=v=>String(v??'').trim().toLowerCase();
function exactUnique(values){const map=new Map();for(const [label,val] of values){const k=key(label);if(!k)continue;if(map.has(k)&&map.get(k)!==val)map.set(k,null);else map.set(k,val)}return map}
export function mappingSuggestions(scan,dest,rules){
  const result=[];
  const suggest=(kind,sources,targets)=>{
    const index=exactUnique(targets);
    for(const [label,id] of sources){if(!label||Object.hasOwn(rules[kind]||{},id))continue;const target=index.get(key(label));if(target&&target!==id)result.push({kind,source:id,sourceLabel:label,destination:target})}
  };
  const distinct=a=>[...new Map(a.map(x=>[x[1],x])).values()];
  suggest('vendorMap',distinct(scan.products.map(p=>[p.vendor,p.vendor])),dest.products.map(p=>[p.vendor,p.vendor]));
  suggest('typeMap',distinct(scan.products.map(p=>[p.productType,p.productType])),dest.products.map(p=>[p.productType,p.productType]));
  suggest('collectionMap',scan.collections.map(c=>[c.handle,c.handle]),dest.collections.map(c=>[c.handle,c.handle]));
  const loc=distinct(scan.products.flatMap(p=>(p.variants||[]).flatMap(v=>(v.inventory||[]).map(l=>[l.name,l.location]))));
  suggest('locationMap',loc,(dest.locations||[]).map(l=>[l.name,l.id]));
  return result.slice(0,500);
}
