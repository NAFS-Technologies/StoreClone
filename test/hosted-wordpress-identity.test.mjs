import assert from 'node:assert/strict';
import test from 'node:test';
import {executeAdditional, scanAdditional} from '../shopify-hosted/extensions/app-home/src/additional.js';
import {fingerprint} from '../shopify-hosted/extensions/app-home/src/values.js';
import {connection} from '../shopify-hosted/extensions/app-home/src/woo.js';

const origin = 'https://source.example.com/wordpress';
const conn = connection(origin, 'ck_' + 'a'.repeat(40), 'cs_' + 'b'.repeat(40));
const shop = {myshopifyDomain: 'target.myshopify.com', currencyCode: 'BDT'};
const gid = (kind, id) => `gid://shopify/${kind}/${id}`;
const blogs = [{id: gid('Blog', 1), handle: 'beauty'}, {id: gid('Blog', 2), handle: 'news'}];
const page = (nodes, endCursor = null) => ({nodes, pageInfo: {hasNextPage: endCursor !== null, endCursor}});
const sourceId = 55;
const token = (entity, id = sourceId) => fingerprint([origin, entity, id]);
const appField = value => ({namespace: '$app', key: 'storeclone_source_identity', type: 'json', value: JSON.stringify(value)});

function fixture(entity = 'pages') {
  const isPost = entity === 'posts';
  const source = {id: sourceId, slug: 'original-guide', title: {rendered: 'Original guide'}, status: 'publish',
    content: {rendered: '<p>The same page body.</p>'}, ...(isPost ? {excerpt: {rendered: '<p>Some context.</p>'}} : {})};
  const records = [], writes = [], globalArticlePages = [];
  let revision = 0, history = null;

  function addNative({slug = source.slug, title = source.title.rendered, marker = null, blog = blogs[0], body = source.content.rendered} = {}) {
    const type = isPost ? 'Article' : 'Page';
    const item = {id: gid(type, records.length + 1), __typename: type, handle: slug, title, body,
      isPublished: false, metafield: marker ? {value: JSON.stringify(marker)} : null,
      ...(isPost ? {blog: {id: blog.id}, summary: source.excerpt.rendered} : {})};
    records.push(item);
    return item;
  }

  const query = async (document, variables) => {
    if (document.startsWith('query HistoryPermissions')) return {shop, currentAppInstallation: {accessScopes: [{handle: 'write_content'}]}};
    if (document.startsWith('query ImportBlogs')) return {blogs: page(blogs)};
    if (document.startsWith('query WooReconcilePages')) return {pages: page(records)};
    if (document.startsWith('query WooReconcileArticles')) {
      if (variables.blog) return {blog: {id: variables.blog, articles: page(records.filter(row => row.blog.id === variables.blog))}};
      globalArticlePages.push(variables.after);
      const offset = variables.after === null ? 0 : Number(variables.after);
      return {articles: page(records.slice(offset, offset + 1), offset + 1 < records.length ? String(offset + 1) : null)};
    }
    if (document.startsWith('query WooReconcileContent')) return {node: records.find(row => row.id === variables.id) ?? null};
    if (document.startsWith('query ReadAppField')) return {currentAppInstallation: {id: gid('AppInstallation', 1), metafield: history}};
    if (document.startsWith('mutation WriteAppField')) {
      const {value, compareDigest} = variables.fields[0];
      assert.equal(compareDigest, history?.compareDigest ?? null);
      history = {value, compareDigest: String(++revision)};
      return {metafieldsSet: {metafields: [history], userErrors: []}};
    }
    if (document.startsWith('mutation HistoryContentCreate')) {
      const {input} = variables;
      const field = input.metafields?.find(row => row.namespace === '$app' && row.key === 'storeclone_source_identity');
      const item = addNative({slug: input.handle, title: input.title, marker: field ? JSON.parse(field.value) : null,
        blog: blogs.find(blog => blog.id === input.blogId), body: input.body});
      writes.push({input, id: item.id});
      return {[isPost ? 'articleCreate' : 'pageCreate']: {[isPost ? 'article' : 'page']: item, userErrors: []}};
    }
    assert.fail('Unexpected Shopify operation ' + document.split(/[({]/)[0]);
  };
  const fetcher = async url => {
    assert.ok(new URL(url).pathname.endsWith('/wp-json/wp/v2/' + entity));
    return new Response(JSON.stringify([{...source, link: `${origin}/${source.slug}/`}]), {headers: {'X-WP-Total': '1', 'X-WP-TotalPages': '1'}});
  };
  const scan = (blogHandle = blogs[0].handle) => scanAdditional(conn, {entity, blogHandle, authorized: true, crossCheck: true}, query, fetcher);
  const execute = plan => executeAdditional(plan, {query, fetcher, sourceConnection: conn, confirmed: true});
  function replaceRecentReceipts() {
    const recent = Array.from({length: 500}, (_, i) => i.toString(16).padStart(64, '0'));
    history = {...history, value: JSON.stringify({...JSON.parse(history.value), recent})};
  }
  return {source, records, writes, globalArticlePages, addNative, scan, execute, replaceRecentReceipts};
}

test('a WordPress page keeps its source identity after a rename and receipt eviction', async () => {
  const m = fixture();
  const original = await m.scan();
  const identity = await token('pages');
  assert.equal(original.records[0].token, identity);
  assert.deepEqual(await m.execute(original), [{position: 1, status: 'created', id: gid('Page', 1)}]);
  const unchanged = await m.scan();
  assert.equal(unchanged.records[0].skip, true);
  assert.deepEqual(await m.execute(unchanged), [{position: 1, status: 'skipped'}]);
  m.replaceRecentReceipts();
  m.source.slug = 'renamed-guide';
  m.source.title = {rendered: 'Renamed guide'};
  const renamed = await m.scan();
  assert.equal(renamed.records[0].token, identity);
  assert.match(renamed.records[0].issue, /content match uncertain/i);
  assert.deepEqual((await m.execute(renamed)).map(row => row.status), ['review']);
  assert.deepEqual(m.records.map(row => row.handle), ['original-guide']);
  assert.deepEqual(m.writes[0].input.metafields, [appField(identity)]);
});

test('a globally linked WordPress article moved to another Shopify blog is held for review', async () => {
  const m = fixture('posts');
  m.addNative({slug: 'unrelated-article', title: 'Unrelated article'});
  const linked = m.addNative({marker: await token('posts')});
  const original = await m.scan();
  assert.equal(original.records[0].skip, true);
  linked.blog.id = blogs[1].id;
  const moved = await m.scan(blogs[0].handle);
  assert.match(moved.records[0].issue, /content match uncertain/i);
  assert.deepEqual((await m.execute(moved)).map(row => row.status), ['review']);
  assert.deepEqual(m.globalArticlePages.slice(-2), [null, '1']);
  assert.deepEqual(m.writes, []);
});

test('an unrelated unmarked article in another blog does not prevent a tagged draft', async () => {
  const m = fixture('posts');
  m.addNative({blog: blogs[1]});
  const preview = await m.scan();
  assert.equal(preview.records[0].issue, undefined);
  assert.deepEqual(await m.execute(preview), [{position: 1, status: 'created', id: gid('Article', 2)}]);
  assert.equal(m.records[1].blog.id, blogs[0].id);
  assert.deepEqual(m.writes[0].input.metafields, [appField(await token('posts'))]);
  const replay = await m.scan();
  assert.equal(replay.records[0].skip, true);
  assert.equal(m.writes.length, 1);
});

test('duplicated or conflicting WordPress markers are held even when content matches', async t => {
  await t.test('duplicate marker', async () => {
    const m = fixture();
    const marker = await token('pages');
    m.addNative({marker});
    m.addNative({marker, slug: 'another-guide', title: 'Another guide'});
    const preview = await m.scan();
    assert.match(preview.records[0].issue, /content match uncertain/i);
    assert.deepEqual((await m.execute(preview)).map(row => row.status), ['review']);
    assert.deepEqual(m.writes, []);
  });
  await t.test('exact handle owned by a different source', async () => {
    const m = fixture();
    m.addNative({marker: await token('pages', 99)});
    const preview = await m.scan();
    assert.match(preview.records[0].issue, /content match uncertain/i);
    assert.deepEqual((await m.execute(preview)).map(row => row.status), ['review']);
    assert.deepEqual(m.writes, []);
  });
});

test('legacy unmarked content with an overlapping label stays in review', async () => {
  const m = fixture();
  const legacy = m.addNative({slug: 'legacy-guide', title: '  Original guide  '});
  const plan = await m.scan();
  assert.match(plan.records[0].issue, /content match uncertain/i);
  assert.deepEqual((await m.execute(plan)).map(row => row.status), ['review']);
  assert.equal(legacy.metafield, null);
  assert.deepEqual(m.writes, []);
});

test('an unchanged exact legacy page is skipped without claiming its source identity', async () => {
  const m = fixture();
  const legacy = m.addNative();
  const plan = await m.scan();
  assert.equal(plan.records[0].skip, true);
  assert.deepEqual(await m.execute(plan), [{position: 1, status: 'skipped'}]);
  assert.equal(legacy.metafield, null);
  assert.deepEqual(m.writes, []);
});
