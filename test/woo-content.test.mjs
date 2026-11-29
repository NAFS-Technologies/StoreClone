import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWordPress,oldPath,portableWooMetadata} from '../src/woo-content.mjs';
test('public WordPress content is sanitized and unpublished',()=>{
 const item={status:'publish',slug:'about',title:{rendered:'About <b>us</b>'},content:{rendered:'<script>bad()</script><p>Hello</p>'},link:'https://example.com/about/'};
 const page=normalizeWordPress(item,'pages','https://example.com');assert.equal(page.input.title,'About us');assert.equal(page.input.isPublished,false);assert.equal(page.input.body,'<p>Hello</p>');assert.equal(page.path,'/about');
 assert.throws(()=>normalizeWordPress({...item,status:'private'},'pages','https://example.com'));
 assert.equal(normalizeWordPress(item,'posts','https://example.com','news').blogHandle,'news');
});
test('redirects allow safe same-source permalinks only',()=>{
 assert.equal(oldPath('https://example.com/product/one/','https://example.com'),'/product/one');
 for(const url of ['https://evil.example.com/a','https://example.com/cart','https://example.com/?p=123','https://example.com/'])assert.equal(oldPath(url,'https://example.com'),null);
});
test('SEO and cost metadata use an allowlist',()=>{
 const m=portableWooMetadata({short_description:'<b>Good</b>',meta_data:[{key:'_yoast_wpseo_title',value:'Product title'},{key:'_wc_cog_cost',value:'30.00'},{key:'private_token',value:'secret'}]});
 assert.equal(m.seo.title,'Product title');assert.equal(m.cost,'30.00');assert.equal(m.metafields[0].value,'Good');assert.equal(JSON.stringify(m).includes('secret'),false);
});
