import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readRoute,migrationPath,selectCatalog,filterResources,pageRows,changeSelection,persistMigration,migrationSummary,normalizeHistory,readHistory} from '../shopify-hosted/extensions/app-home/src/workspace.js';
const p={platform:'woocommerce',origin:'https://source.example.com',target:{domain:'destination.myshopify.com',currency:'USD'},sourceProductCount:3,products:[
 {handle:'new',title:'New dress',input:{title:'New dress',status:'DRAFT',vendor:'Brand',tags:['new'],descriptionHtml:'<p>Test</p>',files:[{originalSource:'https://cdn.shopify.com/test.jpg'}],variants:[{price:'10',file:{originalSource:'https://cdn.shopify.com/test.jpg'},inventoryItem:{sku:'D1'}}]}},
 {handle:'existing',title:'Existing',existingId:'gid://shopify/Product/1'},
 {handle:'issue',title:'Unsupported',issue:'Not supported'}
],collections:[{handle:'all',title:'All',input:{title:'All',image:{src:'https://cdn.shopify.com/test.jpg'}},handles:['new','existing','issue']}],warnings:[]};
test('hosted resource routes decode safely and reject unsupported routes',()=>{
 assert.deepEqual(readRoute('/'),{page:'index'});
 assert.deepEqual(readRoute('/migrations/new/options'),{page:'options'});
 assert.deepEqual(readRoute(migrationPath('abc-123','products/'+encodeURIComponent('dress/1'))),{page:'products',id:'abc-123',handle:'dress/1'});
 assert.equal(readRoute('/migrations/abc/review/anything').page,'notfound');
 assert.equal(readRoute('/migrations/abc/products/%FF').page,'notfound');
});
test('selection spans filtered results and strips optional fields without mutating the plan',()=>{
 const excluded=changeSelection(new Set(),filterResources(p.products,'existing'),false);
 const plan=selectCatalog(p,excluded,new Set(),{images:false,vendor:false,description:false});
 assert.equal(plan.products.length,2);assert.deepEqual(plan.collections[0].handles,['new']);
 assert.equal(plan.products[0].input.files,undefined);assert.equal(plan.products[0].input.variants[0].file,undefined);assert.equal(plan.products[0].input.vendor,undefined);assert.equal(plan.collections[0].input.image,undefined);
 assert.equal(plan.products[0].input.status,'DRAFT');assert.ok(p.products[0].input.files);
 assert.equal(selectCatalog(p,new Set(),new Set(['all'])).collections.length,0);
 assert.equal(pageRows(p.products,99,2).index,1);
 assert.equal(filterResources(p.products,'D1').length,1);assert.equal(filterResources(p.products,'','review').length,1);
});
test('hosted history uses one stable record per migration and interrupted sessions never become resumable',async()=>{
 const storage=new Map(),id='migration-1';
 await persistMigration(storage,migrationSummary(p,id,'draft',[],1));
 await persistMigration(storage,migrationSummary(p,id,'running',[{status:'created'}],2));
 const rows=await readHistory(storage,p.target.domain);
 assert.equal(rows.length,1);assert.equal(rows[0].processed,1);assert.equal(normalizeHistory(rows)[0].state,'interrupted');assert.equal(normalizeHistory(rows,id)[0].state,'running');
 assert.equal(JSON.stringify(rows).includes('originalSource'),false);assert.deepEqual(await readHistory(storage,'other.myshopify.com'),[]);
});
test('hosted pages use Shopify shell navigation and native tables, page actions, modal confirmation and utility APIs',()=>{
 const app=readFileSync(new URL('../shopify-hosted/extensions/app-home/src/AppHome.jsx',import.meta.url),'utf8');
 const pages=readFileSync(new URL('../shopify-hosted/extensions/app-home/src/pages.jsx',import.meta.url),'utf8');
 assert.match(app,/<s-app-nav><s-link href="\/migrations"/);assert.match(app,/window\.history\[/);assert.match(app,/resourcePicker/);assert.match(app,/loading\?\./);assert.match(app,/toast\?\.show/);
 assert.match(pages,/<s-table paginate=/);assert.match(pages,/slot="breadcrumb-actions"/);assert.match(pages,/<s-modal id="confirm-import"/);assert.doesNotMatch(pages,/<(?:div|table|button|input|select|style)\b/);assert.doesNotMatch(app,/screen==='migration'/);
});
