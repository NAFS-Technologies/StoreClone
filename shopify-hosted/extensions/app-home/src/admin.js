import {translate} from './i18n.js';
import {normalizedCatalogTitle} from './catalog.js';
import {bulkCatalog} from './bulk-read.js';
import {sharedImages} from './media.js';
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
    nodes { id sku barcode }
    pageInfo { hasNextPage endCursor }
  }
}`;
const PRODUCT = `query ExistingProduct($handle: String!) {
  productByIdentifier(identifier: {handle: $handle}) { id }
}`;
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

export async function adminQuery(query, variables) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch('shopify:admin/api/2026-10/graphql.json', {
      method: 'POST',
      body: JSON.stringify({query, variables}),
    });
    if (!response.ok && response.status !== 429) throw new Error(`Shopify returned HTTP ${response.status}.`);
    const {data, errors,extensions} = response.status === 429 ? {} : await response.json();
    if (response.status === 429 || (errors?.length && errors.every(error => error.extensions?.code === 'THROTTLED'))) {
      const throttle=extensions?.cost?.throttleStatus,requested=extensions?.cost?.requestedQueryCost;
      const calculated=Number.isFinite(requested)&&Number.isFinite(throttle?.currentlyAvailable)&&throttle?.restoreRate>0?1000*Math.max(0,requested-throttle.currentlyAvailable)/throttle.restoreRate:0;
      const retry=Number(response.headers?.get('retry-after'))*1000;
      await new Promise(resolve => setTimeout(resolve,Math.min(30000,Math.max(300*2**attempt,calculated,Number.isFinite(retry)?retry:0))));
      continue;
    }
    if (errors?.length) throw new Error(errors.map(error => error.message).join(' '));
    if (!data) throw new Error(translate('yy24'));
    return data;
  }
  throw new Error(translate('y28'));
}

async function destinationHandles(query, operation, key, collectTitles) {
  const handles = new Map();const ids=new Set(),vendors=new Set(),types=new Set(),identities=new Map(),titles=new Set();let pages=0;
  let after = null;
  do {
    const {[key]: connection} = await query(operation, {after});
    if(++pages>2000)throw Error(translate('y29'));
    for (const record of connection.nodes){if(handles.has(record.handle)||ids.has(record.id))throw Error(translate('y2a'));ids.add(record.id);handles.set(record.handle,record.id);if(record.vendor)vendors.add(record.vendor);if(record.productType)types.add(record.productType);let marker;try{const value=JSON.parse(record.metafield?.value);if(Array.isArray(value)&&value.length===2)marker=JSON.stringify(value)}catch{}if(marker){if(identities.has(marker))identities.set(marker,null);else identities.set(marker,{id:record.id,handle:record.handle});}}
    if(collectTitles)for(const record of connection.nodes)if(record.title)titles.add(normalizedCatalogTitle(record.title));
    const next = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && (!next || next === after)) throw new Error(`Shopify pagination stalled for ${key}.`);
    after = next;
  } while (after);
  return {handles,vendors:[...vendors],types:[...types],identities,titles};
}

const variantIdentifier = value => typeof value==='string'?value.trim():'';
async function readVariantIdentifiers(query,stop) {
  const skus=new Set(),barcodes=new Set(),ids=new Set(),cursors=new Set();
  let after=null;
  do {
    if(stop?.())throw Error(translate('q2b'));
    const {productVariants:{nodes,pageInfo}}=await query(VARIANT_IDENTIFIERS,{after});
    if(!Array.isArray(nodes)||typeof pageInfo?.hasNextPage!=='boolean'||pageInfo.hasNextPage&&!nodes.length)throw Error(translate('y2a'));
    for(const {id,sku,barcode} of nodes){
      if(!id||ids.has(id))throw Error(translate('y2a'));
      ids.add(id);
      const skuKey=variantIdentifier(sku),barcodeKey=variantIdentifier(barcode);
      if(skuKey)skus.add(skuKey);
      if(barcodeKey)barcodes.add(barcodeKey);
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
  const read=async(kind,operation)=>{if(bulk){try{return await bulkCatalog(kind,query,{...bulkOptions,collectTitles:!!wooDuplicates})}catch{if(bulkOptions.stop?.())throw Error(translate('q2b'));bulkOptions.onFallback?.(kind)}}return destinationHandles(query,operation,kind,!!wooDuplicates)};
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

export async function mergeCollectionMembers(row,origin,ids,query){
 const read=async()=>{let after=null,all=[],stamp;
  do{const {collection:c}=await query('query MappedCollectionMembers($id:ID!,$after:String){collection(id:$id){id updatedAt metafield(namespace:"$app",key:"storeclone_source_identity"){value} products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id:row.existingId,after});
   if(c?.metafield?.value!==JSON.stringify([origin,row.sourceId])||stamp&&stamp!==c.updatedAt)throw Error(translate('y2c'));
   stamp=c.updatedAt;all.push(...c.products.nodes.map(p=>p.id));const next=c.products.pageInfo.hasNextPage?c.products.pageInfo.endCursor:null;if(c.products.pageInfo.hasNextPage&&(!next||next===after)||all.length>10000)throw Error(translate('yy25'));after=next;
  }while(after);return {all,stamp};
 };
 if(ids.some(id=>!id))throw Error(translate('yy26'));
 const before=await read(),existing=new Set(before.all),add=[...new Set(ids)].filter(id=>!existing.has(id));
 if(!add.length)return {id:row.existingId,handle:row.handle,unchanged:true};
 if(add.length>2500)throw Error(translate('y2d'));
 const sourcesToCreate=[];for(let i=0;i<add.length;i+=250)sourcesToCreate.push({source:{title:'StoreClone additions',targetType:'PRODUCTS',inclusion:{matchType:'ANY',selections:add.slice(i,i+250).map(productId=>({productId}))}}});
 const {collectionUpdate:r}=await query('mutation MergeCollectionMembers($collection:CollectionUpdateInput!){collectionUpdate(collection:$collection){collection{id} job{id done} userErrors{field}}}',{collection:{id:row.existingId,sourcesToCreate}});
 if(r?.userErrors?.length||r?.collection?.id!==row.existingId)throw Error(translate('y2e'));
 if(r.job&&!r.job.done){let done=false;for(let i=0;i<20;i++){const {job}=await query('query MergeCollectionJob($id:ID!){job(id:$id){done}}',{id:r.job.id});if(job?.done){done=true;break;}await new Promise(r=>setTimeout(r,500))}if(!done)throw Error(translate('y2f'));}
 const after=await read(),members=new Set(after.all);if([...before.all,...add].some(id=>!members.has(id)))throw Error(translate('yy27'));
 return {id:row.existingId,handle:row.handle};
}

export async function importCatalog(plan, progress, query = adminQuery, {stop=()=>false,prior=[],checkpoint=()=>{},claim=()=>{},persistent=false,deduplicate=false,adaptive=false,latestTarget}={}) {
  const {shop} = await query(DESTINATION);
  if (shop.myshopifyDomain !== plan.target.domain || shop.currencyCode !== plan.target.currency) {
    throw new Error(translate('y2g'));
  }
  const productIds = new Map(),destinationHandles=new Map([...plan.products,...(plan.dependencies||[])].map(r=>[r.handle,r.destinationHandle||r.handle]));
  for(const d of plan.dependencies||[])if(d.existingId)productIds.set(d.handle,d.existingId);
  const results = [...prior];
  const priorByKey=new Map(prior.map(r=>[r.kind+':'+r.handle,r]));
  const newProducts=plan.products.some(r=>r.input&&!r.existingId&&!priorByKey.has('product:'+r.handle));
  const newCollections=plan.collections.some(r=>r.input&&!r.existingId&&!priorByKey.has('collection:'+r.handle));
  const current=latestTarget??(!stop()&&plan.target.wooDuplicates&&(newProducts||newCollections)?await readDestination(query,{wooDuplicates:newProducts?true:'collections',bulkOptions:{stop}}):null);
  for(const r of prior)if(r.kind==='product'&&r.id&&['created','verified','skipped'].includes(r.status)&&!plan.products.find(p=>p.handle===r.handle)?.issue)productIds.set(r.handle,r.id);
  const total = plan.products.length + plan.collections.length;
  const reuse=deduplicate?sharedImages(plan,query):async input=>input;
  const marker=row=>persistent?[{namespace:'$app',key:'storeclone_source_identity',type:'json',value:JSON.stringify([plan.origin,row.sourceId??row.handle])}]:[];

  async function run(rows, kind, create) {
    const lookup = kind === 'product' ? PRODUCT : COLLECTION;
    const key = `${kind}ByIdentifier`;
    const pending=rows.filter(row=>!priorByKey.has(kind+':'+row.handle));
    const conflicts=plan.platform==='woocommerce'?wooSourceConflicts(rows,kind):null;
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
            if(kind==='collection'&&row.mergeMembers){attempted=true;const merged=await mergeCollectionMembers(row,plan.origin,row.handles.map(h=>productIds.get(h)),query);return {...item,id:merged.id,status:merged.unchanged?'skipped':'verified'};}
            return {...item, status: 'skipped', id:existing.id, detail:translate('q2c')};
          }
          if (existing || row.existingId) return {...item,status:'review',detail:translate('y2h')};
          const mappings=kind==='product'?current?.productMappings:current?.collectionMappings;
          if(mappings?.has(JSON.stringify([plan.origin,row.sourceId??row.handle])))return {...item,status:'review',detail:translate('y2h')};
          if(wooDuplicateMatch(current?.wooDuplicates,kind,row))return {...item,status:'review',detail:translate('woo_duplicate')};
          attempted=true;
          const created = await create(row);
          if (created.handle !== row.handle) throw new Error(`Shopify created handle ${created.handle}. Inspect the catalog before retrying.`);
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
    const {productSet} = await query(CREATE_PRODUCT, {input: {...input,...(persistent?{metafields:[...(input.metafields||[]),...marker(row)]}:{})}});
    const product = checked(productSet, 'product');
    if (product.handle === row.handle) productIds.set(row.handle, product.id);
    return product;
  });
  if(!productsFinished||stop())return results;
  await run(plan.collections, 'collection', async row => {
    const sources = [];
    const members = row.handles.map(handle => productIds.get(handle));
    if(persistent){
      // Re-read member identities in chunks before creating a collection, not one request per product.
      for(let i=0;i<members.length;i+=100){const ids=members.slice(i,i+100).filter(Boolean);if(!ids.length)continue;
        const {nodes}=await query('query StoreCloneCollectionMembers($ids:[ID!]!){nodes(ids:$ids){... on Product{id handle}}}',{ids});
        const current=new Map(nodes.filter(Boolean).map(p=>[p.id,p.handle]));
        for(let j=i;j<Math.min(i+100,members.length);j++)if(members[j]&&current.get(members[j])!==(destinationHandles.get(row.handles[j])||row.handles[j]))throw Error(translate('y2j'));
      }
    }
    if (members.some(id => !id)) throw new Error(translate('y2k'));
    for (let offset = 0; offset < members.length; offset += 250) {
      sources.push({source: {
        title: members.length > 250 ? `Imported products ${offset / 250 + 1}` : 'Imported products',
        targetType: 'PRODUCTS',
        inclusion: {matchType: 'ANY', selections: members.slice(offset, offset + 250).map(productId => ({productId}))},
      }});
    }
    const {collectionCreate} = await query(CREATE_COLLECTION, {collection: {...row.input, ...(persistent?{metafields:marker(row)}:{}), ...(sources.length ? {sources} : {})}});
    return checked(collectionCreate, 'collection');
  });
  return results;
}

export async function destinationLocations(query=adminQuery){const data=await query('query StockLocations{locations(first:100){nodes{id name isActive} pageInfo{hasNextPage}}}');if(data.locations.pageInfo.hasNextPage)throw Error(translate('y2l'));return data.locations.nodes.filter(l=>l.isActive);}
