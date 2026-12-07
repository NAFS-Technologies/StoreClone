import {collectionDescriptionForAudit} from '../../app-home/src/catalog.js';
import {positiveId} from '../../app-home/src/values.js';

const UNKNOWN = 'unverified';
const NA = 'not_applicable';
const UNSUPPORTED = 'unsupported';
const same = value => value ? 'matched' : 'different';
const field = (source, target) => source === undefined || target === undefined ? UNKNOWN
  : source === target ? 'matched' : target == null ? 'missing' : 'different';
const ids = records => [...new Set(records.filter(Boolean))].sort().join(' ');
const key = (origin, sourceId) => JSON.stringify([origin, sourceId]);

function marker(record) {
  if (typeof record?.metafield?.value !== 'string') return null;
  try {
    const identity = JSON.parse(record.metafield.value);
    return Array.isArray(identity) && identity.length === 2 && identity.every(value => typeof value === 'string') ? identity : null;
  } catch { return null; }
}

function index(records, identify) {
  const groups = new Map();
  for (const record of records) {
    const value = identify(record);
    if (!value) continue;
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(record);
  }
  return groups;
}

function membershipIds(collection) {
  const members = collection?.products, count = collection?.productsCount;
  if (members?.pageInfo?.hasNextPage !== false || !Array.isArray(members.nodes) || count?.precision !== 'EXACT') return null;
  const unique = new Set(members.nodes.map(member => member?.id));
  return unique.size === count.count && unique.size === members.nodes.length && [...unique].every(id => typeof id === 'string' && id) ? unique : null;
}

function imageFields(expected, actual, verified) {
  if (!verified || actual === undefined) return {image_presence_match: UNKNOWN, image_identity_match: UNKNOWN, image_alt_match: UNKNOWN};
  if (!expected && !actual) return {image_presence_match: 'matched', image_identity_match: NA, image_alt_match: NA};
  if (!expected || !actual) return {image_presence_match: expected ? 'missing' : 'different', image_identity_match: UNKNOWN, image_alt_match: UNKNOWN};
  return {
    image_presence_match: actual.url ? 'matched' : UNKNOWN,
    image_identity_match: expected.src === actual.url && !!expected.src ? 'matched' : UNKNOWN,
    image_alt_match: field(expected.altText, actual.altText === null ? '' : actual.altText),
  };
}

function collectionFields(source, target) {
  const expected = source.expected || {};
  const termVerified = source.termEvidence === 'verified';
  const imageVerified = expected.image ? source.imageEvidence === 'present' : source.imageEvidence === 'absent';
  return {
    handle_match: field(expected.handle, target.handle),
    title_match: field(expected.title, target.title),
    description_match: termVerified ? field(collectionDescriptionForAudit(expected.descriptionHtml), collectionDescriptionForAudit(target.descriptionHtml)) : UNKNOWN,
    seo_title_match: termVerified ? expected.seo?.title === undefined ? NA : field(expected.seo.title, target.seo?.title) : UNKNOWN,
    seo_description_match: termVerified ? expected.seo?.description === undefined ? NA : field(expected.seo.description, target.seo?.description) : UNKNOWN,
    rule_set_match: target.membershipType === 'manual' ? NA : UNKNOWN,
    ...imageFields(expected.image, target.image, imageVerified),
  };
}

function collectionRow(source, target, ownership) {
  const term = source?.termEvidence === 'verified' ? source.raw : undefined;
  const parent = source?.kind === 'category' ? term?.parent : undefined;
  return {
    record: 'collection', ownership,
    source_collection_id: source?.sourceId ?? '', source_collection_term_id: source?.id ?? '',
    source_collection_parent_term_id: parent === 0 || positiveId(parent) ? parent : '',
    source_collection_term_slug: typeof term?.slug === 'string' ? term.slug : '',
    source_collection_term_name: typeof term?.name === 'string' ? term.name : '',
    source_collection_kind: source?.kind ?? '', shopify_collection_id: target?.id ?? '',
    source_collection_handle: source?.expected?.handle ?? '', shopify_collection_handle: target?.handle ?? '',
    source_term_evidence: source?.termEvidence ?? '', source_membership_evidence: source?.membershipEvidence ?? '',
    source_in_migration_scope: source?.inMigrationScope ?? '',
    source_support: source ? source.unsupported ? UNSUPPORTED : 'supported' : '',
    source_issue: source?.unsupported ?? '',
    shopify_collection_type: target ? target.membershipType === 'manual' ? 'manual' : target.membershipType === 'automated' ? 'automatic' : UNKNOWN : '',
    shopify_sort_order: target?.sortOrder ?? '',
    shopify_online_store_published: target?.publishedOnlineStore ?? '',
    publication_match: UNKNOWN,
  };
}

function memberRow(source, target, member, product, state, data = {}) {
  return {
    record: 'collection_member', match: state,
    source_collection_id: source?.sourceId ?? '', shopify_collection_id: target?.id ?? '',
    source_product_id: /^woo:[1-9]\d*$/.test(member?.sourceId || '') ? member.sourceId.slice(4) : '',
    shopify_product_id: product?.id ?? '',
    source_status: member?.status ?? '', source_catalog_visibility: member?.catalogVisibility ?? '',
    shopify_status: product?.status ?? '',
    ...data,
  };
}

function readMembership(source, target, catalog) {
  const rows = [], seenMembers = new Set(), compared = new Set();
  const actual = membershipIds(target);
  const counts = {
    source_member_count: source.members.length,
    source_published_member_count: 0,
    source_private_member_count: 0,
    source_nonpublic_member_count: 0,
    shopify_member_count: actual?.size ?? '',
    matched_member_count: 0,
    missing_member_count: 0,
    extra_member_count: 0,
    unmapped_source_member_count: 0,
    unmapped_shopify_member_count: 0,
    ambiguous_source_member_count: 0,
    ambiguous_shopify_member_count: 0,
    private_member_present_count: 0,
    nonpublic_member_present_count: 0,
  };
  let sourceComplete = source.membershipEvidence === 'verified';
  for (const member of source.members) {
    catalog.checkStop();
    const {sourceId, status} = member, sourceProduct = catalog.sourceProducts.get(sourceId);
    const consistent = !seenMembers.has(sourceId) && !!sourceProduct && status === sourceProduct.raw?.status && !!status;
    if (!consistent) sourceComplete = false;
    seenMembers.add(sourceId);
  }
  for (const member of source.members) {
    catalog.checkStop();
    const {sourceId, status} = member;
    const published = status === 'publish', isPrivate = status === 'private', nonpublic = !!status && !published;
    if (published) counts.source_published_member_count++;
    if (isPrivate) counts.source_private_member_count++;
    if (nonpublic) counts.source_nonpublic_member_count++;
    const sourceProduct = catalog.sourceProducts.get(sourceId);
    const owners = catalog.productOwners.get(key(catalog.origin, sourceId)) || [];
    const product = owners.length === 1 ? owners[0] : null;
    const present = product && actual ? actual.has(product.id) : undefined;
    if (present) compared.add(product.id);
    const link = product ? 'matched' : owners.length ? 'ambiguous' : 'unmapped';
    let state = UNKNOWN;
    if (published && !product) {
      if (owners.length) counts.ambiguous_source_member_count++;
      else counts.unmapped_source_member_count++;
      state = link;
    } else if (typeof present === 'boolean' && sourceComplete) {
      if (published) {
        state = present ? 'matched' : 'missing';
        counts[present ? 'matched_member_count' : 'missing_member_count']++;
      } else if (nonpublic) {
        state = present ? 'nonpublic_present' : NA;
        if (present) counts.nonpublic_member_present_count++;
        if (present && isPrivate) counts.private_member_present_count++;
      }
    } else if (nonpublic && actual && sourceComplete && !owners.length) state = NA;
    const legacy = !product ? catalog.productHandles.get(sourceProduct?.expected?.handle ?? sourceProduct?.raw?.slug) || [] : [];
    rows.push(memberRow(source, target, member, product, state, {
      source_product_link_match: link,
      shopify_membership: present === undefined ? UNKNOWN : present ? 'present' : 'absent',
      marker_candidate_ids: ids(owners.map(owner => owner.id)),
      legacy_handle_candidate_ids: ids(legacy.map(candidate => candidate.id)),
    }));
  }
  for (const memberId of actual || []) {
    catalog.checkStop();
    if (compared.has(memberId)) continue;
    const product = catalog.shopifyProducts.get(memberId);
    const identity = marker(product);
    const sourceId = identity?.[0] === catalog.origin && /^woo:[1-9]\d*$/.test(identity[1]) ? identity[1] : '';
    const owners = catalog.productOwners.get(key(catalog.origin, sourceId)) || [];
    const state = !product ? UNKNOWN : !sourceId ? 'unmapped' : owners.length > 1 ? 'ambiguous' : sourceComplete ? 'extra' : UNKNOWN;
    if (state === 'extra') counts.extra_member_count++;
    if (state === 'unmapped') counts.unmapped_shopify_member_count++;
    if (state === 'ambiguous') counts.ambiguous_shopify_member_count++;
    const raw = catalog.sourceProducts.get(sourceId)?.raw;
    rows.push(memberRow(source, target, {sourceId, status: raw?.status, catalogVisibility: raw?.catalog_visibility}, product || {id: memberId}, state, {
      source_product_link_match: !product ? UNKNOWN : !sourceId ? 'unmapped' : owners.length > 1 ? 'ambiguous' : 'matched',
      shopify_membership: 'present',
    }));
  }
  const membershipMatch = !actual || !sourceComplete ? UNKNOWN
    : counts.missing_member_count || counts.extra_member_count || counts.nonpublic_member_present_count ? 'different'
      : counts.ambiguous_source_member_count || counts.ambiguous_shopify_member_count ? 'ambiguous'
        : counts.unmapped_source_member_count || counts.unmapped_shopify_member_count || rows.some(row => row.match === UNKNOWN) ? UNKNOWN : 'matched';
  if (!actual || !sourceComplete) {
    for (const name of ['matched_member_count', 'missing_member_count', 'extra_member_count', 'private_member_present_count', 'nonpublic_member_present_count']) counts[name] = '';
  }
  if (!actual) counts.unmapped_shopify_member_count = counts.ambiguous_shopify_member_count = '';
  return {counts, rows, membershipMatch, countMatch: actual && sourceComplete ? same(actual.size === counts.source_published_member_count) : UNKNOWN};
}

/** Full collection field and membership comparison. Native IDs are assigned only from exact source markers. */
export function compareCollectionAudit(source, destination, sourceCatalog, destinationCatalog, {stop = () => false} = {}) {
  if (!source.origin || source.origin !== sourceCatalog.origin || !destination.shop.myshopifyDomain || !destination.shop.id ||
      destination.shop.myshopifyDomain !== destinationCatalog.shop.myshopifyDomain ||
      destination.shop.id !== destinationCatalog.shop.id) throw Error('The collection audit snapshots use different stores.');
  function checkStop() { if (stop()) throw Error('Catalog audit stopped.'); }
  const scopeMarker = record => {
    const identity = marker(record);
    return identity?.[0] === source.origin ? key(...identity) : null;
  };
  const targetOwners = index(destination.collections, scopeMarker), targetHandles = index(destination.collections, record => record.handle);
  const sourceHandles = index(source.collections, record => record.expected?.handle);
  const sourceIds = new Set(source.collections.map(record => record.sourceId));
  const catalog = {
    origin: source.origin, checkStop,
    sourceProducts: new Map(sourceCatalog.products.map(product => ['woo:' + product.id, product])),
    shopifyProducts: new Map(destinationCatalog.products.map(product => [product.id, product])),
    productOwners: index(destinationCatalog.products, scopeMarker),
    productHandles: index(destinationCatalog.products, product => product.handle),
  };
  const rows = [], used = new Set();
  for (const record of source.collections) {
    checkStop();
    const owners = targetOwners.get(key(source.origin, record.sourceId)) || [];
    const handleCandidates = targetHandles.get(record.expected?.handle) || [];
    const target = owners.length === 1 ? owners[0] : null;
    const legacy = handleCandidates.filter(candidate => candidate !== target);
    const ownership = target ? 'matched' : owners.length > 1 || legacy.length > 1 ? 'ambiguous'
      : legacy.length || record.termEvidence !== 'verified' ? UNKNOWN : record.inMigrationScope === false ? NA : 'missing';
    if (target) used.add(target.id);
    const membership = readMembership(record, target, catalog);
    const checks = target ? {...collectionFields(record, target), membership_match: membership.membershipMatch, member_count_match: membership.countMatch} : {};
    const statuses = Object.values(checks);
    if (record.unsupported) statuses.push(UNSUPPORTED);
    const match = target ? ['ambiguous', 'different', 'missing', UNSUPPORTED, UNKNOWN].find(state => statuses.includes(state)) || 'matched' : ownership;
    rows.push({
      ...collectionRow(record, target, ownership),
      match, ...checks, ...membership.counts,
      marker_candidate_ids: ids(owners.map(owner => owner.id)),
      legacy_handle_candidate_ids: ids(legacy.map(candidate => candidate.id)),
      mapped_neighbor_collection_ids: ids(legacy.filter(candidate => marker(candidate)).map(candidate => candidate.id)),
    });
    for (const member of membership.rows) rows.push(member);
  }
  for (const target of destination.collections) {
    checkStop();
    if (used.has(target.id)) continue;
    const identity = marker(target);
    const [, kind] = /^woo:(category|brand):[1-9]\d*$/.exec(identity?.[1] || '') || [];
    const local = kind && identity[0] === source.origin;
    const match = local ? sourceIds.has(identity[1]) ? 'ambiguous'
      : source.coverage?.[kind]?.terms === 'verified' ? 'missing_in_source' : UNKNOWN : UNKNOWN;
    const candidates = sourceHandles.get(target.handle) || [];
    const members = membershipIds(target);
    rows.push({
      ...collectionRow(null, target, match), match,
      claimed_source_collection_id: local ? identity[1] : '',
      source_collection_candidate_ids: ids(candidates.map(candidate => candidate.sourceId)),
      shopify_member_count: members?.size ?? '',
    });
    for (const memberId of members || []) {
      checkStop();
      rows.push(memberRow(null, target, null, catalog.shopifyProducts.get(memberId) || {id: memberId}, match, {shopify_membership: 'present'}));
    }
  }
  return rows;
}
