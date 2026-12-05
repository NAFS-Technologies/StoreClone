import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const script = fileURLToPath(new URL('../scripts/reconcile-snapshot-orders.mjs', import.meta.url));
const source = 'https://source.example.com/shop';
const destination = 'destination.myshopify.com';
const snapshot = 'b'.repeat(64);
const header = 'shopify_domain,snapshot_sha256,shopify_orders,evidence_rows,evidence_sha256,record_type,evidence_key,shopify_order_id';
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const marker = (id) => 'scwoo-' + hash([source, 'orders', id]).slice(0, 48);
const owner = 'gid://shopify/Order/200';
const recordedOrder = (id, fields = {}) => ({
  id, number: String(id), date_created_gmt: '2020-01-02T01:00:00.123Z', total: '78.99', currency: 'BDT', ...fields,
});

function evidenceHash(rows) {
  const evidence = rows.filter(([type]) => type !== 'snapshot').map(([type, key = '', order = '']) => [type, key, order]);
  evidence.sort((left, right) => {
    const a = left.join('\0');
    const b = right.join('\0');
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return hash(evidence);
}

function part(rows, {fingerprint = snapshot, shop = destination, count = 5,
  evidence = rows.filter(([type]) => type !== 'snapshot').length, digest = evidenceHash(rows)} = {}) {
  return [header, ...rows.map(([type, key = '', order = '']) =>
    [shop, fingerprint, String(count), String(evidence), digest, type, key, order].map(value => '"' + value + '"').join(',')), ''].join('\r\n');
}

function run(t, sourceRows, parts, args = [source, destination]) {
  const folder = mkdtempSync(join(tmpdir(), 'storeclone-order-join-'));
  t.after(() => rmSync(folder, {recursive: true, force: true}));
  const woo = join(folder, 'woo.jsonl');
  writeFileSync(woo, sourceRows.map(row => JSON.stringify(row)).join('\n'));
  const paths = parts.map((csv, index) => {
    const path = join(folder, `part-${index + 1}.csv`);
    writeFileSync(path, csv);
    return path;
  });
  return spawnSync(process.execPath, [script, ...args, woo, ...paths], {encoding: 'utf8'});
}

test('joins sourced markers and only uses legacy numbers and amounts as review guards', t => {
  const first = [['snapshot'], ['marker', marker(2000), owner], ['marker_conflict', marker(2001)],
    ['legacy_number', hash(['legacy_number', '73'])]];
  const second = [['legacy_number', hash(['legacy_number', '2003'])],
    ['legacy_number', hash(['legacy_number', '2000'])],
    ['legacy_day_amount', hash(['legacy_day_amount', '2020-01-02:BDT:12.3'])]];
  const metadata = {evidence: 6, digest: evidenceHash([...first, ...second])};
  const result = run(t, [recordedOrder(2000), recordedOrder(2001), {id: 2002, number: ' #WOO-00073 '},
    {id: 2003}, recordedOrder(2004, {number: null, total: '00012.300'}), recordedOrder(2005),
  ], [part(second, metadata), '\uFEFF' + part(first, metadata)]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(JSON.parse), [
    {source_order_id: 2000, status: 'exact_source_identity', shopify_order_id: owner},
    {source_order_id: 2001, status: 'review_marker_conflict'},
    {source_order_id: 2002, status: 'review_legacy_guard'},
    {source_order_id: 2003, status: 'review_legacy_guard'},
    {source_order_id: 2004, status: 'review_legacy_guard'},
    {source_order_id: 2005, status: 'no_identity_evidence'},
  ]);
  assert.deepEqual(JSON.parse(result.stderr), {
    shopify_domain: destination, snapshot_sha256: snapshot, evidence_sha256: metadata.digest, shopify_orders: 5, source_orders: 6,
    counts: {exact_source_identity: 1, review_marker_conflict: 1, review_incomplete_source_evidence: 0,
      review_legacy_guard: 3, no_identity_evidence: 1},
  });
  assert.doesNotMatch(result.stdout, /78\.99|woo-00073|2020-01-02|BDT/i);
});

test('treats an empty verified destination as no identity evidence', t => {
  const result = run(t, [recordedOrder(2000)], [part([['snapshot']], {count: 0, evidence: 0})]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {source_order_id: 2000, status: 'no_identity_evidence'});
});

test('retains ambiguous or incomplete WooCommerce records without invalidating the snapshot', t => {
  const matches = part([['snapshot'], ['marker', marker(2000), owner], ['marker_conflict', marker(2001)]], {evidence: 2});
  const result = run(t, [{id: 2000}, {id: 2001}, {id: 2002},
    recordedOrder(2003, {date_created_gmt: '2020-02-30T00:00:00Z'}),
    recordedOrder(2004, {date_created_gmt: '2020-01-02T00:00:00+01:00'}),
    recordedOrder(2005, {total: 78.99}),
    recordedOrder(2006, {number: undefined}),
    recordedOrder(2007, {number: null}),
  ], [matches]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(JSON.parse), [
    {source_order_id: 2000, status: 'exact_source_identity', shopify_order_id: owner},
    {source_order_id: 2001, status: 'review_marker_conflict'},
    ...[2002, 2003, 2004, 2005, 2006, 2007].map(id => ({source_order_id: id, status: 'review_incomplete_source_evidence'})),
  ]);
  assert.equal(JSON.parse(result.stderr).counts.review_incomplete_source_evidence, 6);
});

test('withholds output for incomplete, mixed, or contradictory Shopify evidence', async t => {
  const initial = [['snapshot'], ['marker', marker(2000), owner]];
  const extra = [['legacy_number', hash(['legacy_number', '2000'])]];
  const metadata = {evidence: 2, digest: evidenceHash([...initial, ...extra])};
  const base = part(initial, metadata);
  const cases = [
    ['missing CSV part', [base], /Incomplete Shopify evidence/],
    ['wrong Shopify destination', [part([['snapshot']], {shop: 'unrelated.myshopify.com', evidence: 0})], /Invalid Shopify evidence/],
    ['different census fingerprint', [base, part(extra, {...metadata, fingerprint: 'c'.repeat(64)})], /Mixed Shopify snapshot metadata/],
    ['different evidence checksum', [base, part(extra, {...metadata, digest: 'c'.repeat(64)})], /Mixed Shopify snapshot metadata/],
    ['duplicate metadata row', [base, part([['snapshot'], ...extra], metadata)], /Duplicate Shopify snapshot/],
    ['marker with conflicting status', [base, part([['marker_conflict', marker(2000)]], metadata)], /Duplicate Shopify order marker/],
    ['owner shared across markers', [base, part([['marker', marker(2001), owner]], metadata)], /Duplicate Shopify order owner/],
    ['non-hashed legacy evidence', [base, part([['legacy_number', '2001']], metadata)], /Invalid Shopify evidence/],
    ['substituted valid legacy digest', [base, part([['legacy_number', hash(['legacy_number', '2001'])]], metadata)], /Shopify evidence checksum/],
    ['substituted valid Shopify owner', [part([['snapshot'], ['marker', marker(2000), 'gid://shopify/Order/201']], metadata),
      part(extra, metadata)], /Shopify evidence checksum/],
  ];
  for (const [label, parts, reason] of cases) await t.test(label, testContext => {
    const result = run(testContext, [recordedOrder(2000)], parts);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
  });
});

test('validates all WooCommerce rows before reporting any matches', async t => {
  const matches = part([['snapshot'], ['marker', marker(2000), owner]], {evidence: 1});
  const cases = [
    ['duplicate ID', recordedOrder(2000), /Duplicate WooCommerce order ID/],
    ['invalid ID', recordedOrder('2001'), /Invalid WooCommerce order/],
    ['invalid structure', null, /Invalid WooCommerce order/],
    ['unprojected private fields', recordedOrder(2001, {email: 'fixture@example.com'}), /Invalid WooCommerce order/],
  ];
  for (const [label, invalid, reason] of cases) await t.test(label, testContext => {
    const result = run(testContext, [recordedOrder(2000), invalid], [matches]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, reason);
    assert.doesNotMatch(result.stderr, /fixture@example\.com/);
  });
});
