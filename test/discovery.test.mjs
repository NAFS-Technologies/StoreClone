import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverPublic,normalizePublic} from '../src/discovery.mjs';
const product={id:1,title:'Dress',handle:'dress',body_html:'<p>Dress</p>',vendor:'Aura',product_type:'Fashion',tags:['new'],options:[{name:'Size',values:['S','M']}],images:[{id:1,src:'https://cdn.shopify.com/s/files/dress.jpg'}],variants:[{id:11,option1:'S',sku:'S',price:'20.00',available:true},{id:12,option1:'M',sku:'M',price:'22.00',available:false}]};
test('normalizes product/variants without inventing inventory',()=>{
  const p=normalizePublic(product,'https://demo.example.com');
  assert.equal(p.id,'1');assert.equal(p.vendor,'Aura');assert.equal(p.variants[0].price,'20.00');assert.equal(p.variants[1].optionValues[0].name,'M');assert.equal(p.variants[0].inventory,undefined);
});
test('public scan with collection membership and optional homepage media',async()=>{
  const get=async u=>{
    if(u.includes('/collections.json'))return JSON.stringify({collections:[{id:5,title:'Dresses',handle:'dresses'}]});
    if(u.includes('/products.json'))return JSON.stringify({products:[product]});
    if(u.endsWith('/'))return '<main><div class="banner"><h2>New</h2><img src="https://cdn.shopify.com/s/files/banner.jpg" alt="Banner"></div></main>';
    throw Error('Unexpected URL');
  };
  const s=await discoverPublic('https://demo.example.com/',{media:true,get});
  assert.equal(s.products.length,1);assert.deepEqual(s.collections[0].members,['1']);assert.equal(s.assets[0].heading,'New');assert.equal(s.currency,null);
});
