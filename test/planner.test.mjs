import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlan} from '../src/planner.mjs';
const p={id:'1',title:'Dress',handle:'dress',descriptionHtml:'<script>alert(1)</script><p>Nice</p>',vendor:'Aura',productType:'Fashion',tags:['new'],options:[{name:'Size',position:1,values:['S']}],images:[{id:'im',url:'https://cdn.shopify.com/a.jpg',alt:'Dress'}],variants:[{id:'v',sku:'A',price:'10',optionValues:[{optionName:'Size',name:'S'}]}]};
const scan={source:'https://source.example.com',currency:null,warnings:[],products:[p,{...p,id:'2',handle:'second',title:'Second',variants:[{...p.variants[0],sku:'B'}]}],collections:[{id:'c',title:'Dresses',handle:'dresses',members:['1','2']}],assets:[]};
const dest={products:[],collections:[],locations:[],currency:'USD'};
const rules={products:'all',collections:['c'],assets:[],fields:['description','vendor','tags','variants','images'],mode:'skip',rights:true,currencyConfirmed:true,pricePct:20,vendorMap:{Aura:'Mapped'}};
test('preview honors exclusions, currency, permission, and field mappings',()=>{
  const r=createPlan(scan,{...rules,excludedProducts:['2']},dest);
  assert.equal(r.operations.length,2);
  const op=r.operations[0];assert.equal(op.input.status,'DRAFT');assert.equal(op.input.vendor,'Mapped');assert.equal(op.input.variants[0].price,'12.00');assert.equal(op.input.descriptionHtml,'<p>Nice</p>');assert.deepEqual(r.operations[1].memberIds,['1']);
  assert.throws(()=>createPlan(scan,{...rules,rights:false},dest));
  assert.throws(()=>createPlan(scan,{...rules,currencyConfirmed:false},dest));
  assert.throws(()=>createPlan(scan,{...rules,fields:['variants','inventory']},dest),/authorized/);
});
test('merge retains destination tags and variant structure',()=>{
  const existing={id:'gid://shopify/Product/1',handle:'dress',updatedAt:'now',tags:['local'],variants:[{id:'gid://shopify/ProductVariant/1',sku:'A',optionValues:p.variants[0].optionValues}]};
  const r=createPlan(scan,{...rules,products:['1'],collections:[],mode:'merge'},{...dest,products:[existing]});
  const op=r.operations[0];assert.equal(op.action,'update');assert.deepEqual(op.input.tags,['local','new']);assert.equal(op.input.variants,undefined);assert.equal(op.input.files,undefined);assert.equal(op.variantUpdates[0].id,existing.variants[0].id);
});
test('ambiguous handle/SKU match never overwrites',()=>{
  const existing=[{id:'a',handle:'dress',variants:[]},{id:'b',handle:'different',variants:[{sku:'A'}]}];
  const result=createPlan(scan,{...rules,products:['1'],collections:[],mode:'merge'},{...dest,products:existing});assert.equal(result.operations.length,0);assert.equal(result.conflicts[0].sourceId,'1');assert.equal(result.conflicts[0].candidates.length,2);
});
test('a non-ASCII source handle gets a stable draft handle without replacing existing products',()=>{
  const source={...scan,products:[p,{...p,id:'2',handle:'shаhjahan-ƒcru'}]};
  const selection={...rules,collections:[]};
  const first=createPlan(source,selection,dest);
  assert.equal(first.operations[0].handle,p.handle);
  const fallback=first.operations[1].handle;
  assert.match(fallback,/^sh-hjahan-cru-[0-9a-f]{10}$/);
  assert.equal(first.operations[1].input.handle,fallback);
  assert.equal(createPlan(source,selection,dest).operations[1].handle,fallback);
  const withCollision={...dest,products:[{id:'existing',handle:fallback,variants:[]}]};
  const guarded=createPlan(source,selection,withCollision);
  assert.equal(guarded.operations.length,1);
  assert.equal(guarded.conflicts[0].reason,'Destination handle reserved');
});
test('authorized inventory location mapping required',()=>{
  const tracked={...p,variants:[{...p.variants[0],tracked:true,cost:'4.00',inventory:[{location:'source-location',quantity:7}]}]};
  const s={...scan,products:[tracked],currency:'USD'};
  const r={...rules,products:['1'],collections:[],fields:['variants','inventory','cost']};
  const d={...dest,locations:[{id:'gid://shopify/Location/1',name:'Main'}]};
  assert.throws(()=>createPlan(s,r,d),/Map each/);
  const plan=createPlan(s,{...r,locationMap:{'source-location':'gid://shopify/Location/1'}},d);
  assert.equal(plan.operations[0].input.variants[0].inventoryQuantities[0].quantity,7);
});
