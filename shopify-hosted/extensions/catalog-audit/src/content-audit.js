import {adminQuery} from '../../app-home/src/admin.js';
import {pageCheck, previewContent, sourcePage} from '../../app-home/src/additional.js';
import {descriptionHtml, publicHttps} from '../../app-home/src/catalog.js';
import {contentMatch, readContentIndex, wordpressTitle} from '../../app-home/src/content-reconcile.js';
import {fingerprint, sameJson} from '../../app-home/src/values.js';

const TARGET = `query StoreCloneContentAuditTarget {shop{id name myshopifyDomain currencyCode}}`;
const BLOGS = `query StoreCloneContentAuditBlogs($after:String) {
  blogs(first:75,after:$after){nodes{id handle} pageInfo{hasNextPage endCursor}}
}`;
const DETAILS = `query StoreCloneContentAuditFields($ids:[ID!]!) {
  shop{id name myshopifyDomain currencyCode}
  nodes(ids:$ids){
    id __typename
    ... on Page {handle title body isPublished templateSuffix metafield(key:"storeclone_source_identity"){value}}
    ... on Article {handle title body summary isPublished templateSuffix blog{id handle} metafield(key:"storeclone_source_identity"){value}}
  }
}`;

const slug = /^[a-z0-9][a-z0-9_-]{0,254}$/;
const count = /^(0|[1-9]\d*)$/;
const reservedPage = /^(cart|checkout|my-account|shop)$/;
const state = (expected, actual) => expected === actual ? 'matched' : 'different';
const unverified = 'unverified';
const na = 'not_applicable';
const wpEntity = kind => kind === 'pages' ? 'page' : 'post';
const destinationType = kind => kind === 'pages' ? 'Page' : 'Article';
const validId = (type, id) => typeof id === 'string' && new RegExp(`^gid://shopify/${type}/[1-9]\\d*$`).test(id);

function checkedSourcePage(response, page) {
  if (typeof response.total !== 'string' || typeof response.pages !== 'string' ||
      !count.test(response.total) || !count.test(response.pages)) {
    throw Error('WordPress did not provide exact content pagination headers.');
  }
  return pageCheck(response, page);
}

const sourceIdentity = row => [row.id, row.status, row.slug, row.link];
const sourceRender = row => [
  row.title?.rendered, row.content?.rendered, row.excerpt?.rendered,
  row.content?.protected, row.excerpt?.protected,
];

async function recheckSourceHead(conn, kind, source, fetcher) {
  const head = await sourcePage(conn, kind, 1, fetcher);
  if (!sameJson(checkedSourcePage(head, 1), source.counts) ||
      !sameJson(head.body.map(sourceIdentity), source.first.map(sourceIdentity))) {
    throw Error('The WordPress content changed before the audit finished.');
  }
  const evidence = new Map();
  for (const [position, row] of head.body.entries()) {
    evidence.set(row.id, sameJson(sourceRender(row), sourceRender(source.first[position])) ? 'head_rechecked' : 'render_changed');
  }
  return evidence;
}

function heldRenderRow({record, source_id, source_handle}) {
  return {
    record, source_id, source_handle, source_snapshot_evidence: 'render_changed',
    title_match: unverified, handle_match: unverified, body_match: unverified,
    summary_match: record === 'post' ? unverified : na, publication_match: unverified,
    blog_match: record === 'post' ? unverified : na, inline_media_match: unverified,
    match: unverified, reason: 'WordPress rendering or protection changed during the audit.',
  };
}

async function readSource(conn, kind, fetcher, onProgress) {
  const rows = [];
  let first, expected, page = 1;
  do {
    const result = await sourcePage(conn, kind, page, fetcher);
    const counts = checkedSourcePage(result, page);
    if (page === 1) {
      first = result.body;
      expected = counts;
    } else if (!sameJson(counts, expected) || result.body[0]?.id <= rows.at(-1)?.id) {
      throw Error('The WordPress content census changed or returned repeated IDs.');
    }
    rows.push(...result.body);
    onProgress({phase: 'wordpress', kind, done: rows.length, total: expected.total});
  } while (++page <= expected.pages);
  return {rows, first, counts: expected};
}

async function readBlogs(query) {
  const blogs = new Map(), ids = new Set(), cursors = new Set();
  let after = null;
  do {
    const {blogs: page} = await query(BLOGS, {after});
    const {hasNextPage, endCursor} = page?.pageInfo || {};
    if (!Array.isArray(page?.nodes) || page.nodes.length > 75 || typeof hasNextPage !== 'boolean' ||
        (hasNextPage && (!page.nodes.length || typeof endCursor !== 'string' || !endCursor || cursors.has(endCursor)))) {
      throw Error('Shopify returned an incomplete blog index.');
    }
    for (const blog of page.nodes) {
      if (!validId('Blog', blog?.id) || typeof blog.handle !== 'string' || !blog.handle ||
          blogs.has(blog.handle) || ids.has(blog.id)) throw Error('Shopify returned ambiguous blog identifiers.');
      ids.add(blog.id);
      blogs.set(blog.handle, blog);
    }
    after = hasNextPage ? endCursor : null;
    if (after) cursors.add(after);
  } while (after);
  return blogs;
}

async function readDestinationIndexes(query) {
  const blogs = await readBlogs(query);
  const blogsById = new Map([...blogs.values()].map(blog => [blog.id, blog]));
  const byKind = {};
  for (const kind of ['pages', 'posts']) {
    const index = await readContentIndex(query, kind);
    const targets = new Map(), byHandle = new Map();
    for (const {id, handle, blog: articleBlog, metafield} of index.rows) {
      const blog = blogsById.get(articleBlog?.id);
      if (!validId(destinationType(kind), id) || targets.has(id) || kind === 'posts' && !blog) {
        throw Error('Shopify returned invalid or repeated content IDs or an unknown article blog.');
      }
      const target = {id, handle, blog, marker: metafield?.value ?? null};
      targets.set(id, target);
      if (!byHandle.has(handle)) byHandle.set(handle, []);
      byHandle.get(handle).push(target);
    }
    byKind[kind] = {index, targets, byHandle};
  }
  return {blogs, byKind};
}

function sourceIssue(row, kind, origin) {
  if (row.status !== 'publish' || row.content?.protected || row.excerpt?.protected) return 'Private or password-protected WordPress content.';
  if (!slug.test(row.slug || '')) return 'The WordPress slug is outside the supported Shopify handle format.';
  if (row.link) {
    try {
      if (typeof row.link !== 'string') throw Error();
      const url = publicHttps(row.link, origin + '/');
      const base = new URL(origin);
      if (url.origin !== base.origin) return 'The WordPress permalink points outside the selected source.';
      if (kind === 'pages' && url.pathname.replace(/\/$/, '') === base.pathname.replace(/\/$/, '')) return 'The homepage is controlled by the Shopify theme.';
    } catch {
      return 'The WordPress permalink could not be verified.';
    }
  }
  if (kind === 'pages' && reservedPage.test(row.slug)) return 'This commerce route is controlled by Shopify.';
  if (/\[(?:woocommerce_(?:cart|checkout|my_account)|product_page)(?:\s|\])/i.test(row.content?.rendered || '')) {
    return 'The WordPress body contains a commerce shortcode.';
  }
  return '';
}

function mediaEvidence(html) {
  let embedded = 0;
  const images = [];
  descriptionHtml(html, tag => {
    if (/^<(audio|video|iframe|embed|object)\b/i.test(tag)) embedded++;
    if (/^<img\b/i.test(tag)) {
      const attributes = new Map();
      for (const [, raw, double, single, bare] of tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
        const key = raw.toLowerCase();
        if (key === 'src' || key === 'alt') attributes.set(key, attributes.has(key) ? null : (double ?? single ?? bare).replace(/&(?:amp|#0*38|#x0*26);/gi, '&'));
      }
      images.push([attributes.get('src') || null, attributes.has('alt') ? attributes.get('alt') : '']);
    }
    return '';
  });
  return {images, embedded};
}

function inlineEvidence(row, actual, input, post) {
  const source = [mediaEvidence(row.content?.rendered), ...(post ? [mediaEvidence(row.excerpt?.rendered)] : [])];
  const destination = [mediaEvidence(actual.body), ...(post ? [mediaEvidence(actual.summary)] : [])];
  const total = records => records.reduce((sum, evidence) => sum + evidence.images.length + evidence.embedded, 0);
  const sourceCount = total(source), destinationCount = total(destination);
  let match = unverified;
  if (source.some(evidence => evidence.embedded)) match = 'unsupported';
  else if (input) {
    const expected = [mediaEvidence(input.body), ...(post ? [mediaEvidence(input.summary)] : [])];
    match = state(true, sameJson(expected, destination));
  }
  return {inline_media_match: match, source_inline_media: sourceCount, destination_inline_media: destinationCount};
}

function resultState(fields) {
  return ['different', 'missing', 'unsupported', unverified].find(value => Object.values(fields).includes(value)) || 'matched';
}

async function candidates(source, destination, conn, query) {
  const planned = [], represented = new Set();
  for (const kind of ['pages', 'posts']) {
    const {index, targets, byHandle} = destination.byKind[kind];
    const countBySlug = new Map(), representedMarkers = new Set();
    for (const row of source[kind].rows) {
      countBySlug.set(row.slug, (countBySlug.get(row.slug) || 0) + 1);
    }
    for (const row of source[kind].rows) {
      const marker = JSON.stringify(await fingerprint([conn.url, kind, row.id]));
      const owned = index.markers.has(marker);
      const hits = byHandle.get(row.slug) || [];
      if (owned) representedMarkers.add(marker);
      else for (const hit of hits) represented.add(hit.id);
      const issue = sourceIssue(row, kind, conn.url);
      const record = {record: wpEntity(kind), source_id: row.id, source_handle: row.slug || ''};
      if (issue) {
        planned.push({record: {...record, match: 'unsupported', reason: issue}});
        continue;
      }
      const title = wordpressTitle(row.title?.rendered);
      record.source_title = title;
      if (owned) {
        const target = targets.get(index.markers.get(marker));
        if (target) planned.push({record, row, target, kind, method: 'source_marker'});
        else planned.push({record: {...record, match: 'ambiguous', reason: 'More than one Shopify record claims this WordPress source identity.'}});
      } else if (hits.some(hit => hit.marker !== null)) {
        planned.push({record: {...record, match: 'ambiguous', reason: 'A Shopify record using this handle has a conflicting source identity.'}});
      } else if (countBySlug.get(row.slug) > 1 || hits.length > 1) {
        planned.push({record: {...record, match: 'ambiguous', reason: 'More than one eligible content record uses this handle.'}});
      } else if (hits.length === 1) {
        planned.push({record, row, target: hits[0], kind, method: 'exact_handle'});
      } else {
        const legacy = await contentMatch(index, {handle: row.slug, title}, query) === 'review';
        planned.push({record: {...record, match: legacy ? 'ambiguous' : 'missing', reason: legacy
          ? 'A similar Shopify title or handle requires identity review.'
          : 'No Shopify page or article has this WordPress handle.'}});
      }
    }
    for (const target of targets.values()) if (representedMarkers.has(target.marker)) represented.add(target.id);
  }
  return {planned, represented};
}

export async function readContentAudit(conn, expectedDomain, {
  query = adminQuery, fetcher = fetch, blogHandle = '', stop = () => false, onProgress = () => {},
} = {}) {
  const domain = typeof expectedDomain === 'string' ? expectedDomain.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw Error('Select a Shopify shop before auditing content.');
  if (typeof blogHandle !== 'string' || (blogHandle && !slug.test(blogHandle))) throw Error('Select a valid Shopify blog handle.');
  const origin = publicHttps(conn?.url);
  if (origin.search || origin.hash || origin.href.replace(/\/$/, '') !== conn.url) throw Error('Select a valid WordPress source.');
  const running = () => { if (stop()) throw Error('Content audit stopped.'); };
  let shop;
  function checkedShop(data) {
    const current = data?.shop;
    if (current?.myshopifyDomain !== domain || !validId('Shop', current.id) ||
        (shop && !sameJson([current.id, current.myshopifyDomain, current.currencyCode], [shop.id, shop.myshopifyDomain, shop.currencyCode]))) {
      throw Error('The Shopify destination changed during the content audit.');
    }
    shop ||= current;
  }
  async function read(operation, variables) {
    running();
    if (!/^\s*(?:query(?=[\s({])|\{)/.test(operation) || /\b(?:mutation|subscription)\b/.test(operation)) {
      throw Error('The content audit accepts read-only Shopify queries.');
    }
    const data = await query(operation, variables);
    running();
    if (operation === TARGET || operation === DETAILS) checkedShop(data);
    return data;
  }
  async function fetchPublic(url, options) {
    running();
    const response = await fetcher(url, options);
    running();
    return response;
  }
  await read(TARGET);
  const pages = await readSource(conn, 'pages', fetchPublic, onProgress);
  const posts = await readSource(conn, 'posts', fetchPublic, onProgress);
  const source = {pages, posts};
  onProgress({phase: 'shopify'});
  const destination = await readDestinationIndexes(read);
  const {planned, represented} = await candidates(source, destination, conn, read);
  const mapped = planned.filter(item => item.target);
  const records = new Map();
  for (let i = 0; i < mapped.length; i += 25) {
    const batch = mapped.slice(i, i + 25);
    const {nodes} = await read(DETAILS, {ids: batch.map(item => item.target.id)});
    if (!Array.isArray(nodes) || nodes.length !== batch.length) throw Error('Shopify content changed during the audit.');
    for (const [position, item] of batch.entries()) {
      const node = nodes[position], {target, kind} = item;
      if (node?.id !== target.id || node.handle !== target.handle || node.__typename !== destinationType(kind) ||
          (node.metafield?.value ?? null) !== target.marker ||
          typeof node.title !== 'string' || typeof node.body !== 'string' || typeof node.isPublished !== 'boolean' ||
          (target.blog && (node.blog?.id !== target.blog.id || node.blog.handle !== target.blog.handle ||
            (node.summary !== null && typeof node.summary !== 'string')))) {
        throw Error('Shopify content changed during the audit.');
      }
      records.set(node.id, node);
    }
  }

  const rows = [];
  for (const {record, target, row, kind, method} of planned) {
    running();
    if (!target) {
      rows.push(record);
      continue;
    }
    const actual = records.get(target.id), post = kind === 'posts', preview = {};
    try {
      await previewContent(preview, row, kind, target.blog?.id, conn, read, fetchPublic);
    } catch {
      running();
    }
    const input = preview.payload?.input;
    const fields = {
      title_match: record.source_title ? state(record.source_title, actual.title) : unverified,
      handle_match: state(record.source_handle, actual.handle),
      body_match: input ? state(input.body, actual.body) : unverified,
      summary_match: post ? input ? state(input.summary, actual.summary ?? '') : unverified : na,
      publication_match: state(true, actual.isPublished),
      blog_match: post ? blogHandle ? destination.blogs.has(blogHandle) ? state(blogHandle, actual.blog.handle) : 'missing' : unverified : na,
    };
    const media = inlineEvidence(row, actual, input, post);
    rows.push({...record, destination_id: actual.id, destination_handle: actual.handle, destination_title: actual.title,
      destination_published: actual.isPublished, destination_blog: actual.blog?.handle || '',
      destination_template_suffix: actual.templateSuffix || '', match_method: method,
      ...fields, ...media, match: resultState({...fields, inline_media_match: media.inline_media_match}),
      ...(!input ? {reason: 'The import-compatible body or inline media could not be verified.'} : {})});
    onProgress({phase: 'compare', done: rows.length, total: planned.length});
  }
  for (const [kind, index] of Object.entries(destination.byKind)) {
    for (const target of index.targets.values()) {
      if (represented.has(target.id)) continue;
      rows.push({record: wpEntity(kind), destination_id: target.id, destination_handle: target.handle,
        destination_blog: target.blog?.handle || '', match: 'destination_only', reason: 'No public WordPress record was associated with this Shopify content.'});
    }
  }
  const evidence = {
    page: await recheckSourceHead(conn, 'pages', pages, fetchPublic),
    post: await recheckSourceHead(conn, 'posts', posts, fetchPublic),
  };
  await read(TARGET);
  let renderChanges = 0;
  const audited = rows.map(row => {
    if (row.source_id === undefined) return row;
    const proof = evidence[row.record].get(row.source_id) || 'single_read';
    if (proof !== 'render_changed') return {...row, source_snapshot_evidence: proof};
    renderChanges++;
    return heldRenderRow(row);
  });
  const warnings = [
    'The WordPress REST census covers public pages and posts. Private content, theme rendering, app routes and redirects are outside its coverage.',
    'Source identity markers establish migration provenance. Unmarked exact handles identify candidates for comparison. Public storefront access remains unverified.',
  ];
  if (renderChanges) warnings.push(`WordPress rendered content or protection changed for ${renderChanges} records. Their comparisons need review.`);
  if (!blogHandle && posts.rows.length) warnings.push('Choose the destination blog to verify article placement.');
  return {shop, sourceCounts: {pages: pages.rows.length, posts: posts.rows.length}, destinationCounts: {
    pages: destination.byKind.pages.targets.size, blogs: destination.blogs.size, posts: destination.byKind.posts.targets.size,
  }, rows: audited, warnings};
}
