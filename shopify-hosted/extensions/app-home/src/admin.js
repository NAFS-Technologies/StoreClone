const DESTINATION = `query Destination {
  shop { name myshopifyDomain primaryDomain { url } currencyCode }
}`;
const PRODUCTS = `query ProductHandles($after: String) {
  products(first: 250, after: $after) {
    nodes { id handle }
    pageInfo { hasNextPage endCursor }
  }
}`;
const COLLECTIONS = `query CollectionHandles($after: String) {
  collections(first: 250, after: $after) {
    nodes { id handle }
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
    product { id handle }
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
    const {data, errors} = response.status === 429 ? {} : await response.json();
    if (response.status === 429 || (errors?.length && errors.every(error => error.extensions?.code === 'THROTTLED'))) {
      await new Promise(resolve => setTimeout(resolve, 300 * 2 ** attempt));
      continue;
    }
    if (errors?.length) throw new Error(errors.map(error => error.message).join(' '));
    if (!data) throw new Error('Shopify returned no data.');
    return data;
  }
  throw new Error('Shopify is rate limiting requests. Preview again before retrying.');
}

async function destinationHandles(query, operation, key) {
  const handles = new Map();
  let after = null;
  do {
    const {[key]: connection} = await query(operation, {after});
    for (const record of connection.nodes) handles.set(record.handle, record.id);
    const next = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && (!next || next === after)) throw new Error(`Shopify pagination stalled for ${key}.`);
    after = next;
  } while (after);
  return handles;
}

export async function readDestination(query = adminQuery, {inventory=false}={}) {
  const [{shop}, products, collections] = await Promise.all([
    query(DESTINATION),
    destinationHandles(query, PRODUCTS, 'products'),
    destinationHandles(query, COLLECTIONS, 'collections'),
  ]);
  const locations=inventory?await destinationLocations(query):[];
  return {name: shop.name, domain: shop.myshopifyDomain, primaryUrl: shop.primaryDomain?.url, currency: shop.currencyCode, products, collections,locations};
}

function checked(payload, key) {
  if (payload.userErrors.length) throw new Error(payload.userErrors.map(error => error.message).join(' '));
  if (!payload[key]?.id) throw new Error('Shopify did not return an ID. Inspect the catalog and preview again.');
  return payload[key];
}

export async function importCatalog(plan, progress, query = adminQuery, {stop=()=>false,prior=[],checkpoint=()=>{}}={}) {
  const {shop} = await query(DESTINATION);
  if (shop.myshopifyDomain !== plan.target.domain || shop.currencyCode !== plan.target.currency) {
    throw new Error('The destination store or currency changed. Generate a new preview.');
  }
  const productIds = new Map();
  const results = [...prior];
  const priorByKey=new Map(prior.map(r=>[r.kind+':'+r.handle,r]));
  for(const r of prior)if(r.kind==='product'&&r.id&&['created','verified','skipped'].includes(r.status))productIds.set(r.handle,r.id);
  const total = plan.products.length + plan.collections.length;

  async function run(rows, kind, create) {
    const lookup = kind === 'product' ? PRODUCT : COLLECTION;
    const key = `${kind}ByIdentifier`;
    const pending=rows.filter(row=>!priorByKey.has(kind+':'+row.handle));
    for (let offset = 0; offset < pending.length; offset += 4) {
      if(stop())return false;
      const batch = await Promise.all(pending.slice(offset, offset + 4).map(async row => {
        const item = {kind, title: row.title, handle: row.handle};
        if (row.issue) return {...item, status: 'skipped', detail: row.issue};
        try {
          if (row.existingId && kind === 'collection') return {...item, status: 'skipped', detail: 'Handle already exists.'};
          const {[key]: existing} = await query(lookup, {handle: row.handle});
          if (row.existingId && existing?.id === row.existingId) {
            productIds.set(row.handle, existing.id);
            return {...item, status: 'skipped', id:existing.id, detail: 'Handle already exists.'};
          }
          if (existing || row.existingId) throw new Error('The destination changed after the preview.');
          const created = await create(row);
          if (created.handle !== row.handle) throw new Error(`Shopify created handle ${created.handle}. Inspect the catalog before retrying.`);
          return {...item, status: 'created', id: created.id};
        } catch (error) {
          return {...item, status: 'review', detail: error.message};
        }
      }));
      results.push(...batch);
      progress(results.length, total);
      await checkpoint([...results]);
    }
    return true;
  }

  const productsFinished=await run(plan.products, 'product', async row => {
    const {productSet} = await query(CREATE_PRODUCT, {input: row.input});
    const product = checked(productSet, 'product');
    if (product.handle === row.handle) productIds.set(row.handle, product.id);
    return product;
  });
  if(!productsFinished||stop())return results;
  await run(plan.collections, 'collection', async row => {
    const sources = [];
    const members = row.handles.map(handle => productIds.get(handle));
    if (members.some(id => !id)) throw new Error('Some previewed members were unavailable. Resolve the product results and preview again.');
    for (let offset = 0; offset < members.length; offset += 250) {
      sources.push({source: {
        title: members.length > 250 ? `Imported products ${offset / 250 + 1}` : 'Imported products',
        targetType: 'PRODUCTS',
        inclusion: {matchType: 'ANY', selections: members.slice(offset, offset + 250).map(productId => ({productId}))},
      }});
    }
    const {collectionCreate} = await query(CREATE_COLLECTION, {collection: {...row.input, ...(sources.length ? {sources} : {})}});
    return checked(collectionCreate, 'collection');
  });
  return results;
}

export async function destinationLocations(query=adminQuery){const data=await query('query StockLocations{locations(first:100){nodes{id name isActive} pageInfo{hasNextPage}}}');if(data.locations.pageInfo.hasNextPage)throw Error('More than 100 locations; narrow the destination first');return data.locations.nodes.filter(l=>l.isActive);}
