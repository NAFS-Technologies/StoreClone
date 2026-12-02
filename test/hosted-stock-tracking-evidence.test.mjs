import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'graphql';
import {readStockTrackingEvidence} from '../shopify-hosted/extensions/catalog-audit/src/stock-tracking-evidence.js';

const gid = (type,id) => `gid://shopify/${type}/${id}`;
const shop = {id:gid('Shop',5),myshopifyDomain:'inventory-audit.myshopify.com'};
const states = ['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'];
const quantities = counts => states.map(name => ({name,quantity:counts[name] ?? 0}));
const level = (item,id,{isActive=true,locationActive=true,counts={},location=id}={}) => ({
  id:gid('InventoryLevel',`${id}?inventory_item_id=${item}`),isActive,
  location:{id:gid('Location',location),isActive:locationActive},quantities:quantities(counts).reverse(),
});
const variant = (id,nodes=[],endCursor=null,hasNextPage=Boolean(endCursor)) => ({
  id:gid('ProductVariant',id),sku:`W${id}`,availableForSale:true,inventoryQuantity:null,inventoryPolicy:'DENY',
  selectedOptions:[{name:'Title',value:'Default Title'}],product:{id:gid('Product',id),handle:`product-${id}`,status:'ACTIVE',metafield:null},
  inventoryItem:{id:gid('InventoryItem',id),sku:`W${id}`,tracked:false,requiresShipping:true,trackedEditable:{locked:false},
    inventoryLevels:{nodes,pageInfo:{hasNextPage,endCursor}}},
});

function fixture(initial,continuations=new Map(),alter=data=>data) {
  const calls = [];
  const query = async (document,variables) => {
    const [operation] = parse(document).definitions;
    assert.equal(operation.operation,'query');
    assert.match(document,/inventoryLevels\(first:\$first,includeInactive:true,after:\$after\)/);
    assert.match(document,/metafield\(namespace:"\$app",key:"storeclone_source_identity"\)/);
    assert.match(document,/selectedOptions\{name value\}/);
    assert.match(document,/quantities\(names:\$names\)/);
    assert.equal(operation.name.value,'StoreCloneStockTrackingEvidence');
    assert.deepEqual(variables.names,states);
    assert.equal(variables.first,8);
    const {ids,after} = variables;
    calls.push({ids,after});
    const nodes = after ? [continuations.get(after) ?? null] : ids.map(id => initial.find(row => row.id === id) ?? null).reverse();
    return alter(structuredClone({shop,nodes}));
  };
  return {calls,read:(ids=initial.map(row=>row.id),options={}) => readStockTrackingEvidence(shop,ids,{query,...options})};
}

test('reads all eight states for untracked stock across active and inactive levels and sorts evidence',async()=>{
  const first = variant(1,[level(1,9,{isActive:false,locationActive:false,counts:{on_hand:6,quality_control:6}})],'page-two');
  first.product.metafield = {value:'["https://source.example","woo:10"]'};
  const second = variant(2);
  const continuation = variant(1,[level(1,3,{counts:{on_hand:0,available:-1,committed:1}})],'page-end',false);
  continuation.product.metafield = first.product.metafield;
  const {calls,read} = fixture([first,second],new Map([['page-two',continuation]]));
  const progress = [];
  const result = await read(undefined,{pass:'scan',onProgress:event=>progress.push(event)});
  assert.deepEqual([...result.keys()],[first.id,second.id]);
  const row = result.get(first.id);
  assert.deepEqual(row.product.metafield,first.product.metafield);
  assert.deepEqual(row.selectedOptions,first.selectedOptions);
  assert.equal(row.inventoryQuantity,null);
  assert.equal(row.inventoryItem.tracked,false);
  assert.deepEqual(row.inventoryItem.levels.map(entry=>[entry.location.id,entry.isActive,entry.location.isActive,entry.quantities]),[
    [gid('Location',3),true,true,quantities({available:-1,committed:1})],
    [gid('Location',9),false,false,quantities({on_hand:6,quality_control:6})],
  ]);
  assert.deepEqual(result.get(second.id).inventoryItem.levels,[]);
  assert.deepEqual(calls,[
    {ids:[first.id,second.id],after:null},
    {ids:[first.id],after:'page-two'},
  ]);
  assert.deepEqual(progress,[{phase:'shopify-stock-tracking',done:2,total:2,pass:'scan'}]);
});

test('batches exact GIDs and rejects duplicates or malformed scope before querying',async()=>{
  const rows = Array.from({length:9},(_,i)=>variant(i+1));
  const {calls,read} = fixture(rows);
  assert.equal((await read()).size,9);
  assert.deepEqual(calls.map(call=>call.ids.length),[8,1]);
  assert.equal((await read([])).size,0);
  await assert.rejects(read([rows[0].id,rows[0].id]),/incomplete inventory evidence/);
  await assert.rejects(read([gid('InventoryItem',1)]),/incomplete inventory evidence/);
  await assert.rejects(readStockTrackingEvidence({id:shop.id,myshopifyDomain:'example.org'},[rows[0].id]),/incomplete inventory evidence/);
  assert.equal(calls.length,2);
});

test('rejects holes in variant or level evidence and scope drift',async t=>{
  const row = variant(1,[level(1,1)]);
  const cases = [
    ['missing variant', data=>{data.nodes[0]=null;}],
    ['alternate variant', data=>{data.nodes[0].id=gid('ProductVariant',9);}],
    ['unknown tracking lock', data=>{delete data.nodes[0].inventoryItem.trackedEditable.locked;}],
    ['unknown source marker', data=>{delete data.nodes[0].product.metafield;}],
    ['incomplete quantity states', (_data,item)=>{item.inventoryLevels.nodes[0].quantities.pop();}],
    ['duplicate quantity state', (_data,item)=>{const list=item.inventoryLevels.nodes[0].quantities;list[0]=list[1];}],
    ['invalid held quantity', (_data,item)=>{item.inventoryLevels.nodes[0].quantities[0].quantity='0';}],
    ['wrong compound item id', (_data,item)=>{item.inventoryLevels.nodes[0].id=gid('InventoryLevel','1?inventory_item_id=99');}],
    ['unknown level activation', (_data,item)=>{delete item.inventoryLevels.nodes[0].isActive;}],
    ['duplicate location', (_data,item)=>{item.inventoryLevels.nodes.push(level(1,2,{location:1}));}],
    ['next page without cursor', (_data,item)=>{item.inventoryLevels.pageInfo.hasNextPage=true;}],
    ['missing page metadata', (_data,item)=>{delete item.inventoryLevels.pageInfo;}],
    ['wrong store', data=>{data.shop.id=gid('Shop',9);},/destination changed/],
  ];
  for (const [label,edit,message=/incomplete inventory evidence/] of cases) await t.test(label,async()=>{
    const {calls,read} = fixture([row],undefined,data=>{
      edit(data,data.nodes[0].inventoryItem);
      return data;
    });
    await assert.rejects(read(),message);
    assert.equal(calls.length,1);
  });
});

test('rejects continuation state drift, repeated cursors and a vanished next page',async t=>{
  const first = variant(1,[level(1,1)],'next');
  const cases = [
    ['owner', next=>{next.product.id=gid('Product',9);}],
    ['options', next=>{next.selectedOptions[0].value='Other';}],
    ['marker', next=>{next.product.metafield={value:'other'};}],
    ['tracking', next=>{next.inventoryItem.tracked=true;}],
    ['native availability', next=>{next.availableForSale=false;}],
    ['lock', next=>{next.inventoryItem.trackedEditable.locked=true;}],
    ['cursor repeated', next=>{next.inventoryItem.inventoryLevels.pageInfo.endCursor='next';},/incomplete inventory evidence/],
    ['repeated level', next=>{next.inventoryItem.inventoryLevels.nodes=[level(1,1)];},/incomplete inventory evidence/],
    ['empty next page', next=>{next.inventoryItem.inventoryLevels.nodes=[];},/incomplete inventory evidence/],
  ];
  for (const [label,edit,message=/evidence changed/] of cases) await t.test(label,async()=>{
    const next = variant(1,[level(1,2)]);
    edit(next);
    const {calls,read} = fixture([first],new Map([['next',next]]));
    await assert.rejects(read(),message);
    assert.equal(calls.length,2);
  });
  const {calls,read} = fixture([first],undefined,data=>{stopped=true;return data;});
  let stopped = false;
  await assert.rejects(read(undefined,{stop:()=>stopped}),/audit stopped/);
  assert.equal(calls.length,1);
});
