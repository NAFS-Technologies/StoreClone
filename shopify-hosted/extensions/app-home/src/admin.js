import {batches,reviewError,sleep,sourceIdentity,sourceMetafield,text as variantIdentifier} from './values.js';
import {translate} from './i18n.js';
import {normalizedCatalogTitle} from './catalog.js';
import {bulkCatalog,createCatalogIndex} from './bulk-read.js';
import {sharedImages} from './media.js';
import {auditProduct,readCollection} from './catalog-audit.js';
// Shopify bulk operations require backend Admin API access.
export const supportsBulkQueries = typeof STORECLONE_DIRECT_API === 'undefined' || !STORECLONE_DIRECT_API;
const DESTINATION = `query Destination {
  shop { name myshopifyDomain primaryDomain { url } currencyCode }
}`;
const PRODUCTS = `query ProductHandles($after: String) {
  products(first: 250, after: $after) {
    nodes { id handle title vendor productType metafield(namespace:"$app",key:"storeclone_source_identity"){value} }
    pageInfo { hasNextPage endCursor }
  }
}`;
const COLLECTIONS = `query CollectionHandles($after: String) {
  collections(first: 250, after: $after) {
    nodes { id handle title metafield(namespace:"$app",key:"storeclone_source_identity"){value} }
    pageInfo { hasNextPage endCursor }
  }
}`;
const VARIANT_IDENTIFIERS = `query WooDuplicateVariants($after: String) {
  productVariants(first: 250, after: $after, sortKey: ID) {
    nodes { id sku barcodes(first:20){nodes{value} pageInfo{hasNextPage}} }
    pageInfo { hasNextPage endCursor }
  }
}`;
const PRODUCT = `query ExistingProduct($handle: String!) {
  productByIdentifier(identifier: {handle: $handle}) { id }
}`;
export {PRODUCT as PRODUCT_BY_HANDLE};
const COLLECTION = `query ExistingCollection($handle: String!) {
  collectionByIdentifier(identifier: {handle: $handle}) { id }
}`;
const CREATE_PRODUCT = `mutation CreateDraft($input: ProductSetInput!) {
  productSet(input: $input, synchronous: true) {
    product { id handle updatedAt }
    userErrors { field message }
  }
}`;
const CREATE_COLLECTION = `mutation CreateCollection($collection: CollectionCreateInput!) {
  collectionCreate(collection: $collection) {
    collection { id handle }
    userErrors { field message }
  }
}`;
export {CREATE_COLLECTION,collectionSources};

export async function adminQuery(query, variables, {retryThrottles = true} = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch('shopify:admin/api/2026-10/graphql.json', {
      method: 'POST',
      body: JSON.stringify({query, variables}),
    });
    if (!response.ok && response.status !== 429) throw new Error(`Shopify returned HTTP ${response.status}.`);
    const {data, errors,extensions} = response.status === 429 ? {} : await response.json();
    if (response.status === 429 || (errors?.length && errors.every(error => error.extensions?.code === 'THROTTLED'))) {
      if (!retryThrottles) break;
      const throttle=extensions?.cost?.throttleStatus,requested=extensions?.cost?.requestedQueryCost;
      const calculated=Number.isFinite(requested)&&Number.isFinite(throttle?.currentlyAvailable)&&throttle?.restoreRate>0?1000*Math.max(0,requested-throttle.currentlyAvailable)/throttle.restoreRate:0;
      const retry=Number(response.headers?.get('retry-after'))*1000;
      await sleep(Math.min(30000,Math.max(300*2**attempt,calculated,Number.isFinite(retry)?retry:0)));
      continue;
    }
    if (errors?.length) throw new Error(errors.map(error => error.message).join(' '));
    if (!data) throw new Error(translate('yy24'));
    return data;
  }
  throw Object.assign(new Error(translate('y28')), {code:'THROTTLED'});
}

async function destinationHandles(query, operation, key, collectTitles) {
  const index=createCatalogIndex(collectTitles),ids=new Set();let pages=0;
  let after = null;
  do {
    const {[key]: connection} = await query(operation, {after});
    if(++pages>2000)throw Error(translate('y29'));
    for(const record of connection.nodes){
      if(ids.has(record.id)||!index.add(record))throw Error(translate('y2a'));
      ids.add(record.id);
    }
    const next = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && (!next || next === after)) throw new Error(`Shopify pagination stalled for ${key}.`);
    after = next;
  } while (after);
  return index.result();
}

export async function readOrderCatalog(query) {
  const {handles,identities}=await destinationHandles(query,PRODUCTS,'products');
  return {products:handles,productMappings:identities};
}

export async function readDiscountCatalog(query) {
  const [{shop}, products, collections]=await Promise.all([
    query(DESTINATION),
    readOrderCatalog(query),
    destinationHandles(query,COLLECTIONS,'collections'),
  ]);
  return {domain:shop.myshopifyDomain,productMappings:products.productMappings,collectionMappings:collections.identities};
}

export function variantBarcodeValues(barcodes){
 const nodes=barcodes?.nodes;
 if(barcodes?.pageInfo?.hasNextPage!==false||!Array.isArray(nodes)||nodes.length>20||nodes.some(row=>!variantIdentifier(row?.value)))return null;
 return nodes.map(row=>row.value);
}

async function readVariantIdentifiers(query,stop) {
  const skus=new Set(),barcodes=new Set(),ids=new Set(),cursors=new Set();
  let after=null;
  do {
    if(stop?.())throw Error(translate('q2b'));
    const {productVariants:{nodes,pageInfo}}=await query(VARIANT_IDENTIFIERS,{after});
    if(!Array.isArray(nodes)||typeof pageInfo?.hasNextPage!=='boolean'||pageInfo.hasNextPage&&!nodes.length)throw Error(translate('y2a'));
    for(const {id,sku,barcodes:connection} of nodes){
      const values=variantBarcodeValues(connection);
      if(!id||ids.has(id)||!values)throw Error(translate('y2a'));
      ids.add(id);
      const skuKey=variantIdentifier(sku);
      if(skuKey)skus.add(skuKey);
      for(const value of values)barcodes.add(variantIdentifier(value));
    }
    after=pageInfo.hasNextPage?pageInfo.endCursor:null;
    if(pageInfo.hasNextPage&&(!after||cursors.has(after)||cursors.size>=2000))throw Error(translate('y2a'));
    if(after)cursors.add(after);
  }while(after);
  return {skus,barcodes};
}

function* wooDuplicateKeys(kind,row) {
  const title=normalizedCatalogTitle(row.title);
  if(title)yield [kind==='product'?'productTitles':'collectionTitles',title];
  if(kind==='product')for(const variant of row.input?.variants||[]){
    const sku=variantIdentifier(variant.inventoryItem?.sku),barcode=variantIdentifier(variant.barcode);
    if(sku)yield ['skus',sku];
    if(barcode)yield ['barcodes',barcode];
  }
}

export function wooDuplicateMatch(index,kind,row) {
  if(index)for(const [group,value] of wooDuplicateKeys(kind,row))if(index[group]?.has(value))return true;
  return false;
}

export function wooSourceConflicts(rows,kind) {
  const first=new Map(),conflicts=new Set();
  for(const row of rows){
    if(!row.input||row.existingId||row.issue)continue;
    for(const [group,value] of wooDuplicateKeys(kind,row)){
      const key=group+':'+value,existing=first.get(key);
      if(!existing)first.set(key,row);
      else if(existing!==row){conflicts.add(existing);conflicts.add(row);}
    }
  }
  return conflicts;
}

export async function readDestination(query = adminQuery, {inventory=false,bulk=false,bulkOptions={},wooDuplicates=false}={}) {
  if(!supportsBulkQueries&&bulk&&bulkOptions.stop?.())throw Error(translate('q2b'));
  const read=async(kind,operation)=>{
    if(supportsBulkQueries&&bulk){
      try{return await bulkCatalog(kind,query,{...bulkOptions,collectTitles:!!wooDuplicates});}
      catch{
        if(bulkOptions.stop?.())throw Error(translate('q2b'));
        bulkOptions.onFallback?.(kind);
      }
    }
    return destinationHandles(query,operation,kind,!!wooDuplicates);
  };
  const [{shop}, products, collections, variantIdentifiers] = await Promise.all([
    query(DESTINATION),
    read('products', PRODUCTS),
    read('collections', COLLECTIONS),
    wooDuplicates&&wooDuplicates!=='collections'?readVariantIdentifiers(query,bulkOptions.stop):null,
  ]);
  const locations=inventory?await destinationLocations(query):[];
  return {name: shop.name, domain: shop.myshopifyDomain, primaryUrl: shop.primaryDomain?.url, currency: shop.currencyCode, products:products.handles,collections:collections.handles,vendors:products.vendors,types:products.types,productMappings:products.identities,collectionMappings:collections.identities,locations,...(wooDuplicates?{wooDuplicates:{productTitles:products.titles,collectionTitles:collections.titles,...variantIdentifiers}}:{})};
}

function checked(payload, key) {
  if (payload.userErrors.length) throw new Error(payload.userErrors.map(error => error.message).join(' '));
  if (!payload[key]?.id) throw new Error(translate('y2b'));
  return payload[key];
}

export async function readMappedCollectionMembers(row,origin,query){
 const identity=sourceIdentity(origin,row.sourceId);
 const {actual,members}=await readCollection(row.existingId,query,10000,(c,previous)=>{
  if(!c.updatedAt||previous&&previous.metafield?.value!==c.metafield?.value||
     c.metafield?.value!==identity&&!(c.metafield===null&&row.legacyTitle)||
     row.legacyTitle&&(c.handle!==row.handle||normalizedCatalogTitle(c.title)!==row.legacyTitle))throw Error(translate('y2c'));
 });
 return {members,linked:actual.metafield?.value===identity};
}

export async function linkSourceIdentity(query,ownerId,value){
 const {metafieldsSet:r}=await query('mutation StoreCloneLinkSource($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){metafields{value} userErrors{field}}}',{
  fields:[{ownerId,...sourceMetafield(value),compareDigest:null}]
 });
 return r?.userErrors?.length===0&&r.metafields?.length===1&&r.metafields[0].value===value;
}

function collectionSources(ids,title,numbered=false){
 const sources=[];
 for(const batch of batches(ids,250))sources.push({source:{
  title:numbered&&ids.length>250?title+' '+(sources.length+1):title,
  targetType:'PRODUCTS',inclusion:{matchType:'ANY',selections:batch.map(productId=>({productId}))}
 }});
 return sources;
}

export async function checkMappingTargets(ids,query,check){
 let offset=0;
 for(const chunk of batches(ids,100)){
  const {nodes}=await query('query StoreCloneCollectionMembers($ids:[ID!]!){nodes(ids:$ids){id ... on Product{handle} ... on HasMetafields{metafield(namespace:"$app",key:"storeclone_source_identity"){value}}}}',{ids:chunk});
  const records=new Map(nodes.filter(Boolean).map(record=>[record.id,record]));
  for(const id of chunk){
   const issue=check(records.get(id),offset++);
   if(issue)return issue;
  }
 }
}

export async function collectionMembershipAction(row,origin,ids,query,approvedMissing,verify){
 if(ids.some(id=>!id))throw Error(translate('yy26'));
 const {members:before,linked}=await readMappedCollectionMembers(row,origin,query),wanted=new Set(ids);
 await verify?.();
 const add=[...wanted].filter(id=>!before.has(id));
 if(!linked&&(!before.size||[...before].some(id=>!wanted.has(id))))throw Error(translate('y2c'));
 if(linked&&!add.length)return null;
 if(approvedMissing&&add.some(id=>!approvedMissing.includes(id))){
  throw reviewError(translate('z6h'));
 }
 if(add.length>2500)throw Error(translate('y2d'));
 const sourcesToCreate=collectionSources(add,'StoreClone additions');
 return async()=>{
  if(!linked){
   if(!await linkSourceIdentity(query,row.existingId,sourceIdentity(origin,row.sourceId)))throw Error(translate('y2c'));
   const fresh=await readMappedCollectionMembers(row,origin,query);
   if(!fresh.linked||fresh.members.size!==before.size||[...before].some(id=>!fresh.members.has(id)))throw Error(translate('y2c'));
  }
  if(add.length){
   const {collectionUpdate:r}=await query('mutation MergeCollectionMembers($collection:CollectionUpdateInput!){collectionUpdate(collection:$collection){collection{id} job{id done} userErrors{field}}}',{collection:{id:row.existingId,sourcesToCreate}});
   if(r?.userErrors?.length||r?.collection?.id!==row.existingId)throw Error(translate('y2e'));
   if(r.job&&!r.job.done){let done=false;for(let i=0;i<20;i++){const {job}=await query('query MergeCollectionJob($id:ID!){job(id:$id){done}}',{id:r.job.id});if(job?.done){done=true;break;}await sleep(500)}if(!done)throw Error(translate('y2f'));}
   const after=await readMappedCollectionMembers(row,origin,query);if(!after.linked||[...before,...add].some(id=>!after.members.has(id)))throw Error(translate('yy27'));
  }
  return {id:row.existingId,handle:row.handle};
 };
}

export async function mergeCollectionMembers(row,origin,ids,query){
 const add=await collectionMembershipAction(row,origin,ids,query);
 return add?add():{id:row.existingId,handle:row.handle,unchanged:true};
}

export async function importCatalog(plan, progress, query = adminQuery, {stop=()=>false,prior=[],checkpoint=()=>{},claim=()=>{},persistent=false,deduplicate=false,adaptive=false,latestTarget}={}) {
  const {shop} = await query(DESTINATION);
  if (shop.myshopifyDomain !== plan.target.domain || shop.currencyCode !== plan.target.currency) {
    throw new Error(translate('y2g'));
  }
  const woo=plan.platform==='woocommerce';
  const productIds=new Map(),productRows=new Map([...plan.products,...(plan.dependencies||[])].map(r=>[r.handle,r]));
  for(const d of plan.dependencies||[])if(d.existingId)productIds.set(d.handle,d.existingId);
  const results = [...prior];
  const priorByKey=new Map(prior.map(r=>[r.kind+':'+r.handle,r]));
  const newProducts=plan.products.some(r=>r.input&&!r.existingId&&!priorByKey.has('product:'+r.handle));
  const newCollections=plan.collections.some(r=>r.input&&!r.existingId&&!priorByKey.has('collection:'+r.handle));
  const current=latestTarget??(!stop()&&plan.target.wooDuplicates&&(newProducts||newCollections)?await readDestination(query,{wooDuplicates:newProducts?true:'collections',bulkOptions:{stop}}):null);
  for(const r of prior)if(r.kind==='product'&&r.id&&['created','verified','skipped'].includes(r.status)&&!plan.products.find(p=>p.handle===r.handle)?.issue)productIds.set(r.handle,r.id);
  const total = plan.products.length + plan.collections.length;
  const reuse=deduplicate?sharedImages(plan,query):async input=>input;
  const identity=row=>sourceIdentity(plan.origin,row.sourceId??row.handle);
  const marker=row=>[sourceMetafield(identity(row))];

  async function checkMembers(handles,ids){
    if(ids.some(id=>!id))return translate('y2k');
    if(!persistent&&!woo)return;
    return checkMappingTargets(ids,query,(current,i)=>{
      const handle=handles[i],row=productRows.get(handle);
      if(current?.handle!==(row?.destinationHandle||handle))return translate('y2j');
      if(woo&&(!row?.sourceId||current.metafield?.value!==identity(row)))return translate('z4e');
    });
  }

  async function run(rows, kind, create) {
    const lookup = kind === 'product' ? PRODUCT : COLLECTION;
    const key = `${kind}ByIdentifier`;
    const pending=rows.filter(row=>!priorByKey.has(kind+':'+row.handle));
    const conflicts=woo?wooSourceConflicts(rows,kind):null;
    let width=4;
    for (let offset = 0; offset < pending.length;) {
      if(stop())return false;
      const chunk=pending.slice(offset,offset+width);offset+=chunk.length;const start=Date.now();
      await claim(chunk.map(row=>({kind,handle:row.handle})));
      const batch = await Promise.all(chunk.map(async row => {
        const item = {kind, title: row.title, handle: row.handle};
        if (row.issue) return {...item, status: row.needsReview?'review':'skipped', detail: row.issue};
        if (conflicts?.has(row)) return {...item, status:'review', detail:translate('z7y')};
        let attempted=false;
        try {
          const {[key]: existing} = await query(lookup, {handle: row.destinationHandle||row.handle});
          if (row.existingId && existing?.id === row.existingId) {
            if(kind==='product')productIds.set(row.handle, existing.id);
            if(kind==='collection'&&row.mergeMembers){
              const members=row.handles.map(h=>productIds.get(h)),issue=await checkMembers(row.handles,members);
              if(issue)return {...item,status:'review',detail:issue,noWrite:true};
              attempted=true;
              const merged=await mergeCollectionMembers(row,plan.origin,members,query);
              return {...item,id:merged.id,status:merged.unchanged?'skipped':'verified'};
            }
            return {...item, status: 'skipped', id:existing.id, detail:translate('q2c')};
          }
          if (existing || row.existingId) return {...item,status:'review',detail:translate('y2h')};
          const mappings=kind==='product'?current?.productMappings:current?.collectionMappings;
          if(mappings?.has(identity(row)))return {...item,status:'review',detail:translate('y2h')};
          if(wooDuplicateMatch(current?.wooDuplicates,kind,row))return {...item,status:'review',detail:translate('woo_duplicate')};
          const members=kind==='collection'?row.handles.map(h=>productIds.get(h)):[];
          if(kind==='collection'){
            const issue=await checkMembers(row.handles,members);
            if(issue)return {...item,status:'review',detail:issue,noWrite:true};
          }
          attempted=true;
          const created = await create(row,members);
          if (created.handle !== row.handle) throw new Error(translate('z1'));
          return {...item, status: 'created', id: created.id,...(created.updatedAt?{updatedAt:created.updatedAt}:{})};
        } catch (error) {
          return {...item, status: !attempted&&persistent?'retryable':'review', detail: attempted&&persistent?translate('z1'):error.message};
        }
      }));
      results.push(...batch);
      progress(results.length, total);
      await checkpoint([...results],batch);
      if(adaptive){const slow=Date.now()-start>10000||batch.some(r=>r.status==='retryable'||r.status==='review');width=slow?Math.max(1,Math.floor(width/2)):Math.min(8,width+1);}
    }
    return true;
  }

  const productsFinished=await run(plan.products, 'product', async row => {
    const input=await reuse(row.input);
    const {productSet} = await query(CREATE_PRODUCT, {input: {...input,...(persistent||woo?{metafields:[...(input.metafields||[]),...marker(row)]}:{})}});
    const product = checked(productSet, 'product');
    if(input.variants?.some(v=>v.file?.id)){
      const {issues}=await auditProduct({input:{variants:input.variants}},product.id,query);
      if(issues.length)throw Error(translate('z4f'));
    }
    if (product.handle === row.handle) productIds.set(row.handle, product.id);
    return product;
  });
  if(!productsFinished||stop())return results;
  await run(plan.collections, 'collection', async (row,members) => {
    const sources=collectionSources(members,'Imported products',true);
    const {collectionCreate} = await query(CREATE_COLLECTION, {collection: {...row.input, ...(persistent||woo?{metafields:marker(row)}:{}), ...(sources.length ? {sources} : {})}});
    return checked(collectionCreate, 'collection');
  });
  return results;
}

export async function destinationLocations(query=adminQuery){const data=await query('query StockLocations{locations(first:100){nodes{id name isActive} pageInfo{hasNextPage}}}');if(data.locations.pageInfo.hasNextPage)throw Error(translate('y2l'));return data.locations.nodes.filter(l=>l.isActive);}
