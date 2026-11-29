import {createHash} from 'node:crypto';
import sanitize from 'sanitize-html';
import {safeMenuHandle} from './media.mjs';
import {normalizeBulkRules,bulkProduct} from './bulk-rules.mjs';
import {VARIANT_FIELDS,planMetafields,quantityUpdates,snapshotFields,variantSnapshot,collectionSources} from './fidelity.mjs';
const FIELDS=['description','vendor','type','tags','category','seo','variants','images','inventory','cost','metafields'];
const text=(x,n=255)=>String(x??'').slice(0,n);
const validHandle=/^[a-z0-9][a-z0-9-]{0,254}$/;
const handle=x=>{if(typeof x!=='string'||!validHandle.test(x))throw Error('Invalid handle: '+x);return x};
const dict=x=>x&&typeof x==='object'&&!Array.isArray(x)?x:{};
const pick=(map,key,fallback)=>Object.hasOwn(map,key)?String(map[key]):fallback;
const html=x=>sanitize(x||'',{allowedTags:sanitize.defaults.allowedTags.concat(['img']),allowedAttributes:{a:['href','title'],img:['src','alt','width','height']},allowedSchemes:['https','mailto'],allowProtocolRelative:false});
const optionKey=v=>JSON.stringify((v.optionValues||[]).map(o=>[o.optionName,o.name]).sort((a,b)=>a[0].localeCompare(b[0])));
const slug=s=>createHash('sha256').update(s).digest('hex').slice(0,10);
export function normalizeRules(raw){
  const fields=Array.isArray(raw.fields)?[...new Set(raw.fields)]:[];
  if(fields.some(f=>!FIELDS.includes(f)))throw Error('Unknown field selection');
  const mode=raw.mode||'skip';
  if(!['skip','merge','overwrite','duplicate'].includes(mode))throw Error('Unknown conflict mode');
  const pricePct=Number(raw.pricePct??0);
  if(!Number.isFinite(pricePct)||pricePct< -100||pricePct>10000)throw Error('Price adjustment must be between -100 and 10000 percent');
  if((fields.includes('inventory')||fields.includes('cost'))&&!fields.includes('variants'))throw Error('Inventory and cost require variant import');
  const variantFields=Array.isArray(raw.variantFields)?[...new Set(raw.variantFields)]:['price','compareAtPrice','sku','barcode'];
  if(variantFields.some(f=>!VARIANT_FIELDS.includes(f)))throw Error('Unknown variant field');
  const fxRate=Number(raw.fxRate??1);if(!Number.isFinite(fxRate)||fxRate<=0||fxRate>1000000)throw Error('Invalid currency conversion rate');
  const recordRules=normalizeRecordRules(raw.recordRules,fields,variantFields),assetRules=normalizeAssetRules(raw.assetRules),bulkRules=normalizeBulkRules(raw.bulkRules);
  const selection=v=>v==='all'?'all':Array.isArray(v)?[...new Set(v.map(String))]:[];
  return {fields,mode,pricePct,variantFields,recordRules,assetRules,bulkRules,fxRate,automatedCollections:raw.automatedCollections===true,products:selection(raw.products),excludedProducts:selection(Array.isArray(raw.excludedProducts)?raw.excludedProducts:[]),collections:selection(raw.collections),assets:selection(raw.assets),menus:selection(raw.menus),imageMode:raw.imageMode==='append'?'append':'preserve',vendorMap:dict(raw.vendorMap),typeMap:dict(raw.typeMap),collectionMap:dict(raw.collectionMap),locationMap:dict(raw.locationMap),categoryMap:dict(raw.categoryMap),skuPrefix:text(raw.skuPrefix,50),rights:raw.rights===true,currencyConfirmed:raw.currencyConfirmed===true,title:raw.title===true};
}
// Record overrides may narrow global field permissions, never widen them.
export function normalizeRecordRules(raw,fields,variantFields){
  if(raw==null)return {};
  if(typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length>5000)throw Error('Invalid individual product overrides');
  const out=[];
  for(const [id,item] of Object.entries(raw)){
    if(!id||id.length>255||!item||typeof item!=='object'||Array.isArray(item))throw Error('Invalid product override');
    const mode=item.mode||'inherit';
    if(!['inherit','skip','exclude','merge','overwrite','duplicate'].includes(mode))throw Error('Invalid individual conflict action');
    const entry={mode};
    for(const [key,allowed] of [['fields',fields],['variantFields',variantFields]])if(item[key]!==undefined){
      if(!Array.isArray(item[key])||item[key].some(f=>!allowed.includes(f)))throw Error('Individual product override must use selected global fields');
      entry[key]=[...new Set(item[key])];
    }
    if(entry.fields&&!entry.fields.includes('variants')&&entry.fields.some(f=>['inventory','cost'].includes(f)))throw Error('Individual stock/cost overrides require variants');
    if(item.targetId!==undefined&&item.targetId!==null){
      if(typeof item.targetId!=='string'||!/^gid:\/\/shopify\/Product\/\d+$/.test(item.targetId))throw Error('Invalid destination product ID');
      if(!['merge','overwrite','skip'].includes(mode))throw Error('Choose a matching action for the destination product');
      entry.targetId=item.targetId;
    }
    if(item.title===false)entry.title=false;
    out.push([id,entry]);
  }
  return Object.fromEntries(out);
}
export function normalizeAssetRules(raw){
  if(raw==null)return {};
  if(typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length>500)throw Error('Invalid media overrides');
  const entries=[];for(const [id,v] of Object.entries(raw)){
    if(!id||id.length>255||!v||typeof v!=='object'||Array.isArray(v))throw Error('Invalid media override');
    const entry={};for(const [key,max] of [['group',100],['heading',200],['cta',100],['link',1000]])if(v[key]!==undefined)entry[key]=text(v[key],max);
    if(v.device!==undefined){if(!['desktop','mobile'].includes(v.device))throw Error('Invalid media device');entry.device=v.device;}
    if(v.order!==undefined){if(!Number.isInteger(v.order)||v.order<1||v.order>10000)throw Error('Invalid slide order');entry.order=v.order;}
    entries.push([id,entry]);
  }return Object.fromEntries(entries);
}
const has=(selection,id)=>selection==='all'||selection.includes(id);
const price=(v,pct,fx=1)=>{if(v==null||v==='')return undefined;const n=Number(v)*fx*(1+pct/100);if(!Number.isFinite(n)||n<0||n>999999999)throw Error('Invalid adjusted price');return n.toFixed(2)};
export function createPlan(scan,raw,destination,mappings={}){
  const rules=normalizeRules(raw),warnings=[...scan.warnings],operations=[],conflicts=[];
  if(!rules.rights)throw Error('Confirm authorization to reuse source data');
  if(['csv','backup'].includes(scan.platform)&&rules.fields.some(f=>['inventory','cost','metafields'].includes(f)))throw Error('File sources cannot import inventory, cost or private metafields');
  if(!rules.currencyConfirmed&&(rules.fields.includes('variants')||rules.fields.includes('cost')))throw Error('Confirm price currency and adjustment');
  if((rules.fields.includes('inventory')||rules.fields.includes('cost')||rules.fields.includes('metafields'))&&!scan.currency)throw Error('Inventory and cost require an authorized source');
  if(rules.fields.includes('cost')&&scan.currency!==destination.currency)throw Error('Cost import requires matching currencies');
  if(scan.currency&&scan.currency!==destination.currency&&rules.fields.includes('variants')&&rules.variantFields.some(x=>['price','compareAtPrice'].includes(x))&&rules.fxRate===1)warnings.push('Source and destination currency differ; a multiplier of 1 was explicitly selected.');
  const existingById=new Map(destination.products.map(p=>[p.id,p]));
  const byHandle=new Map(destination.products.map(p=>[p.handle,p]));
  const bySku=new Map(),byBarcode=new Map();
  for(const p of destination.products)for(const v of p.variants||[]){
    for(const [index,key] of [[bySku,v.sku],[byBarcode,v.barcode]])if(key){const a=index.get(key)||new Set();a.add(p.id);index.set(key,a)}
  }
  const reserved=new Set(byHandle.keys()),matched=new Set(),eligible=new Set();
  const baseRules=rules;
  for(const original of scan.products.filter(p=>has(rules.products,p.id)&&!rules.excludedProducts.includes(p.id))){
    const bulk=bulkProduct(original,baseRules);if(bulk.excluded)continue;const p=bulk.product;
    const override=Object.hasOwn(baseRules.recordRules,p.id)?baseRules.recordRules[p.id]:null;
    if(override?.mode==='exclude')continue;
    const rules={...baseRules,...(override||{}),pricePct:bulk.pricePct,mode:override?.mode&&override.mode!=='inherit'?override.mode:baseRules.mode};
    const conflict=(reason,extra={})=>conflicts.push({kind:'product',sourceId:p.id,title:p.title,reason,...extra});
    if(p.incomplete){conflict(p.incompleteReason||'Source data incomplete');continue}
    if(rules.fields.includes('inventory')&&p.inventoryUnsupported){conflict(p.inventoryUnsupported);continue}
    const mapped=Object.hasOwn(mappings,p.id)?existingById.get(mappings[p.id]):undefined;
    const candidates=new Set();
    for(const v of p.variants||[])for(const [index,key] of [[bySku,v.sku],[byBarcode,v.barcode]])if(key)for(const id of index.get(key)||[])candidates.add(id);
    const exact=byHandle.get(p.handle);if(exact)candidates.add(exact.id);
    const candidateInfo=[...new Set([...candidates,...(mapped?[mapped.id]:[])])].map(id=>existingById.get(id)).filter(Boolean).map(x=>({id:x.id,title:x.title,handle:x.handle}));
    const manual=override?.targetId?existingById.get(override.targetId):null;
    if(override?.targetId&&!manual){conflict('Selected destination product is no longer available');continue}
    if(!manual&&!mapped&&rules.mode!=='duplicate'&&candidates.size>1){conflict('Ambiguous SKU, barcode or handle match',{candidates:candidateInfo});continue}
    const target=manual||mapped||(candidates.size===1?existingById.get([...candidates][0]):undefined);
    if(!manual&&mapped&&[...candidates].some(id=>id!==mapped.id)&&rules.mode!=='duplicate'){conflict('Prior source mapping conflicts with a different destination match',{candidates:candidateInfo});continue}
    if(target&&rules.mode==='skip'){operations.push({kind:'product',action:'skip',sourceId:p.id,title:p.title,targetId:target.id,handle:target.handle});eligible.add(p.id);continue}
    const isNew=!target||rules.mode==='duplicate';
    if(!isNew&&(matched.has(target.id)||target.incomplete)){conflict('Destination match duplicated or incomplete',{candidates:candidateInfo});continue}
    if(!isNew)matched.add(target.id);
    let productHandle=isNew?p.handle:target.handle;
    if(isNew&&(typeof productHandle!=='string'||!validHandle.test(productHandle))){
      const base=String(p.handle||p.title).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,244).replace(/^-+|-+$/g,'');
      productHandle=(base||'product')+'-'+slug(scan.source+p.id);
      warnings.unshift('Destination handle for '+p.title+': '+productHandle);
    }
    if(isNew&&reserved.has(productHandle)){
      if(rules.mode!=='duplicate'){conflict('Destination handle reserved');continue}
      productHandle=handle(productHandle.slice(0,238)+'-clone-'+slug(scan.source+p.id));
      if(reserved.has(productHandle)){conflict('Duplicate copy already exists');continue}
    }
    if(isNew)reserved.add(productHandle);
    const f=new Set(rules.fields),vf=new Set(rules.variantFields),input={},variantUpdates=[],inventoryUpdates=[],variantMetadata=[];
    if(isNew){Object.assign(input,{title:text(p.title),handle:productHandle,status:'DRAFT'})}else if(rules.title)input.title=text(p.title);
    if(f.has('description'))input.descriptionHtml=html(p.descriptionHtml);
    if(f.has('vendor'))input.vendor=text(pick(rules.vendorMap,p.vendor,p.vendor));
    if(f.has('type'))input.productType=text(pick(rules.typeMap,p.productType,p.productType));
    if(f.has('tags'))input.tags=rules.mode==='merge'&&!isNew?[...new Set([...(target.tags||[]),...p.tags])]:p.tags;
    if(f.has('category')){
      const category=pick(rules.categoryMap,original.category||original.productType,p.category||'');
      if(category){if(!/^gid:\/\/shopify\/TaxonomyCategory\/[a-z0-9-]+$/i.test(category))throw Error('Invalid taxonomy category ID');input.category=category}
    }
    if(f.has('seo')&&p.seo)input.seo={title:text(p.seo.title,70),description:text(p.seo.description,320)};
    if(isNew&&f.has('images')&&p.images.length){if(p.images.length>250){conflict('More than 250 images; split media import');continue}input.files=p.images.map(i=>({originalSource:i.url,alt:text(i.alt),contentType:'IMAGE'}));}
    const appendImages=!isNew&&f.has('images')&&p.images.length&&rules.imageMode==='append'?p.images.map(i=>({originalSource:i.url,alt:text(i.alt),contentType:'IMAGE'})):[];
    if(!isNew&&f.has('images')&&p.images.length&&!appendImages.length)warnings.push('Existing product images preserved: '+p.handle);
    if(appendImages.length>250){conflict('Too many images for a single append operation');continue;}
    if(isNew&&!f.has('variants'))warnings.push('Draft will use Shopify default variant; no source prices or inventory imported: '+p.handle);
    if(f.has('variants')&&isNew&&p.variants.length){
      if(p.options.length>3||p.variants.length>250){conflict('Variant or option count exceeds safe per-product limit');continue}
      input.productOptions=p.options.map(o=>({name:o.name,position:o.position,values:o.values.map(name=>({name}))}));
      input.variants=p.variants.map(v=>{
        if(v.optionValues.some(o=>!o.name||!o.optionName))throw Error('Invalid option values for '+p.handle);
        const x={optionValues:v.optionValues};
        if(vf.has('price')&&v.price!=null)x.price=price(v.price,rules.pricePct,rules.fxRate);
        if(vf.has('compareAtPrice')&&v.compareAtPrice!=null)x.compareAtPrice=price(v.compareAtPrice,rules.pricePct,rules.fxRate);
        if(vf.has('sku')&&v.sku!=null)x.sku=text(rules.skuPrefix+v.sku);
        if(vf.has('barcode')&&v.barcode)x.barcode=v.barcode;
        if(vf.has('shipping')&&v.shipping){x.inventoryItem=Object.fromEntries(Object.entries(v.shipping).filter(([k,val])=>val!=null));if(v.taxable!=null)x.taxable=v.taxable;if(v.inventoryPolicy)x.inventoryPolicy=v.inventoryPolicy;}
        if(f.has('images')&&v.imageId){const i=p.images.find(i=>i.id===v.imageId);if(i)x.file={originalSource:i.url,alt:text(i.alt),contentType:'IMAGE'}}
        if(f.has('inventory')||f.has('cost')){
          x.inventoryItem=x.inventoryItem||{};
          if(f.has('cost')&&v.cost!=null)x.inventoryItem.cost=v.cost;
          if(f.has('inventory')&&v.tracked===true){
            x.inventoryItem.tracked=true;
            const quantities=(v.inventory||[]).map(l=>({locationId:rules.locationMap[l.location],name:'available',quantity:l.quantity}));
            if(quantities.some(q=>!destination.locations.some(l=>l.id===q.locationId)||!Number.isInteger(q.quantity))||new Set(quantities.map(q=>q.locationId)).size!==quantities.length)throw Error('Map each source inventory location to a distinct destination location for '+p.handle);
            if(quantities.length)x.inventoryQuantities=quantities;
          }
        }
        if(f.has('metafields')&&v.metafields?.length)variantMetadata.push({options:v.optionValues,fields:planMetafields(v.metafields,[],rules.mode,warnings,p.handle+' variant')});
        return x;
      });
    }else if(f.has('variants')&&!isNew){
      const destOptions=new Map((target.variants||[]).map(v=>[optionKey(v),v]));
      for(const v of p.variants){
        const found=destOptions.get(optionKey(v));
        if(!found){warnings.push('Unmatched variant preserved/skipped: '+p.handle);continue}
        const update={id:found.id};
        if(vf.has('price')&&v.price!=null)update.price=price(v.price,rules.pricePct,rules.fxRate);
        if(vf.has('compareAtPrice')&&v.compareAtPrice!=null)update.compareAtPrice=price(v.compareAtPrice,rules.pricePct,rules.fxRate);
        if(vf.has('sku')&&v.sku!=null)update.inventoryItem={sku:text(rules.skuPrefix+v.sku)};
        if(vf.has('barcode')&&v.barcode)update.barcode=v.barcode;
        if(vf.has('shipping')&&v.shipping){update.inventoryItem={...update.inventoryItem,...Object.fromEntries(Object.entries(v.shipping).filter(([k,val])=>val!=null))};if(v.taxable!=null)update.taxable=v.taxable;if(v.inventoryPolicy)update.inventoryPolicy=v.inventoryPolicy;}
        if(f.has('cost')&&v.cost!=null)update.inventoryItem={...update.inventoryItem,cost:v.cost};
        if(f.has('inventory'))inventoryUpdates.push(...quantityUpdates(v,found,destination.locations,rules.locationMap));
        if(f.has('metafields')&&v.metafields?.length)variantMetadata.push({id:found.id,options:v.optionValues,fields:planMetafields(v.metafields,found.metafields,rules.mode,warnings,p.handle+' variant')});
        if(Object.keys(update).length>1)variantUpdates.push(update);
      }
      if(inventoryUpdates.length)warnings.push('Stock will change only if destination quantities still match preview: '+p.handle);
    }
    const metafields=f.has('metafields')?planMetafields(p.metafields,isNew?[]:target.metafields,rules.mode,warnings,p.handle):[];
    const before=isNew?null:{product:snapshotFields(target,input),variants:variantUpdates.map(v=>variantSnapshot(target.variants.find(x=>x.id===v.id),v)),quantities:inventoryUpdates.map(q=>({...q,quantity:q.changeFromQuantity,changeFromQuantity:q.quantity}))};
    operations.push({kind:'product',action:isNew?'create':'update',sourceId:p.id,title:p.title,handle:productHandle,targetId:isNew?null:target.id,expected:isNew?null:target.updatedAt,input,appendImages,variantUpdates,quantityUpdates:inventoryUpdates,metafields,variantMetadata,before});
    eligible.add(p.id);
  }
  const byCollection=new Map(destination.collections.map(c=>[c.handle,c]));
  const usedCollections=new Set();
  for(const c of scan.collections.filter(c=>has(rules.collections,c.id))){
    const mapped=pick(rules.collectionMap,c.handle,c.handle);
    if(mapped==='')continue;
    const h=handle(mapped),target=byCollection.get(h);
    if(target?.automated){conflicts.push({title:c.title,reason:'Destination collection is automated; no manual membership write'});continue}
    if(usedCollections.has(h)){conflicts.push({title:c.title,reason:'Multiple source collections map to the same handle; import separately'});continue}
    usedCollections.add(h);
    const automated=!target&&rules.automatedCollections&&Object.keys(rules.vendorMap).length===0&&Object.keys(rules.typeMap).length===0?collectionSources(c.ruleSet):null;
    if(c.ruleSet&&!automated)warnings.push('Automated collection recreated as manual: '+c.title);
    if(automated)warnings.push('Automated collection can include matching existing destination products: '+c.title);
    const memberIds=c.members.filter(id=>eligible.has(id));
    if(c.members.length>memberIds.length)warnings.push('Collection '+c.title+': '+(c.members.length-memberIds.length)+' source members not selected or unresolved.');
    const input={title:text(c.title),handle:h,descriptionHtml:html(c.descriptionHtml)};
    if(rules.fields.includes('seo')&&c.seo)input.seo={title:text(c.seo.title,70),description:text(c.seo.description,320)};
    if(c.sortOrder)input.sortOrder=c.sortOrder;
    if(automated)input.sources=automated;
    if(rules.fields.includes('images')&&c.image)input.image={src:c.image.url,altText:text(c.image.alt)};
    operations.push({kind:'collection',action:target?'merge':'create',sourceId:c.id,title:c.title,handle:h,targetId:target?.id,memberIds:automated?[]:memberIds,input,automated:!!automated,metafields:rules.fields.includes('metafields')?planMetafields(c.metafields,target?.metafields,rules.mode,warnings,c.handle):[]});
  }
  const assetOrder=(a,i)=>Object.hasOwn(rules.assetRules,a.id)?rules.assetRules[a.id].order??i+1:i+1;
  for(const {asset:a,order} of scan.assets.map((asset,i)=>({asset,order:assetOrder(asset,i)})).filter(({asset})=>has(rules.assets,asset.id)).sort((a,b)=>a.order-b.order)){
    const m={...a,...(Object.hasOwn(rules.assetRules,a.id)?rules.assetRules[a.id]:{})};
    operations.push({kind:'asset',action:'create',title:a.alt||a.url,sourceId:a.id,assetMetadata:{kind:a.kind,group:m.group,device:m.device,heading:text(m.heading,200),cta:text(m.cta,100),link:text(m.link,1000),order},input:{originalSource:a.url,alt:text(a.alt),contentType:'IMAGE'}});
  }
  const sourceHandles=Object.fromEntries([...scan.products.map(p=>['products:'+p.handle,p.id]),...scan.collections.map(c=>['collections:'+c.handle,c.id])]);
  const existingMenuHandles=new Set((destination.menus||[]).map(m=>m.handle));
  for(const menu of (scan.menus||[]).filter(m=>has(rules.menus,m.id))){const menuHandle=safeMenuHandle(menu.handle);if(existingMenuHandles.has(menuHandle)){conflicts.push({title:menu.title,reason:'Imported menu handle already exists; existing menus are never overwritten'});continue}existingMenuHandles.add(menuHandle);operations.push({kind:'menu',action:'create',sourceId:menu.id,title:menu.title,handle:menuHandle,items:menu.items,input:{title:menu.title,handle:menuHandle}});}
  if(operations.length===0&&!conflicts.length)throw Error('No eligible records selected');
  return {source:scan.source,publicOrigin:scan.publicOrigin||scan.source,sourceHandles,rules,operations,conflicts,warnings:[...new Set(warnings)],destinationCurrency:destination.currency};
}
