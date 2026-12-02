const currentAppInstallation = {
 id:'gid://shopify/AppInstallation/1',
 accessScopes:['read_all_orders','write_orders'].map(handle=>({handle})),
};

export function shopifyOrderIndexFixture(document, variables, shop, orders=[]) {
 const target={id:'gid://shopify/Shop/1',...shop};
 if(document.startsWith('query StoreCloneOrderIndexCount')){
  return {shop:target,currentAppInstallation,ordersCount:{count:orders.length,precision:'EXACT'}};
 }
 const markerPage=document.startsWith('query StoreCloneOrderMarkerPage');
 if(!markerPage&&!document.startsWith('query StoreCloneOrderIndexPage'))return;
 const after=BigInt(variables.filter?.replace('id:>','')||'0');
 const eligible=orders.filter(row=>BigInt(row.id.split('/').at(-1))>after);
 const nodes=eligible.slice(0,variables.first).map(row=>{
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
 return {shop:target,orders:{nodes,pageInfo:{hasNextPage:eligible.length>nodes.length}}};
}
