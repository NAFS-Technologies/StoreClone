import {pages,checked} from './shopify.mjs';
import {PRODUCT_STATE,readVariants,readProductState,readMetafields,writeMetafields,setQuantities,verifyProductState} from './fidelity.mjs';
export async function destinationCatalog(api,shop,{metafields=false}={}){
  const products=await pages(async after=>(await api.gql(shop,'query Existing($after:String){products(first:50,after:$after){nodes{'+PRODUCT_STATE+'} pageInfo{hasNextPage endCursor}}}',{after})).products);
  for(const p of products){
    p.variants=await readVariants(api,shop,p.id);
    if(metafields){p.metafields=await readMetafields(api,shop,p.id);for(const v of p.variants)v.metafields=await readMetafields(api,shop,v.id)}
  }
  const collections=(await pages(async after=>(await api.gql(shop,'query Collections($after:String){collections(first:100,after:$after){nodes{id handle ruleSet{appliedDisjunctively}} pageInfo{hasNextPage endCursor}}}',{after})).collections)).map(c=>({...c,automated:!!c.ruleSet}));
  if(metafields)for(const c of collections)c.metafields=await readMetafields(api,shop,c.id);
  const locations=await pages(async after=>(await api.gql(shop,'query Locations($after:String){locations(first:100,after:$after){nodes{id name} pageInfo{hasNextPage endCursor}}}',{after})).locations);
  const {shop:s}=await api.gql(shop,'query Currency{shop{currencyCode}}');
  return {products,collections,locations,currency:s.currencyCode};
}
const productSet='mutation Set($input:ProductSetInput!,$identifier:ProductSetIdentifiers){productSet(input:$input,identifier:$identifier,synchronous:true){product{id handle} userErrors{field message}}}';
const chunks=(list,size)=>Array.from({length:Math.ceil(list.length/size)},(_,i)=>list.slice(i*size,(i+1)*size));
export async function executePlan(api,shop,plan,{checkpoint=()=>{},mapping=()=>{},authorize=()=>{},reconcile=false,operationKey='import'}={}){
  const results=[],ids=new Map(),metadata=[];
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
          if(op.quantityUpdates?.length)await setQuantities(api,shop,op.quantityUpdates,operationKey+':'+op.sourceId);
          ids.set(op.sourceId,id);mapping(plan.source,op.sourceId,id);
          record={...record,status:'submitted',id};
          if(reconcile){const state=await readProductState(api,shop,id);const verified=verifyProductState(state,op);record.verification=verified?'catalog_fields_verified':'mismatch';record.status=verified?(op.input.files?.length?'submitted':'verified'):'review_required';if(op.before&&verified&&!op.metafields?.length&&!op.variantMetadata?.some(x=>x.fields.length))record.rollback={before:op.before,afterUpdatedAt:state.updatedAt};if(!verified)record.error='Destination catalog fields differ from approved preview';}
          if(op.metafields?.length||op.variantMetadata?.some(x=>x.fields.length))metadata.push({op,record,id});
        }
      }else if(op.kind==='collection'){
        let id=op.targetId;
        if(!id){
          const {collectionByIdentifier}=await api.gql(shop,'query CollectionHandle($identifier:CollectionIdentifierInput!){collectionByIdentifier(identifier:$identifier){id}}',{identifier:{handle:op.handle}});
          if(collectionByIdentifier)throw Error('Collection appeared after preview; create a new preview');
          const created=checked(await api.gql(shop,'mutation Create($input:CollectionCreateInput!){collectionCreate(collection:$input){collection{id} userErrors{field message}}}',{input:op.input}),'collectionCreate');
          id=created.collection.id;
        }
        record.id=id;
        if(op.automated){record={...record,status:'submitted',id,verification:'automated_membership_pending'};if(op.metafields?.length)metadata.push({op,record,id});results.push(record);checkpoint(results);continue;}
        const {collection}=await api.gql(shop,'query CollectionCheck($id:ID!){collection(id:$id){id ruleSet{appliedDisjunctively}}}',{id});
        if(!collection||collection.ruleSet)throw Error('Destination collection unavailable or now automated');
        const current=await pages(async after=>(await api.gql(shop,'query Membership($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).collection.products);
        const existing=new Set(current.map(p=>p.id)),members=[...new Set(op.memberIds.map(id=>ids.get(id)).filter(Boolean))].filter(id=>!existing.has(id));
        for(const productIds of chunks(members,100))checked(await api.gql(shop,'mutation Add($id:ID!,$productIds:[ID!]!){collectionAddProducts(id:$id,productIds:$productIds){collection{id} userErrors{field message}}}',{id,productIds}),'collectionAddProducts');
        record={...record,status:'submitted',id,missingMembers:op.memberIds.filter(id=>!ids.has(id)).length};
        if(reconcile){const actual=await pages(async after=>(await api.gql(shop,'query VerifyMembership($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).collection.products);const members=new Set(actual.map(p=>p.id));record.verification=op.memberIds.every(s=>members.has(ids.get(s)))?'membership_verified':'mismatch';record.status=record.verification==='membership_verified'&&!op.input.image?'verified':record.verification==='mismatch'?'review_required':'submitted';}
        if(op.metafields?.length)metadata.push({op,record,id});
      }else if(op.kind==='asset'){
        const r=checked(await api.gql(shop,'mutation File($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field message}}}',{files:[op.input]}),'fileCreate');
        record={...record,id:r.files[0]?.id,status:'submitted',fileStatus:r.files[0]?.fileStatus,assetMetadata:op.assetMetadata};
      }
    }catch(e){record={...record,status:'review_required',error:String(e.message).slice(0,500)}}
    results.push(record);checkpoint(results);
  }
  // Product references resolve only after all selected product IDs have been mapped.
  for(const {op,record,id} of metadata){
    try{await authorize();if(op.metafields?.length&&!(await writeMetafields(api,shop,id,op.metafields,ids)))throw Error('Metafield reconciliation failed');if(op.variantMetadata?.some(x=>x.fields.length)){const variants=await readVariants(api,shop,id);const key=v=>JSON.stringify(v.map(x=>[x.optionName,x.name]).sort((a,b)=>a[0].localeCompare(b[0])));const byOptions=new Map(variants.map(v=>[key(v.optionValues),v.id]));for(const m of op.variantMetadata.filter(x=>x.fields.length)){const owner=m.id||byOptions.get(key(m.options));if(!owner||!(await writeMetafields(api,shop,owner,m.fields,ids)))throw Error('Variant metafield reconciliation failed');}}record.metafields='verified';}
    catch(e){record.status='review_required';record.error=String(e.message).slice(0,500)}checkpoint(results);
  }
  return results;
}
