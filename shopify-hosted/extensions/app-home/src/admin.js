import {bulkCatalog} from './bulk-read.js';
import {sharedImages} from './media.js';
const DESTINATION = `query Destination {
  shop { name myshopifyDomain primaryDomain { url } currencyCode }
}`;
const PRODUCTS = `query ProductHandles($after: String) {
  products(first: 250, after: $after) {
    nodes { id handle vendor productType metafield(namespace:"$app",key:"storeclone_source_identity"){value} }
    pageInfo { hasNextPage endCursor }
  }
}`;
const COLLECTIONS = `query CollectionHandles($after: String) {
  collections(first: 250, after: $after) {
    nodes { id handle metafield(namespace:"$app",key:"storeclone_source_identity"){value} }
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
    if (!data) throw new Error('Shopify returned no data.');
    return data;
  }
  throw new Error('Shopify is rate limiting requests. Preview again before retrying.');
}

async function destinationHandles(query, operation, key) {
  const handles = new Map();const vendors=new Set(),types=new Set(),identities=new Map();let pages=0;
  let after = null;
  do {
    const {[key]: connection} = await query(operation, {after});
    if(++pages>2000)throw Error('Destination catalog exceeds scan limit.');
    for (const record of connection.nodes){handles.set(record.handle,record.id);if(record.vendor)vendors.add(record.vendor);if(record.productType)types.add(record.productType);let marker;try{const value=JSON.parse(record.metafield?.value);if(Array.isArray(value)&&value.length===2)marker=JSON.stringify(value)}catch{}if(marker){if(identities.has(marker))identities.set(marker,null);else identities.set(marker,{id:record.id,handle:record.handle});}}
    const next = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && (!next || next === after)) throw new Error(`Shopify pagination stalled for ${key}.`);
    after = next;
  } while (after);
  return {handles,vendors:[...vendors],types:[...types],identities};
}

export async function readDestination(query = adminQuery, {inventory=false,bulk=false,bulkOptions={}}={}) {
  const read=async(kind,operation)=>{if(bulk){try{return await bulkCatalog(kind,query,bulkOptions)}catch{if(bulkOptions.stop?.())throw Error('Scan stopped.');bulkOptions.onFallback?.(kind)}}return destinationHandles(query,operation,kind)};
  const [{shop}, products, collections] = await Promise.all([
    query(DESTINATION),
    read('products', PRODUCTS),
    read('collections', COLLECTIONS),
  ]);
  const locations=inventory?await destinationLocations(query):[];
  return {name: shop.name, domain: shop.myshopifyDomain, primaryUrl: shop.primaryDomain?.url, currency: shop.currencyCode, products:products.handles,collections:collections.handles,vendors:products.vendors,types:products.types,productMappings:products.identities,collectionMappings:collections.identities,locations};
}

function checked(payload, key) {
  if (payload.userErrors.length) throw new Error(payload.userErrors.map(error => error.message).join(' '));
  if (!payload[key]?.id) throw new Error('Shopify did not return an ID. Inspect the catalog and preview again.');
  return payload[key];
}

export async function mergeCollectionMembers(row,origin,ids,query){
 const read=async()=>{let after=null,all=[],stamp;
  do{const {collection:c}=await query('query MappedCollectionMembers($id:ID!,$after:String){collection(id:$id){id updatedAt metafield(namespace:"$app",key:"storeclone_source_identity"){value} products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id:row.existingId,after});
   if(c?.metafield?.value!==JSON.stringify([origin,row.sourceId])||stamp&&stamp!==c.updatedAt)throw Error('Collection identity or membership changed.');
   stamp=c.updatedAt;all.push(...c.products.nodes.map(p=>p.id));const next=c.products.pageInfo.hasNextPage?c.products.pageInfo.endCursor:null;if(next&&next===after||all.length>10000)throw Error('Collection membership audit limit.');after=next;
  }while(after);return {all,stamp};
 };
 if(ids.some(id=>!id))throw Error('Missing mapped collection members.');
 const before=await read(),existing=new Set(before.all),add=[...new Set(ids)].filter(id=>!existing.has(id));
 if(!add.length)return {id:row.existingId,handle:row.handle,unchanged:true};
 if(add.length>2500)throw Error('Collection addition exceeds batch limit.');
 const sourcesToCreate=[];for(let i=0;i<add.length;i+=250)sourcesToCreate.push({source:{title:'StoreClone additions',targetType:'PRODUCTS',inclusion:{matchType:'ANY',selections:add.slice(i,i+250).map(productId=>({productId}))}}});
 const {collectionUpdate:r}=await query('mutation MergeCollectionMembers($collection:CollectionUpdateInput!){collectionUpdate(collection:$collection){collection{id} job{id done} userErrors{field}}}',{collection:{id:row.existingId,sourcesToCreate}});
 if(r?.userErrors?.length||r?.collection?.id!==row.existingId)throw Error('Collection addition requires reconciliation.');
 if(r.job&&!r.job.done){let done=false;for(let i=0;i<20;i++){const {job}=await query('query MergeCollectionJob($id:ID!){job(id:$id){done}}',{id:r.job.id});if(job?.done){done=true;break;}await new Promise(r=>setTimeout(r,500))}if(!done)throw Error('Collection membership job still processing.');}
 const after=await read(),members=new Set(after.all);if([...before.all,...add].some(id=>!members.has(id)))throw Error('Collection membership not reconciled.');
 return {id:row.existingId,handle:row.handle};
}

export async function importCatalog(plan, progress, query = adminQuery, {stop=()=>false,prior=[],checkpoint=()=>{},claim=()=>{},persistent=false,deduplicate=false,adaptive=false,runId}={}) {
  const {shop} = await query(DESTINATION);
  if (shop.myshopifyDomain !== plan.target.domain || shop.currencyCode !== plan.target.currency) {
    throw new Error('The destination store or currency changed. Generate a new preview.');
  }
  const productIds = new Map(),destinationHandles=new Map([...plan.products,...(plan.dependencies||[])].map(r=>[r.handle,r.destinationHandle||r.handle]));
  for(const d of plan.dependencies||[])if(d.existingId)productIds.set(d.handle,d.existingId);
  const results = [...prior];
  const priorByKey=new Map(prior.map(r=>[r.kind+':'+r.handle,r]));
  for(const r of prior)if(r.kind==='product'&&r.id&&['created','verified','skipped'].includes(r.status)&&!plan.products.find(p=>p.handle===r.handle)?.issue)productIds.set(r.handle,r.id);
  const total = plan.products.length + plan.collections.length;
  const reuse=deduplicate?sharedImages(plan,query):async input=>input;
  const marker=row=>persistent?[{namespace:'$app',key:'storeclone_source_identity',type:'json',value:JSON.stringify([plan.origin,row.sourceId??row.handle])}]:[];

  async function run(rows, kind, create) {
    const lookup = kind === 'product' ? PRODUCT : COLLECTION;
    const key = `${kind}ByIdentifier`;
    const pending=rows.filter(row=>!priorByKey.has(kind+':'+row.handle));
    let width=4;
    for (let offset = 0; offset < pending.length;) {
      if(stop())return false;
      const chunk=pending.slice(offset,offset+width);offset+=chunk.length;const start=Date.now();
      await claim(chunk.map(row=>({kind,handle:row.handle})));
      const batch = await Promise.all(chunk.map(async row => {
        const item = {kind, title: row.title, handle: row.handle};
        if (row.issue) return {...item, status: row.needsReview?'review':'skipped', detail: row.issue};
        let attempted=false;
        try {
          const {[key]: existing} = await query(lookup, {handle: row.destinationHandle||row.handle});
          if (row.existingId && existing?.id === row.existingId) {
            if(kind==='product')productIds.set(row.handle, existing.id);
            if(kind==='collection'&&row.mergeMembers){attempted=true;const merged=await mergeCollectionMembers(row,plan.origin,row.handles.map(h=>productIds.get(h)),query);return {...item,id:merged.id,status:merged.unchanged?'skipped':'verified'};}
            return {...item, status: 'skipped', id:existing.id, detail: 'Handle already exists.'};
          }
          if (existing || row.existingId) return {...item,status:'review',detail:'The destination changed after the preview. No write performed.'};
          attempted=true;
          const created = await create(row);
          if (created.handle !== row.handle) throw new Error(`Shopify created handle ${created.handle}. Inspect the catalog before retrying.`);
          return {...item, status: 'created', id: created.id,...(created.updatedAt?{updatedAt:created.updatedAt}:{})};
        } catch (error) {
          return {...item, status: !attempted&&persistent?'retryable':'review', detail: attempted&&persistent?'Write not confirmed; inspect Shopify before retrying.':error.message};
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
    const {productSet} = await query(CREATE_PRODUCT, {input: {...input,...(persistent?{metafields:[...(input.metafields||[]),...marker(row),...(runId?[{namespace:'$app',key:'storeclone_run_id',type:'single_line_text_field',value:runId}]:[])]}:{})}});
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
        for(let j=i;j<Math.min(i+100,members.length);j++)if(members[j]&&current.get(members[j])!==(destinationHandles.get(row.handles[j])||row.handles[j]))throw Error('Collection member changed; generate a new preview.');
      }
    }
    if (members.some(id => !id)) throw new Error('Some previewed members were unavailable. Resolve the product results and preview again.');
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

export async function destinationLocations(query=adminQuery){const data=await query('query StockLocations{locations(first:100){nodes{id name isActive} pageInfo{hasNextPage}}}');if(data.locations.pageInfo.hasNextPage)throw Error('More than 100 locations; narrow the destination first');return data.locations.nodes.filter(l=>l.isActive);}
