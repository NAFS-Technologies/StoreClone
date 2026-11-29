import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb,jobs,purgeShop} from '../src/db.mjs';
import {assertScan,getDraft,saveDraft,listCatalogs,catalogGroups,groupMembers,catalogDetail,jobProgress} from '../src/workspace.mjs';
import {createPlan,normalizeRules} from '../src/planner.mjs';
import {retention} from '../src/jobs-durable.mjs';

const variant={id:'v',sku:'S1',barcode:'1234',price:'10.00',compareAtPrice:'15.00',optionValues:[{optionName:'Size',name:'M'}]};
const product={id:'p1',title:'Dress',handle:'dress',descriptionHtml:'<p>Dress</p><script>bad()</script>',vendor:'Brand',productType:'Fashion',category:'aa-1',categoryName:'Clothing',tags:['new'],options:[{name:'Size',position:1,values:['M']}],images:[{url:'https://cdn.shopify.com/a.jpg',alt:'Dress'},{url:'https://other.example.com/b.jpg'}],variants:[variant]};
const scan={source:'https://source.example.com',publicOrigin:'https://source.example.com',currency:'USD',warnings:[],products:[product,{...product,id:'p2',handle:'other',incomplete:true}],collections:[{id:'c1',handle:'dresses',title:'Dresses',members:['p1','p2']}],assets:[{id:'a',url:'https://cdn.shopify.com/a.jpg',group:'hero',device:'desktop'},{id:'b',url:'https://cdn.shopify.com/b.jpg',group:'hero',device:'mobile'}],menus:[]};
const global={rights:true,currencyConfirmed:true,products:'all',fields:['vendor','variants','tags'],variantFields:['price','sku'],mode:'merge',collections:[],assets:[]};
const dest={currency:'USD',products:[{id:'gid://shopify/Product/1',handle:'dress',title:'Current',updatedAt:'now',vendor:'Local',tags:['local'],variants:[{...variant,id:'dv',sku:'OTHER'}]},{id:'gid://shopify/Product/2',handle:'other-match',title:'Second',updatedAt:'now',tags:[],variants:[{...variant,id:'dv2'}]}],collections:[],locations:[]};
test('draft revisions are tenant scoped and never preserve permission confirmation',()=>{
  const db=openDb(':memory:'),store=jobs(db),shop='destination',source='source';
  db.prepare('INSERT INTO links VALUES(?,?)').run(shop,source);
  const linked=(d,s)=>!!db.prepare('SELECT 1 FROM links WHERE destination=? AND source=?').get(d,s);
  const id=store.create(shop,'scan',{sourceShop:source});store.set(store.get(shop,id),'complete',scan);
  const job=assertScan(store,shop,id,linked),d=saveDraft(db,shop,job,{...global,recordRules:{p1:{mode:'exclude'}}},0,100);
  assert.equal(d.revision,1);assert.equal(d.rules.rights,false);assert.equal(d.rules.currencyConfirmed,false);assert.equal(d.rules.recordRules.p1.mode,'exclude');
  assert.equal(getDraft(db,'other',id),null);assert.throws(()=>assertScan(store,'other',id,linked),/no longer/);
  assert.throws(()=>saveDraft(db,shop,job,global,0),/another session/);
  assert.equal(saveDraft(db,shop,job,global,1).revision,2);assert.equal(listCatalogs(db,shop,linked)[0].revision,2);
  db.prepare('UPDATE jobs SET updated=0 WHERE id=?').run(id);retention(db,31*86400000);assert.ok(store.get(shop,id));
  db.prepare('DELETE FROM links').run();assert.throws(()=>assertScan(store,shop,id,linked),/revoked/);assert.equal(listCatalogs(db,shop,linked).length,0);
  purgeShop(db,source);assert.equal(getDraft(db,shop,id),null);db.close();
});
test('catalog details use bounded safe preview data and grouping ignores incomplete products',()=>{
  const g=catalogGroups(scan);assert.equal(g.brands[0].products,2);assert.deepEqual(groupMembers(scan,'brands','Brand'),['p1']);
  const detail=catalogDetail(scan,'product','p1');assert.equal(detail.description,'Dress');assert.equal(detail.images[0].url,'https://cdn.shopify.com/a.jpg');assert.equal(detail.images[1].url,null);assert.equal(detail.variants[0].sku,'S1');
  assert.equal(catalogDetail(scan,'collection','c1').memberCount,2);assert.throws(()=>catalogDetail(scan,'product','missing'),/not found/);
});
test('ambiguous matches can be resolved by explicit destination while respecting selected fields',()=>{
  const base={...global,products:['p1']};
  const conflict=createPlan(scan,base,dest);assert.equal(conflict.operations.length,0);assert.equal(conflict.conflicts[0].candidates.length,2);
  const plan=createPlan(scan,{...base,recordRules:{p1:{mode:'merge',targetId:dest.products[0].id,fields:['variants'],variantFields:['price']}}},dest);
  assert.equal(plan.operations[0].targetId,dest.products[0].id);assert.deepEqual(plan.operations[0].variantUpdates,[{id:'dv',price:'10.00'}]);assert.deepEqual(plan.operations[0].input,{});
  assert.throws(()=>normalizeRules({...base,recordRules:{p1:{mode:'merge',fields:['inventory']}}}),/global fields/);
  assert.throws(()=>normalizeRules({...base,recordRules:{p1:{mode:'merge',variantFields:['barcode']}}}),/global fields/);
  const stale=createPlan(scan,{...base,recordRules:{p1:{mode:'merge',targetId:'gid://shopify/Product/999'}}},dest);
  assert.equal(stale.operations.length,0);assert.match(stale.conflicts[0].reason,/no longer available/);
});
test('media metadata and slide order do not replace the actual source image URL',()=>{
  const p=createPlan(scan,{...global,products:[],assets:['a','b'],assetRules:{a:{order:2,group:'spring',heading:'New',cta:'Shop',link:'/collections/dresses'},b:{order:1,device:'mobile'}}},{...dest,products:[]});
  assert.deepEqual(p.operations.map(x=>x.sourceId),['b','a']);assert.equal(p.operations[1].assetMetadata.heading,'New');assert.equal(p.operations[1].input.originalSource,scan.assets[0].url);assert.equal(p.operations[1].assetMetadata.order,2);
  assert.throws(()=>normalizeRules({...global,assetRules:{a:{order:0}}}),/order/);
});
test('job progress separates record checkpoints and record statuses',()=>{
  const p=jobProgress({kind:'import'},{operations:[{kind:'product'},{kind:'product'},{kind:'asset'}]},[{state:'done',record:{kind:'product',title:'A',status:'verified'}},{state:'started',record:null},{state:'done',record:{kind:'asset',title:'B',status:'review_required'}}]);
  assert.deepEqual(p.totals,{product:2,asset:1});assert.equal(p.processed,2);assert.deepEqual(p.statuses,{verified:1,review_required:1});
});
