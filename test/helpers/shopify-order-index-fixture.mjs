import assert from 'node:assert/strict';

const currentAppInstallation = {
 id:'gid://shopify/AppInstallation/1',
 accessScopes:['read_all_orders','write_orders'].map(handle=>({handle})),
};

export function shopifyOrderCursorPage(orders, {first, after}) {
 const cursor=index=>`shopify-test-cursor:${index}`;
 const offset=after===null?0:orders.findIndex((_,index)=>after===cursor(index+1))+1;
 assert.ok(after===null||offset>0,'Forward the native continuation cursor unchanged');
 const nodes=orders.slice(offset,offset+first);
 const end=offset+nodes.length;
 return {nodes,pageInfo:{hasNextPage:end<orders.length,endCursor:nodes.length?cursor(end):null}};
}

export function shopifyOrderIndexFixture(document, variables, shop, orders=[]) {
 const target={id:'gid://shopify/Shop/1',...shop};
 if(document.startsWith('query StoreCloneOrderIndexCount')){
  return {shop:target,currentAppInstallation,ordersCount:{count:orders.length,precision:'EXACT'}};
 }
 const markerPage=document.startsWith('query StoreCloneOrderMarkerPage');
 if(!markerPage&&!document.startsWith('query StoreCloneOrderIndexPage'))return;
 const {nodes,pageInfo}=shopifyOrderCursorPage(orders,variables);
 const projected=nodes.map(row=>{
  const fields={name:'#'+row.id.split('/').at(-1),sourceIdentifier:null,tags:[],...row};
  if(markerPage){
   const {id,updatedAt,name,sourceIdentifier,tags}=fields;
   return {id,updatedAt,name,sourceIdentifier,tags};
  }
  return {...fields,
   totalPriceSet:{presentmentMoney:row.totalPriceSet?.shopMoney,...row.totalPriceSet},
   currentTotalPriceSet:{presentmentMoney:row.currentTotalPriceSet?.shopMoney,...row.currentTotalPriceSet},
  };
 });
 return {shop:target,orders:{nodes:projected,pageInfo}};
}
