import {pages,checked} from './shopify.mjs';
export async function destinationCatalog(api,shop){
  const products=await pages(async after=>(await api.gql(shop,'query Existing($after:String){products(first:50,after:$after){nodes{id handle title updatedAt tags} pageInfo{hasNextPage endCursor}}}',{after})).products);
  for(const p of products){
    p.variants=(await pages(async after=>(await api.gql(shop,'query Variants($id:ID!,$after:String){product(id:$id){variants(first:100,after:$after){nodes{id sku barcode selectedOptions{name value}} pageInfo{hasNextPage endCursor}}}}',{id:p.id,after})).product.variants,2048)).map(v=>({...v,optionValues:v.selectedOptions.map(o=>({optionName:o.name,name:o.value}))}));
  }
  const collections=(await pages(async after=>(await api.gql(shop,'query Collections($after:String){collections(first:100,after:$after){nodes{id handle ruleSet{appliedDisjunctively}} pageInfo{hasNextPage endCursor}}}',{after})).collections)).map(c=>({...c,automated:!!c.ruleSet}));
  const locations=await pages(async after=>(await api.gql(shop,'query Locations($after:String){locations(first:100,after:$after){nodes{id name} pageInfo{hasNextPage endCursor}}}',{after})).locations);
  const {shop:s}=await api.gql(shop,'query Currency{shop{currencyCode}}');
  return {products,collections,locations,currency:s.currencyCode};
}
const productSet='mutation Set($input:ProductSetInput!,$identifier:ProductSetIdentifiers){productSet(input:$input,identifier:$identifier,synchronous:true){product{id handle} userErrors{field message}}}';
const chunks=(list,size)=>Array.from({length:Math.ceil(list.length/size)},(_,i)=>list.slice(i*size,(i+1)*size));
export async function executePlan(api,shop,plan,{checkpoint=()=>{},mapping=()=>{},authorize=()=>{}}={}){
  const results=[],ids=new Map();
  for(const op of plan.operations){
    await authorize();
    let record={kind:op.kind,sourceId:op.sourceId,title:op.title,action:op.action};
    try{
      if(op.kind==='product'){
        if(op.action==='skip'){ids.set(op.sourceId,op.targetId);record={...record,status:'skipped',id:op.targetId}}
        else{
          let id=op.targetId;
          if(op.action==='update'){
            const {product}=await api.gql(shop,'query Check($id:ID!){product(id:$id){id updatedAt}}',{id});
            if(!product||product.updatedAt!==op.expected)throw Error('Destination changed since preview; create a new preview');
          }else{
            const {productByIdentifier}=await api.gql(shop,'query Handle($identifier:ProductIdentifierInput!){productByIdentifier(identifier:$identifier){id}}',{identifier:{handle:op.handle}});
            if(productByIdentifier)throw Error('Destination handle appeared after preview; create a new preview');
          }
          if(op.action==='create'||Object.keys(op.input).length){
            const result=checked(await api.gql(shop,productSet,{input:op.input,identifier:id?{id}:null}),'productSet');
            id=result.product.id;
            record.id=id;
          }
          for(const variants of chunks(op.variantUpdates||[],100)){
            checked(await api.gql(shop,'mutation Variants($productId:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$productId,variants:$variants,allowPartialUpdates:false){product{id} userErrors{field message}}}',{productId:id,variants}),'productVariantsBulkUpdate');
          }
          ids.set(op.sourceId,id);mapping(plan.source,op.sourceId,id);
          record={...record,status:'submitted',id};
        }
      }else if(op.kind==='collection'){
        let id=op.targetId;
        if(!id){
          const {collectionByIdentifier}=await api.gql(shop,'query CollectionHandle($identifier:CollectionIdentifierInput!){collectionByIdentifier(identifier:$identifier){id}}',{identifier:{handle:op.handle}});
          if(collectionByIdentifier)throw Error('Collection appeared after preview; create a new preview');
          const created=checked(await api.gql(shop,'mutation Create($input:CollectionInput!){collectionCreate(input:$input){collection{id} userErrors{field message}}}',{input:op.input}),'collectionCreate');
          id=created.collection.id;
        }
        record.id=id;
        const {collection}=await api.gql(shop,'query CollectionCheck($id:ID!){collection(id:$id){id ruleSet{appliedDisjunctively}}}',{id});
        if(!collection||collection.ruleSet)throw Error('Destination collection unavailable or now automated');
        const current=await pages(async after=>(await api.gql(shop,'query Membership($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).collection.products);
        const existing=new Set(current.map(p=>p.id)),members=[...new Set(op.memberIds.map(id=>ids.get(id)).filter(Boolean))].filter(id=>!existing.has(id));
        for(const productIds of chunks(members,100))checked(await api.gql(shop,'mutation Add($id:ID!,$productIds:[ID!]!){collectionAddProducts(id:$id,productIds:$productIds){collection{id} userErrors{field message}}}',{id,productIds}),'collectionAddProducts');
        record={...record,status:'submitted',id,missingMembers:op.memberIds.filter(id=>!ids.has(id)).length};
      }else if(op.kind==='asset'){
        const r=checked(await api.gql(shop,'mutation File($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field message}}}',{files:[op.input]}),'fileCreate');
        record={...record,id:r.files[0]?.id,status:'submitted',fileStatus:r.files[0]?.fileStatus,assetMetadata:op.assetMetadata};
      }
    }catch(e){record={...record,status:'review_required',error:String(e.message).slice(0,500)}}
    results.push(record);checkpoint(results);
  }
  return results;
}
