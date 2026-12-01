import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogAuditFiles} from '../shopify-hosted/extensions/catalog-audit/src/catalog-audit-export.js';

test('catalog CSV carries product and variant fields across bounded parts', () => {
  const rows = [
    {record: 'product', source_product_id: 7, title_match: 'matched'},
    {record: 'variant', source_product_id: 7, option_match: 'different', source_issue: '=unsafe'},
    {record: 'variant', source_product_id: 7, option_match: 'matched'},
  ];
  const files = catalogAuditFiles(rows, 150);
  assert.deepEqual(files.map(file => file.rows), [2, 1]);
  assert.deepEqual(files.map(file => file.name), ['storeclone-catalog-audit-1.csv', 'storeclone-catalog-audit-2.csv']);
  for (const file of files) {
    assert.match(file.csv, /^record,source_product_id,title_match,option_match,source_issue\r\n/);
    assert.ok(Buffer.byteLength(file.csv) <= 150);
  }
  assert.match(files[0].csv, /"variant","7","","different","'=unsafe"/);
  assert.match(files[1].csv, /"variant","7","","matched",""/);
});
