import test from 'node:test';
import assert from 'node:assert/strict';
import {csvDownloadUrl} from '../shopify-hosted/extensions/app-home/src/workspace.js';
import {exportCsv,reviewExport} from '../shopify-hosted/extensions/app-home/src/history-normalize.js';

const decode=url=>decodeURIComponent(url.slice(url.indexOf(',')+1));
test('native CSV download preserves Bengali, quotes, line breaks and spreadsheet formula escaping',()=>{
 const csv=exportCsv([{name:'লাভিস্তা',review:'Great, "soft"\ntexture',formula:'=1+1'}]);
 const url=csvDownloadUrl(csv);
 assert.ok(url.startsWith('data:text/csv;charset=utf-8,'));
 assert.equal(decode(url),'\uFEFF'+csv);
 assert.ok(decode(url).includes("'=1+1"));
});
test('a review truncated within an emoji still produces a downloadable CSV',()=>{
 const review=reviewExport({rating:5,review:'a'.repeat(4999)+'😀',date_created_gmt:'2026-01-01T00:00:00',status:'approved'},'dress');
 const csv=exportCsv([review]);
 assert.doesNotThrow(()=>csvDownloadUrl(csv));
 assert.ok(decode(csvDownloadUrl(csv)).includes('�'));
});
