import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {readContentAudit} from '../shopify-hosted/extensions/catalog-audit/src/content-audit.js';

const gid = (type, n) => `gid://shopify/${type}/${n}`;
const conn = {url: 'https://source.example.com/wordpress', key: 'ck_fixture', secret: 'cs_fixture'};
const shop = {id: gid('Shop', 1), name: 'Content shop', myshopifyDomain: 'content-shop.myshopify.com', currencyCode: 'BDT'};
const journal = {id: gid('Blog', 1), handle: 'journal'};
const extra = {id: gid('Blog', 2), handle: 'extra'};
const body = '<p>Content audit fixture.</p>';
const postSummary = '<p>Source post excerpt.</p>';
const connection = nodes => ({nodes, pageInfo: {hasNextPage: false, endCursor: null}});

function wp(id, slug, patch = {}) {
  return {id, slug, status: 'publish', title: {rendered: slug}, link: conn.url + '/' + slug + '/',
    content: {rendered: body, protected: false}, excerpt: {rendered: postSummary, protected: false}, ...patch};
}

function native(type, id, handle, patch = {}) {
  return {id: gid(type, id), __typename: type, handle, title: handle, body, isPublished: true, templateSuffix: null, metafield: null,
    ...(type === 'Article' ? {blog: journal, summary: postSummary} : {}), ...patch};
}

function fixture({pages = [], posts = [], media = [], files = [], nativePages = [], articles = [], blogs = [journal, extra],
  alterFetch = result => result, alterQuery = result => result} = {}) {
  const queries = [], requests = [];
  const fetcher = async (value, options) => {
    if (options.mode === 'cors') return new Response('original');
    const url = new URL(value), kind = url.pathname.split('/').at(-1), page = Number(url.searchParams.get('page'));
    requests.push({kind, page});
    assert.equal(url.origin, new URL(conn.url).origin);
    assert.equal(url.searchParams.get('orderby'), 'id');
    assert.equal(url.searchParams.get('order'), 'asc');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers?.Authorization, undefined);
    const entity = {pages, posts, media}[kind];
    assert.ok(entity);
    if (kind === 'media') assert.equal(url.searchParams.get('include'), '71');
    else assert.equal(url.searchParams.get('status'), 'publish');
    const total = entity.length;
    const result = alterFetch({rows: entity.slice((page - 1) * 100, page * 100), total: String(total), pages: String(Math.ceil(total / 100))},
      {kind, page, requests});
    const headers = {};
    if (result.total !== null) headers['X-WP-Total'] = result.total;
    if (result.pages !== null) headers['X-WP-TotalPages'] = result.pages;
    return new Response(JSON.stringify(result.rows), {headers});
  };
  const query = async (document, variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation, 'query');
    const name = operation.name.value;
    queries.push({name, variables});
    let data;
    switch (name) {
      case 'StoreCloneContentAuditTarget': data = {shop}; break;
      case 'StoreCloneContentAuditBlogs': data = {blogs: connection(blogs)}; break;
      case 'WooReconcilePages': data = {pages: connection(nativePages)}; break;
      case 'WooReconcileArticles': data = {articles: connection(articles)}; break;
      case 'StoreCloneContentAuditFields': data = {shop, nodes: variables.ids.map(id => [...nativePages, ...articles].find(row => row.id === id))}; break;
      case 'WooMediaLookup':
        assert.match(variables.q, /^filename:"storeclone-[a-f0-9]{32}\.webp"$/);
        data = {files: connection(files)};
        break;
      default: assert.fail(name);
    }
    return alterQuery(data, {name, variables, queries});
  };
  return {query, fetcher, queries, requests};
}

test('audits native fields, target blog placement, and legacy or unsupported WordPress content', async () => {
  const home = wp(1, 'hidden-home', {link: conn.url + '/?route=front'});
  const secret = wp(3, 'secret', {title: {rendered: 'Protected heading'}, content: {rendered: 'Protected body', protected: true}});
  const policy = wp(4, 'shipping', {title: {rendered: 'Shipping &amp; returns'}});
  const source = fixture({
    pages: [home, wp(2, 'cart'), secret, policy, wp(5, 'contact-us', {title: {rendered: 'Contact Us'}}),
      wp(6, 'missing'), wp(7, 'builder', {content: {rendered: '<p>[woocommerce_checkout]</p>'}}),
      wp(8, 'same-slug'), wp(9, 'same-slug'), wp(10, 'embed', {content: {rendered: '<p>Video</p><iframe src="https://youtube.com/embed/testing"></iframe>'}}),
      wp(104652, 'communication-preferences', {content: {rendered: '<p>[automatewoo_communication_preferences]</p>\n'}})],
    posts: [wp(1, 'guide'), wp(2, 'different-blog'), wp(3, 'collision')],
    nativePages: [native('Page', 4, 'shipping', {title: 'Shipping & returns', isPublished: false, templateSuffix: 'alternate'}),
      native('Page', 5, 'contact'), native('Page', 8, 'same-slug'), native('Page', 10, 'embed'), native('Page', 15, 'shopify-only')],
    articles: [native('Article', 11, 'guide', {summary: '<p>Different excerpt.</p>'}),
      native('Article', 12, 'different-blog', {blog: extra}),
      native('Article', 13, 'collision'), native('Article', 14, 'collision', {blog: extra})],
  });
  const result = await readContentAudit(conn, shop.myshopifyDomain, {...source, blogHandle: 'journal'});
  assert.deepEqual(result.sourceCounts, {pages: 11, posts: 3});
  assert.deepEqual(result.destinationCounts, {pages: 5, blogs: 2, posts: 4});
  const page = id => result.rows.find(r => r.record === 'page' && r.source_id === id);
  const post = id => result.rows.find(r => r.record === 'post' && r.source_id === id);
  assert.match(page(1).reason, /theme/);
  assert.match(page(2).reason, /commerce route/);
  assert.equal(page(3).match, 'unsupported');
  assert.doesNotMatch(JSON.stringify(result), /Protected heading|Protected body/);
  assert.deepEqual([page(4).title_match, page(4).handle_match, page(4).body_match, page(4).publication_match, page(4).destination_template_suffix],
    ['matched', 'matched', 'matched', 'different', 'alternate']);
  assert.deepEqual([page(5).match, page(6).match, page(7).match, page(8).match, page(9).match],
    ['ambiguous', 'missing', 'unsupported', 'ambiguous', 'ambiguous']);
  assert.deepEqual([page(10).body_match, page(10).inline_media_match], ['unverified', 'unsupported']);
  assert.equal(page(104652).match, 'unsupported');
  assert.match(page(104652).reason, /shortcode/);
  assert.deepEqual([post(1).summary_match, post(1).blog_match, post(2).blog_match, post(3).match],
    ['different', 'matched', 'different', 'ambiguous']);
  assert.equal(result.rows.find(row => row.destination_handle === 'shopify-only').match, 'destination_only');
  assert.match(result.warnings[0], /Private content, theme rendering/);
  assert.deepEqual(source.queries.find(q => q.name === 'StoreCloneContentAuditFields').variables.ids,
    [gid('Page', 4), gid('Page', 10), gid('Article', 11), gid('Article', 12)]);
});

test('resolves WordPress source markers before handles and holds conflicting claims', async () => {
  const marker = async (kind, id) => ({value: JSON.stringify(await fingerprint([conn.url, kind, id]))});
  const duplicate = await marker('posts', 2);
  const fixtures = {
    pages: [wp(1, 'renamed-page'), wp(2, 'foreign-identity')],
    posts: [wp(1, 'moved-article'), wp(2, 'duplicate-identity')],
    nativePages: [native('Page', 11, 'old-page', {metafield: await marker('pages', 1)}),
      native('Page', 12, 'renamed-page'), native('Page', 13, 'foreign-identity', {metafield: await marker('pages', 3)})],
    articles: [native('Article', 14, 'old-article', {metafield: await marker('posts', 1), blog: extra}),
      native('Article', 15, 'moved-article'), native('Article', 16, 'duplicate-old-one', {metafield: duplicate}),
      native('Article', 17, 'duplicate-old-two', {metafield: duplicate, blog: extra})],
  };
  const run = fixture(fixtures);
  const {rows} = await readContentAudit(conn, shop.myshopifyDomain, {...run, blogHandle: 'journal'});
  const [renamed, conflicting, moved, repeated, ...onlyInShopify] = rows;
  assert.deepEqual([renamed.destination_id, renamed.match_method, renamed.handle_match, renamed.title_match, renamed.body_match, renamed.match],
    [gid('Page', 11), 'source_marker', 'different', 'different', 'matched', 'different']);
  assert.deepEqual([moved.destination_id, moved.match_method, moved.destination_blog, moved.blog_match, moved.body_match, moved.summary_match],
    [gid('Article', 14), 'source_marker', 'extra', 'different', 'matched', 'matched']);
  assert.deepEqual([conflicting.match, repeated.match], ['ambiguous', 'ambiguous']);
  assert.match(conflicting.reason, /conflicting source identity/);
  assert.match(repeated.reason, /More than one Shopify record/);
  assert.deepEqual(onlyInShopify.map(row => [row.match, row.destination_id]),
    [['destination_only', gid('Page', 12)], ['destination_only', gid('Article', 15)]]);
  assert.equal(run.queries.filter(q => q.name === 'WooReconcileArticles').length, 1);
  assert.deepEqual(run.queries.find(q => q.name === 'StoreCloneContentAuditFields').variables.ids,
    [gid('Page', 11), gid('Article', 14)]);
  assert.doesNotMatch(JSON.stringify(rows), /[a-f0-9]{64}/);

  const drift = fixture({...fixtures, alterQuery: (result, {name}) => name === 'StoreCloneContentAuditFields'
    ? {...result, nodes: [{...result.nodes[0], metafield: null}, ...result.nodes.slice(1)]} : result});
  await assert.rejects(readContentAudit(conn, shop.myshopifyDomain, drift), /Shopify content changed/);
});

test('verifies ready inline file identity and distinguishes wrong alt text from unresolved media', async () => {
  const original = conn.url + '/wp-content/uploads/fixture.webp';
  const filename = 'storeclone-' + (await fingerprint([conn.url, 'media', 71])).slice(0, 32) + '.webp';
  const image = {id: 71, media_type: 'image', mime_type: 'image/webp', source_url: original, alt_text: 'File alt'};
  const cdn = 'https://cdn.shopify.com/s/files/1/'+filename+'?v=7';
  const file = {id: gid('MediaImage', 71), fileStatus: 'READY', alt: 'File alt', updatedAt: '2026-11-29T08:00:00Z', image: {url: cdn},
    imageOriginalSource: {url:'https://cdn.shopify.com/original/'+filename+'?signed=source', fileSize:8}};
  const img = '<img class="wp-image-71" src="'+original+'" alt="Inline &amp; alt">';
  const expected = '<p>Before <img src="'+cdn+'" alt="Inline &amp; alt"></p>';
  const source = {pages: [wp(1, 'photo', {content: {rendered: '<p>Before '+img+'</p>'}})], media: [image]};
  for (const [files, actual, mediaMatch, bodyMatch, overall] of [
    [[file], expected, 'matched', 'matched', 'matched'],
    [[file], expected.replace('Inline &amp; alt', 'Another alt'), 'different', 'different', 'different'],
    [[], expected, 'unverified', 'unverified', 'unverified'],
  ]) {
    const run = fixture({...source, files, nativePages: [native('Page', 1, 'photo', {body: actual})]});
    const {rows: [row]} = await readContentAudit(conn, shop.myshopifyDomain, run);
    assert.deepEqual([row.inline_media_match, row.body_match, row.match, row.source_inline_media, row.destination_inline_media],
      [mediaMatch, bodyMatch, overall, 1, 1]);
    assert.doesNotMatch(JSON.stringify(row), /fixture\.webp|<img|Inline &amp; alt/);
  }
});

test('requires exact public pagination and rechecks counts, head records, and destination scope', async t => {
  const pages = Array.from({length: 101}, (_, i) => wp(i + 10, 'page-' + i));
  const good = fixture({pages});
  const report = await readContentAudit(conn, shop.myshopifyDomain, good);
  assert.equal(report.sourceCounts.pages, 101);
  assert.equal(report.rows[0].source_snapshot_evidence, 'head_rechecked');
  assert.equal(report.rows[100].source_snapshot_evidence, 'single_read');
  assert.deepEqual(good.requests.filter(value => value.kind === 'pages').map(value => value.page), [1, 2, 1]);
  const changedHead = patch => (result, {kind, page, requests}) => kind === 'pages' && page === 1 && requests.length > 2
    ? {...result, rows: [{...result.rows[0], ...patch}, ...result.rows.slice(1)]} : result;
  for (const [label, alterFetch, alterQuery, error] of [
    ['missing headers', result => ({...result, total: null}), undefined, /exact content pagination/],
    ['repeated source ID', (result, {page}) => page === 2 ? {...result, rows: [wp(109, 'duplicate')]} : result, undefined, /census changed or returned repeated IDs/],
    ['changed source count', (result, {page}) => page === 2
      ? {...result, total: '102', rows: [...result.rows, wp(111, 'added')]} : result, undefined, /census changed/],
    ['head slug changed', changedHead({slug: 'edited'}), undefined, /changed before the audit finished/],
    ['head permalink changed', changedHead({link: conn.url + '/edited/'}), undefined, /changed before the audit finished/],
    ['head status changed', changedHead({status: 'private'}), undefined, /changed before the audit finished/],
    ['head ID changed', changedHead({id: 9}), undefined, /changed before the audit finished/],
    ['destination switched', undefined, (result, {name, queries}) => name === 'StoreCloneContentAuditTarget' && queries.length > 1
      ? {...result, shop: {...shop, id: gid('Shop', 2)}} : result, /destination changed/],
  ]) {
    await t.test(label, async () => {
      const run = fixture({pages, alterFetch, alterQuery});
      await assert.rejects(readContentAudit(conn, shop.myshopifyDomain, run), error);
    });
  }
});

test('holds only rendered rows that drifted and omits their stale or protected content evidence', async () => {
  const pages = [wp(1, 'stable'), wp(2, 'changed-title'), wp(3, 'changed-body'), wp(4, 'protected-later', {
    title: {rendered: 'Sensitive original title'},
  })];
  const posts = [wp(1, 'changed-excerpt'), wp(2, 'stable-post')];
  const run = fixture({
    pages, posts,
    nativePages: pages.map(row => native('Page', row.id, row.slug, {title: row.title.rendered})),
    articles: posts.map(row => native('Article', row.id, row.slug)),
    alterFetch: (result, {kind, page, requests}) => {
      if (page !== 1 || requests.filter(request => request.kind === kind).length === 1) return result;
      const [first, second, third, fourth] = result.rows;
      if (kind === 'posts') return {...result, rows: [
        {...first, excerpt: {rendered: 'New excerpt from renderer', protected: false}}, second,
      ]};
      const reordered = {...Object.fromEntries(Object.entries(first).reverse()),
        content: {protected: false, dynamic_debug: 'Ignored', rendered: body}};
      return {...result, rows: [
        reordered,
        {...second, title: {rendered: 'New renderer title'}},
        {...third, content: {rendered: '<p>New body from renderer</p>', protected: false}},
        {...fourth, content: {rendered: 'Newly protected content', protected: true}},
      ]};
    },
  });
  const result = await readContentAudit(conn, shop.myshopifyDomain, {...run, blogHandle: 'journal'});
  assert.deepEqual(result.rows.map(row => [row.record, row.source_id, row.match, row.source_snapshot_evidence]), [
    ['page', 1, 'matched', 'head_rechecked'],
    ['page', 2, 'unverified', 'render_changed'],
    ['page', 3, 'unverified', 'render_changed'],
    ['page', 4, 'unverified', 'render_changed'],
    ['post', 1, 'unverified', 'render_changed'],
    ['post', 2, 'matched', 'head_rechecked'],
  ]);
  for (const row of result.rows.filter(row => row.source_snapshot_evidence === 'render_changed')) {
    assert.equal(row.title_match, 'unverified');
    assert.equal(row.body_match, 'unverified');
    assert.equal(row.inline_media_match, 'unverified');
    assert.equal(row.publication_match, 'unverified');
    assert.equal(row.source_title, undefined);
    assert.equal(row.destination_title, undefined);
    assert.equal(row.destination_id, undefined);
    assert.equal(row.source_inline_media, undefined);
  }
  assert.doesNotMatch(JSON.stringify(result), /Sensitive original title|New renderer title|New body from renderer|Newly protected content|New excerpt from renderer/);
  assert.match(result.warnings.at(-1), /changed for 4 records/);
});

test('reports blog placement as unverified without a selected target and stops before querying on cancel', async () => {
  const run = fixture({posts: [wp(1, 'guide')], articles: [native('Article', 1, 'guide')]});
  const report = await readContentAudit(conn, shop.myshopifyDomain, run);
  assert.equal(report.rows[0].blog_match, 'unverified');
  assert.equal(report.rows[0].match, 'unverified');
  assert.match(report.warnings.at(-1), /Choose the destination blog/);
  const stopped = fixture();
  await assert.rejects(readContentAudit(conn, shop.myshopifyDomain, {...stopped, stop: () => true}), /stopped/);
  assert.equal(stopped.queries.length, 0);
});
