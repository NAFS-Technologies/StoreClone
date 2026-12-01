import {adminQuery} from '../../app-home/src/admin.js';

const COLLECTION_PAGE = 25;
const INITIAL_MEMBERS = 6;
const MEMBER_PAGE = 100;
const PUBLICATION_PAGE = 75;
const MAX_CENSUS_COUNT = 25_000;

const COUNTS = `query StoreCloneCollectionCounts {
  shop{id name myshopifyDomain currencyCode}
  collectionsCount(limit:null){count precision}
  onlinePublished:collectionsCount(limit:null,query:"published_status:published"){count precision}
  onlineUnpublished:collectionsCount(limit:null,query:"published_status:unpublished"){count precision}
}`;
const COLLECTIONS = `query StoreCloneCollectionCensus($first:Int!,$members:Int!,$after:String) {
  shop{id name myshopifyDomain currencyCode}
  collections(first:$first,after:$after,sortKey:ID){
    nodes{
      id handle title descriptionHtml createdAt updatedAt sortOrder templateSuffix
      seo{title description} image{id url altText width height}
      metafield(namespace:"$app",key:"storeclone_source_identity"){value}
      ruleSet{
        appliedDisjunctively
        rules{column relation condition conditionObject{
          __typename
          ... on CollectionRuleCategoryCondition{category:value{id}}
          ... on CollectionRuleProductCategoryCondition{legacyCategory:value{id}}
          ... on CollectionRuleMetafieldCondition{metafieldDefinition{id namespace key}}
          ... on CollectionRuleTextCondition{text:value}
        }}
      }
      sources{
        __typename
        ... on CollectionConditionsSource{
          id title targetType
          inclusion{matchType conditions{__typename}}
          exclusion{matchType conditions{__typename}}
        }
        ... on CollectionSubCollectionsSource{id title collections{id}}
      }
      productsCount{count precision}
      products(first:$members,sortKey:ID){nodes{id} pageInfo{hasNextPage endCursor}}
    }
    pageInfo{hasNextPage endCursor}
  }
}`;
const MEMBERS = `query StoreCloneCollectionMembers($id:ID!,$first:Int!,$after:String!) {
  shop{id name myshopifyDomain currencyCode}
  collection(id:$id){
    id updatedAt productsCount{count precision}
    products(first:$first,after:$after,sortKey:ID){nodes{id} pageInfo{hasNextPage endCursor}}
  }
}`;
const PUBLICATION = `query StoreCloneCollectionPublication($first:Int!,$filter:String!,$after:String) {
  shop{id name myshopifyDomain currencyCode}
  collections(first:$first,after:$after,sortKey:ID,query:$filter){
    nodes{id updatedAt productsCount{count precision}}
    pageInfo{hasNextPage endCursor}
  }
}`;

function idNumber(id, type) {
  const prefix = `gid://shopify/${type}/`;
  const digits = typeof id === 'string' && id.startsWith(prefix) ? id.slice(prefix.length) : '';
  if (!/^[1-9]\d*$/.test(digits)) throw Error(`Shopify returned an invalid ${type} ID.`);
  return BigInt(digits);
}

function exactCount(value, label) {
  if (Number.isSafeInteger(value?.count) && value.count > MAX_CENSUS_COUNT) {
    throw Error(`Shopify ${label} count exceeds the 25,000-record cursor audit limit.`);
  }
  if (value?.precision !== 'EXACT' || !Number.isSafeInteger(value.count) || value.count < 0) {
    throw Error(`Shopify did not return an exact ${label} count.`);
  }
  return value.count;
}

function censusCounts(data) {
  const collections = exactCount(data.collectionsCount, 'collection');
  const published = exactCount(data.onlinePublished, 'Online Store published collection');
  const unpublished = exactCount(data.onlineUnpublished, 'Online Store unpublished collection');
  if (published + unpublished !== collections) throw Error('Shopify collection publication counts do not cover the collection census.');
  return {collections, published, unpublished};
}

async function readCollections(request, operation, count, first, publication) {
  const records = [];
  const ids = new Set(), cursors = new Set();
  let after = null;
  do {
    const variables = publication
      ? {first, after, filter: 'published_status:' + publication}
      : {first, after, members: INITIAL_MEMBERS};
    const {collections} = await request(operation, variables);
    const nodes = collections?.nodes;
    const {hasNextPage, endCursor} = collections?.pageInfo || {};
    if (!Array.isArray(nodes) || nodes.length > first || typeof hasNextPage !== 'boolean' ||
        (hasNextPage && (!nodes.length || typeof endCursor !== 'string' || !endCursor || cursors.has(endCursor)))) {
      throw Error('Shopify returned an incomplete collection page.');
    }
    for (const record of nodes) {
      idNumber(record?.id, 'Collection');
      if (ids.has(record.id)) throw Error('Shopify returned a repeated collection ID.');
      ids.add(record.id);
      records.push(record);
    }
    if (records.length > count || hasNextPage !== (records.length < count)) {
      throw Error('Shopify collection pages did not match the exact count.');
    }
    after = hasNextPage ? endCursor : null;
    if (after !== null) cursors.add(after);
  } while (after !== null);
  return records;
}

async function readMembers(request, collection) {
  const expected = exactCount(collection.productsCount, 'collection member');
  const nodes = [];
  const cursors = new Set();
  let last = 0n;
  let page = collection.products;
  let first = INITIAL_MEMBERS;
  for (;;) {
    const {hasNextPage, endCursor} = page?.pageInfo || {};
    if (!Array.isArray(page?.nodes) || page.nodes.length > first || typeof hasNextPage !== 'boolean' ||
        (hasNextPage && (!page.nodes.length || typeof endCursor !== 'string' || !endCursor || cursors.has(endCursor)))) {
      throw Error('Shopify returned an incomplete collection member page.');
    }
    for (const node of page.nodes) {
      const id = idNumber(node?.id, 'Product');
      if (id <= last) throw Error('Shopify returned repeated or unordered collection members.');
      last = id;
      nodes.push(node);
    }
    if (nodes.length > expected || hasNextPage !== (nodes.length < expected)) {
      throw Error('Shopify collection membership did not match the exact count.');
    }
    if (!hasNextPage) return {nodes, pageInfo: page.pageInfo};
    cursors.add(endCursor);
    first = MEMBER_PAGE;
    const {collection: current} = await request(MEMBERS, {id: collection.id, first, after: endCursor});
    if (current?.id !== collection.id || current.updatedAt !== collection.updatedAt ||
        exactCount(current.productsCount, 'collection member') !== expected || !current.products?.nodes?.length) {
      throw Error('Shopify collection membership changed during the audit.');
    }
    page = current.products;
  }
}

function membershipType(collection) {
  if (!Object.hasOwn(collection, 'ruleSet') || !Array.isArray(collection.sources)) {
    throw Error('Shopify returned incomplete collection rule evidence.');
  }
  if (collection.ruleSet) return 'automated';
  let manual = true;
  for (const source of collection.sources) {
    if (source?.__typename === 'CollectionSubCollectionsSource') return 'automated';
    if (source?.__typename !== 'CollectionConditionsSource' || !Array.isArray(source.inclusion?.conditions) ||
        (source.exclusion !== null && !Array.isArray(source.exclusion?.conditions))) {
      manual = false;
      continue;
    }
    if (source.inclusion.conditions.length || source.exclusion?.conditions.length) {
      return 'automated';
    }
    if (source.targetType !== 'PRODUCTS') manual = false;
  }
  return manual ? 'manual' : 'unknown';
}

export async function readShopifyCollections(expectedDomain, {query = adminQuery, stop = () => false} = {}) {
  const domain = typeof expectedDomain === 'string' ? expectedDomain.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw Error('Select a Shopify shop before auditing its collections.');
  let shop;
  async function request(operation, variables) {
    if (stop()) throw Error('Collection audit stopped.');
    const data = await query(operation, variables);
    if (stop()) throw Error('Collection audit stopped.');
    const current = data?.shop;
    if (current?.myshopifyDomain !== domain || !/^[A-Z]{3}$/.test(current.currencyCode) ||
        (shop && (current.id !== shop.id || current.currencyCode !== shop.currencyCode || current.name !== shop.name))) {
      throw Error('The Shopify destination changed during the collection audit.');
    }
    if (!shop) {
      idNumber(current.id, 'Shop');
      shop = current;
    }
    return data;
  }

  const counts = censusCounts(await request(COUNTS));
  const collections = await readCollections(request, COLLECTIONS, counts.collections, COLLECTION_PAGE);
  const byId = new Map();
  for (const collection of collections) {
    if (typeof collection.updatedAt !== 'string' || !Number.isFinite(Date.parse(collection.updatedAt))) {
      throw Error('Shopify did not return a verifiable collection revision.');
    }
    collection.membershipType = membershipType(collection);
    collection.products = await readMembers(request, collection);
    byId.set(collection.id, collection);
  }

  for (const publication of ['published', 'unpublished']) {
    const records = await readCollections(request, PUBLICATION, counts[publication], PUBLICATION_PAGE, publication);
    for (const record of records) {
      const collection = byId.get(record.id);
      if (!collection || 'publishedOnlineStore' in collection || record.updatedAt !== collection.updatedAt ||
          exactCount(record.productsCount, 'collection member') !== collection.productsCount.count) {
        throw Error('Shopify collection publication or revision changed during the audit.');
      }
      collection.publishedOnlineStore = publication === 'published';
    }
  }
  const latest = censusCounts(await request(COUNTS));
  if (Object.keys(counts).some(key => counts[key] !== latest[key])) {
    throw Error('Shopify collection counts changed during the audit.');
  }
  return {shop, counts: {collections: counts.collections}, collections};
}
