import test from 'node:test';
import assert from 'node:assert/strict';
import {csvCatalog,parseCSV,exportSnapshot,restoreSnapshot,snapshotDiff} from '../src/catalog-io.mjs';
import {normalizeBulkRules,bulkProduct} from '../src/bulk-rules.mjs';
import {readiness,mappingSuggestions} from '../src/health.mjs';
import {createPlan} from '../src/planner.mjs';
import {openDb,jobs} from '../src/db.mjs';
import {dashboard} from '../src/dashboard.mjs';
const fixture='Handle,Title,Vendor,Type,Tags,Option1 Name,Option1 Value,Variant SKU,Variant Price,Image Src,Collection\r\nshirt,Shirt,Supplier,Clothing,"summer, cotton",Size,M,S-M,20.00,https://cdn.shopify.com/shirt.jpg,New arrivals\r\nshirt,,,,,Size,L,S-L,22.00,,New arrivals\r\nshirt,,,,,,,,,https://cdn.shopify.com/shirt2.jpg,\r\n';
const base={products:'all',collections:[],assets:[],menus:[],fields:['vendor','type','variants','tags'],variantFields:['price','sku'],mode:'merge',rights:true,currencyConfirmed:true,pricePct:0};
test('quoted CSV fields and multi-variant catalog with extra image-only rows',()=>{
  assert.equal(parseCSV('Handle,Title\nx,"A ""quoted""\nname"')[0].title,'A "quoted"\nname');
  const s=csvCatalog(fixture,'Supplier A');
  assert.equal(s.products.length,1);assert.equal(s.products[0].variants.length,2);assert.equal(s.products[0].images.length,2);assert.deepEqual(s.products[0].tags,['summer','cotton']);
  assert.deepEqual(s.collections[0].members,['csv:shirt']);assert.equal(s.products[0].incomplete,false);
  assert.equal(s.source,csvCatalog(fixture,'supplier a').source);
  assert.throws(()=>parseCSV('Handle,Title\nx,"bad'),/Unclosed/);
  assert.throws(()=>parseCSV('Handle,Handle\nx,y'),/duplicate/);
});
test('invalid rows are flagged; private URLs and unsupported inventory never enter file imports',()=>{
  const s=csvCatalog('Handle,Title,Variant Price,Image Src\nbad,Bad,-10,https://127.0.0.1/x','Supplier');
  assert.equal(s.products[0].incomplete,true);assert.equal(s.products[0].images.length,0);
  assert.throws(()=>createPlan(s,{...base,fields:['inventory','variants']},{currency:'USD',products:[],collections:[],locations:[]}),/File sources/);
});
test('signed backup strips private inventory and cannot cross tenant or bypass source revocation',()=>{
  const s=csvCatalog(fixture,'Supplier');s.products[0].metafields=[{value:'secret'}];s.products[0].variants[0].inventory=[{quantity:99}];s.products[0].variants[0].cost='12';s.products[0].variants[0].tracked=true;
  const key=Buffer.alloc(32,7),job={data:{sourceShop:'source'},result:s},file=exportSnapshot(job,'dest',key);
  const restored=restoreSnapshot(JSON.stringify(file),'dest',key,()=>true);
  assert.equal(restored.sourceShop,'source');assert.equal(restored.catalog.platform,'backup');assert.equal(restored.catalog.products[0].metafields,undefined);assert.equal(restored.catalog.products[0].variants[0].inventory,undefined);assert.equal(restored.catalog.products[0].variants[0].cost,undefined);
  assert.throws(()=>restoreSnapshot(JSON.stringify(file),'other',key,()=>true),/another/);
  assert.throws(()=>restoreSnapshot(JSON.stringify(file),'dest',key,()=>false),/revoked/);
  assert.throws(()=>restoreSnapshot(JSON.stringify({...file,payload:file.payload+'A'}),'dest',key,()=>true),/signature/);
});
test('snapshot compare is source scoped and reports removals without performing writes',()=>{
  const a=csvCatalog(fixture,'Supplier'),b=structuredClone(a);b.products[0].vendor='New brand';b.products.push({...b.products[0],id:'csv:other'});
  assert.deepEqual(snapshotDiff(a,b).counts,{added:1,changed:1,removed:0,unchanged:0});
  assert.deepEqual(snapshotDiff(b,a).counts,{added:0,changed:1,removed:1,unchanged:0});
  assert.throws(()=>snapshotDiff(a,{...b,source:'different'}),/same source/);
});
test('bulk rules match original source group and cannot bypass selected field permissions',()=>{
  const scan=csvCatalog(fixture,'Supplier');
  const raw={...base,bulkRules:[{scope:'vendor',match:'Supplier',vendor:'New brand',addTags:['sale'],removeTags:['cotton'],pricePct:10}]};
  const dest={currency:'USD',products:[],collections:[],locations:[]};
  const plan=createPlan(scan,raw,dest);
  assert.equal(plan.operations[0].input.vendor,'New brand');assert.deepEqual(plan.operations[0].input.tags,['summer','sale']);assert.equal(plan.operations[0].input.variants[0].price,'22.00');
  const narrow=createPlan(scan,{...raw,fields:['variants']},dest);assert.equal(narrow.operations[0].input.vendor,undefined);
  const excluded=bulkProduct(scan.products[0],{pricePct:0,bulkRules:normalizeBulkRules([{scope:'vendor',match:'Supplier',exclude:true}])});assert.equal(excluded.excluded,true);
  assert.throws(()=>normalizeBulkRules([{scope:'all',pricePct:10001}]),/Invalid/);
});
test('readiness distinguishes blocking mappings and missing images, suggests only unique location names',()=>{
  const s=csvCatalog(fixture,'Supplier');s.platform='shopify';s.currency='USD';
  s.products[0].variants[0].tracked=true;s.products[0].variants[0].inventory=[{location:'source-location',name:'Warehouse',quantity:3}];
  const config={...base,fields:['variants','inventory','images']},dest={currency:'USD',products:[],collections:[],locations:[{id:'dest-location',name:'Warehouse'}]};
  assert.equal(readiness(s,config,dest).blocking,1);
  assert.deepEqual(mappingSuggestions(s,dest,config),[{kind:'locationMap',source:'source-location',sourceLabel:'Warehouse',destination:'dest-location'}]);
  assert.equal(readiness(s,{...config,locationMap:{'source-location':'dest-location'}},dest).blocking,0);
  assert.equal(mappingSuggestions(s,{...dest,locations:[...dest.locations,{id:'other',name:'warehouse'}]},config).length,0);
});
test('dashboard metrics are based on tenant-scoped ledger data',()=>{
  const db=openDb(':memory:'),store=jobs(db),a=store.create('one','import',{}),b=store.create('two','import',{});
  for(const id of [a,b])db.prepare("INSERT INTO job_steps VALUES(?,0,'done',?)").run(id,JSON.stringify({kind:'product',status:'verified',action:'create'}));
  store.set(store.get('one',a),'complete',{});store.set(store.get('two',b),'complete',{});
  const out=dashboard(db,'one');assert.equal(out.totals.verifiedProducts,1);assert.equal(out.imports.complete,1);assert.equal(out.activity[0].n,1);assert.equal(dashboard(db,'empty').totals.verifiedProducts,0);
  db.close();
});
