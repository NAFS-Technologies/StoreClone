import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from 'cheerio';
const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('Shopify native App Bridge and Polaris 2 scripts load in documented order',()=>{
  const $=load(html);
  const scripts=$('script[src]').map((_,el)=>$(el).attr('src')).get();
  assert.deepEqual(scripts.slice(0,2),['https://cdn.shopify.com/shopifycloud/app-bridge.js','https://cdn.shopify.com/shopifycloud/polaris-2.js']);
  assert.ok($('s-app-nav s-link').length>=8);
  assert.ok($('s-page').length>=10);
  assert.ok($('s-table').length>=4);
  assert.ok($('s-modal').length>=5);
  assert.equal($('button,input,select,textarea,table,dialog').not('ui-save-bar button').length,0);assert.equal($('ui-save-bar button').length,2);
});
test('every static UI reference has a unique DOM ID and native actions',()=>{
  const $=load(html);const ids=$('[id]').map((_,el)=>$(el).attr('id')).get();
  assert.equal(new Set(ids).size,ids.length);
  for(const m of script.matchAll(/\$\('([a-z-]+)'\)/g))assert.ok(ids.includes(m[1])||(['f-inventory','f-cost','f-metafields'].includes(m[1])&&script.includes("{id:'f-'+k}")),'missing ID '+m[1]);
  assert.ok(script.includes("request('import',{previewId:id,confirm:true})"));
  assert.ok(script.includes("request('rollback',{importId,recordIds:ids,confirm:true})"));
  assert.ok(!script.includes('window.confirm('));
});
