import test from 'node:test';
import assert from 'node:assert/strict';
import {wooConnection,discoverWoo,normalizeWoo,wooDemoRules,wooClient} from '../src/woocommerce.mjs';
import {safeGet} from '../src/security.mjs';
import {createPlan} from '../src/planner.mjs';

const conn=wooConnection({url:'https://example.com/wp/',consumerKey:'ck_'+'a'.repeat(40),consumerSecret:'cs_'+'b'.repeat(40)});
const simple={id:1,type:'simple',name:'Cleanser',slug:'cleanser',description:'<p>Face wash</p>',price:'80',regular_price:'100',sku:'CL',global_unique_id:'1234567890123',manage_stock:true,stock_quantity:12,stock_status:'instock',categories:[{id:2,name:'Skin'}],brands:[{id:3,name:'Brand',slug:'brand'}],tags:[{name:'Face'}],images:[{id:5,src:'https://example.com/a.jpg'}],virtual:false,weight:'0.2'};
const parent={...simple,id:10,type:'variable',name:'Shades',slug:'shades',manage_stock:false,variations:[11,12],attributes:[{id:9,name:'Shade',variation:true}]};
const variants=[{id:11,price:'100',regular_price:'100',attributes:[{id:9,option:'Red'}],manage_stock:true,stock_quantity:3,image:{id:6,src:'https://example.com/red.jpg'}},{id:12,price:'120',regular_price:'120',attributes:[{id:9,option:'Pink'}],manage_stock:true,stock_quantity:4}];
test('validates canonical store URLs and API key format',()=>{
  assert.equal(conn.url,'https://example.com/wp');
  assert.throws(()=>wooConnection({url:'http://example.com',consumerKey:conn.key,consumerSecret:conn.secret}));
  assert.throws(()=>wooConnection({url:'https://example.com/?x=y',consumerKey:conn.key,consumerSecret:conn.secret}));
  assert.throws(()=>wooConnection({url:'https://example.com',consumerKey:'x',consumerSecret:conn.secret}));
});
test('authenticated HTTP client does not follow redirects or expose raw errors',async()=>{
  await assert.rejects(safeGet('https://example.com',{authorization:'Basic YTpi'}),/must not follow redirects/);
  const request=wooClient(conn,{get:async(url,opts)=>{assert.equal(new URL(url).origin,'https://example.com');assert.equal(new URL(url).searchParams.has('consumer_key'),false);assert.equal(opts.redirects,0);assert.match(opts.authorization,/^Basic /);throw Error('secret '+conn.secret)}});
  await assert.rejects(request('products'),e=>!e.message.includes(conn.secret)&&/WooCommerce API request failed/.test(e.message));
});
test('maps WooCommerce catalog, sale prices, stock, brands and variations',async()=>{
  const scan=await discoverWoo(conn,{get:async(url,opts)=>{
    assert.equal(opts.redirects,0);
    const path=new URL(url).pathname;
    if(path.endsWith('/woocommerce_currency'))return JSON.stringify({value:'BDT'});
    if(path.endsWith('/woocommerce_weight_unit'))return JSON.stringify({value:'kg'});
    if(path.endsWith('/products/categories'))return JSON.stringify([{id:2,name:'Skin',slug:'skin'}]);
    if(path.endsWith('/products/10/variations'))return JSON.stringify(variants);
    if(path.endsWith('/products'))return JSON.stringify([simple,parent]);
    throw Error('Unexpected endpoint '+path);
  }});
  assert.equal(scan.platform,'woocommerce');assert.equal(scan.currency,'BDT');
  const p=scan.products[0];assert.equal(p.vendor,'Brand');assert.equal(p.variants[0].price,'80');assert.equal(p.variants[0].compareAtPrice,'100');assert.equal(p.variants[0].inventory[0].quantity,12);assert.equal(p.variants[0].shipping.measurement.weight.unit,'KILOGRAMS');
  assert.deepEqual(scan.products[1].options[0].values,['Red','Pink']);assert.equal(scan.products[1].images.length,2);
  assert.deepEqual(scan.collections.map(c=>c.id),['woo:category:2','woo:brand:3']);
  assert.equal(JSON.stringify(scan).includes(conn.secret),false);
  const dest={currency:'BDT',products:[],collections:[],locations:[{id:'gid://shopify/Location/1',name:'Store'}]};
  const rules={rights:true,currencyConfirmed:true,fields:['variants','images','inventory','vendor'],products:'all',collections:'all',locationMap:{'woo:stock':'gid://shopify/Location/1'}};
  const plan=createPlan(scan,rules,dest);
  assert.equal(plan.operations.filter(o=>o.kind==='product').length,2);
  assert.equal(plan.operations[0].input.status,'DRAFT');
  assert.equal(plan.operations[0].input.variants[0].inventoryQuantities[0].quantity,12);
});
test('excludes ambiguous and unsupported variants instead of inventing stock or options',()=>{
  assert.equal(normalizeWoo({...simple,type:'external'},[],conn.url,'kg').incomplete,true);
  assert.equal(normalizeWoo(parent,[{...variants[0],attributes:[{id:9,option:''}]},variants[1]],conn.url,'kg').incomplete,true);
  assert.match(normalizeWoo({...parent,manage_stock:true},[{...variants[0],manage_stock:'parent'},variants[1]],conn.url,'kg').inventoryUnsupported,/Shared parent stock/);
  assert.equal(normalizeWoo({...simple,price:''},[],conn.url,'kg').incomplete,true);
});
test('demo is bounded, skips existing records and never includes collection or media operations',()=>{
  const scan={products:Array.from({length:30},(_,i)=>({id:String(i),incomplete:i===0}))};
  const rules=wooDemoRules(scan,{products:'all',excludedProducts:['1'],mode:'overwrite',collections:'all',assets:'all',menus:'all',recordRules:{'2':{mode:'overwrite'}}});
  assert.equal(rules.products.length,20);assert.equal(rules.products[0],'2');assert.equal(rules.mode,'skip');assert.deepEqual(rules.collections,[]);assert.deepEqual(rules.assets,[]);assert.deepEqual(rules.menus,[]);
});

test('WooCommerce pagination honors total pages and does not request a nonexistent page on an exact boundary',async()=>{
  let productRequests=0;
  const scan=await discoverWoo(conn,{get:async(url,opts)=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/woocommerce_currency'))return JSON.stringify({value:'BDT'});
    if(u.pathname.endsWith('/woocommerce_weight_unit'))return JSON.stringify({value:'kg'});
    if(u.pathname.endsWith('/products/categories'))return {body:'[]',totalPages:'0',total:'0'};
    if(u.pathname.endsWith('/products')){
      productRequests++;assert.equal(u.searchParams.get('page'),'1');assert.equal(opts.responseHeaders,true);
      return {body:JSON.stringify(Array.from({length:100},(_,i)=>({...simple,id:i+1,slug:'product-'+(i+1)}))),totalPages:'1',total:'100'};
    }
    throw Error('Unexpected endpoint');
  }});
  assert.equal(productRequests,1);assert.equal(scan.products.length,100);
});

