import {pages,checked} from './shopify.mjs';
import {discoverAdminMenus,stagedImage,prepareProductFiles,productMediaIds,menuItems,linkTarget} from './media.mjs';
import {PRODUCT_STATE,readVariants,readProductState,readMetafields,writeMetafields,setQuantities,verifyProductState,snapshotFields,variantSnapshot,matchesFields,matchesVariant} from './fidelity.mjs';
export async function destinationCatalog(api,shop,{metafields=false,menus=false}={}){
  const products=await pages(async after=>(await api.gql(shop,'query Existing($after:String){products(first:50,after:$after){nodes{'+PRODUCT_STATE+'} pageInfo{hasNextPage endCursor}}}',{after})).products);
  for(const p of products){
    p.variants=await readVariants(api,shop,p.id);
    if(metafields){p.metafields=await readMetafields(api,shop,p.id);for(const v of p.variants)v.metafields=await readMetafields(api,shop,v.id)}
  }
  const collections=(await pages(async after=>(await api.gql(shop,'query Collections($after:String){collections(first:100,after:$after){nodes{id handle ruleSet{appliedDisjunctively}} pageInfo{hasNextPage endCursor}}}',{after})).collections)).map(c=>({...c,automated:!!c.ruleSet}));
  if(metafields)for(const c of collections)c.metafields=await readMetafields(api,shop,c.id);
  const locations=await pages(async after=>(await api.gql(shop,'query Locations($after:String){locations(first:100,after:$after){nodes{id name} pageInfo{hasNextPage endCursor}}}',{after})).locations);
  const {shop:s}=await api.gql(shop,'query Currency{shop{currencyCode}}');
  return {products,collections,locations,menus:menus?await discoverAdminMenus(api,shop):[],currency:s.currencyCode};
}
const productSet='mutation Set($input:ProductSetInput!,$identifier:ProductSetIdentifiers){productSet(input:$input,identifier:$identifier,synchronous:true){product{id handle} userErrors{field message}}}';
const chunks=(list,size)=>Array.from({length:Math.ceil(list.length/size)},(_,i)=>list.slice(i*size,(i+1)*size));
export async function executePlan(api,shop,plan,{checkpoint=()=>{},mapping=()=>{},authorize=()=>{},reconcile=false,operationKey='import',stage=null,priorSteps=[],beginStep=()=>true,saveStep=()=>{}}={}){
  const results=[],ids=new Map(),collectionIds=new Map(),metadata=[],handles=new Map(Object.entries(plan.sourceHandles||{}));
  const previous=new Map(priorSteps.map(s=>[s.position,s]));
  for(const [position,op] of plan.operations.entries()){
    await authorize();
    const prior=previous.get(position);
    if(prior){
      let record=prior.record;
      if(prior.state==='started'||!record){record={kind:op.kind,sourceId:op.sourceId,title:op.title,action:op.action,status:'review_required',error:'An interrupted operation may have been applied; inspect destination before creating a fresh preview.'};saveStep(position,record);}
      if(record.id&&['verified','submitted','skipped'].includes(record.status)){if(op.kind==='product')ids.set(op.sourceId,record.id);if(op.kind==='collection')collectionIds.set(op.sourceId,record.id);}
      if(record.id&&record.metadataState==='pending')metadata.push({op,record,id:record.id,position});
      if(record.metadataState==='started'){record.metadataState='uncertain';record.status='review_required';record.error='Metadata operation was interrupted; inspect before retry.';saveStep(position,record);}
      results.push(record);checkpoint(results);continue;
    }
    if(!beginStep(position))throw Error('Operation already claimed');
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
          let productInput=op.input,expectedFiles=[];
          if(stage&&op.input.files?.length){const prepared=await prepareProductFiles(op.input,stage);productInput=prepared.input;expectedFiles=prepared.fileIds;}
          if(stage&&op.appendImages?.length){const existing=await productMediaIds(api,shop,id),prepared=await prepareProductFiles({files:op.appendImages},stage);expectedFiles=[...new Set([...existing,...prepared.fileIds])];if(expectedFiles.length>250)throw Error('Append would exceed safe file list limit');const {product}=await api.gql(shop,'query Recheck($id:ID!){product(id:$id){updatedAt}}',{id});if(product?.updatedAt!==op.expected)throw Error('Destination changed while staging media');productInput={...productInput,files:expectedFiles.map(id=>({id}))};}
          if(op.action==='create'||Object.keys(productInput).length){
            const result=checked(await api.gql(shop,productSet,{input:productInput,identifier:id?{id}:null}),'productSet');
            id=result.product.id;
            record.id=id;
          }
          for(const variants of chunks(op.variantUpdates||[],100)){
            checked(await api.gql(shop,'mutation Variants($productId:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$productId,variants:$variants,allowPartialUpdates:false){product{id} userErrors{field message}}}',{productId:id,variants}),'productVariantsBulkUpdate');
          }
          if(op.quantityUpdates?.length)await setQuantities(api,shop,op.quantityUpdates,operationKey+':'+op.sourceId);
          ids.set(op.sourceId,id);mapping(plan.source,op.sourceId,id);
          record={...record,status:'submitted',id};
          if(reconcile){const state=await readProductState(api,shop,id);let verified=verifyProductState(state,op);if(expectedFiles.length){const actual=new Set(await productMediaIds(api,shop,id));verified=verified&&expectedFiles.every(id=>actual.has(id));record.media=verified?'verified':'review_required';}record.verification=verified?'catalog_fields_verified':'mismatch';record.status=verified?(op.input.files?.length&&!stage?'submitted':'verified'):'review_required';if(op.before&&verified&&!op.metafields?.length&&!op.variantMetadata?.some(x=>x.fields.length)&&!(op.input.files?.length)&&!(op.appendImages?.length)){const safe=Object.values(op.before.product).every(v=>v!==null)&&op.before.variants.every(v=>Object.values(v).every(x=>x!==null)&&Object.values(v.inventoryItem||{}).every(x=>x!==null));if(safe&&(Object.keys(op.before.product).length||op.before.variants.length||op.before.quantities.length))record.rollback={before:op.before,afterUpdatedAt:state.updatedAt,after:{product:snapshotFields(state,op.input),variants:op.variantUpdates.map(v=>variantSnapshot(state.variants.find(x=>x.id===v.id),v)),quantities:op.quantityUpdates||[]}};}if(!verified)record.error='Destination catalog fields differ from approved preview';}
          if(op.metafields?.length||op.variantMetadata?.some(x=>x.fields.length)){record.metadataState='pending';metadata.push({op,record,id,position});}
        }
      }else if(op.kind==='collection'){
        let id=op.targetId;
        if(!id){
          const {collectionByIdentifier}=await api.gql(shop,'query CollectionHandle($identifier:CollectionIdentifierInput!){collectionByIdentifier(identifier:$identifier){id}}',{identifier:{handle:op.handle}});
          if(collectionByIdentifier)throw Error('Collection appeared after preview; create a new preview');
          let collectionInput=op.input;
          if(stage&&op.input.image?.src){const image=await stage({originalSource:op.input.image.src,alt:op.input.image.altText});collectionInput={...op.input,image:{src:image.url,altText:op.input.image.altText}};}
          const created=checked(await api.gql(shop,'mutation Create($input:CollectionCreateInput!){collectionCreate(collection:$input){collection{id} userErrors{field message}}}',{input:collectionInput}),'collectionCreate');
          id=created.collection.id;
        }
        record.id=id;collectionIds.set(op.sourceId,id);
        if(op.automated){record={...record,status:'submitted',id,verification:'automated_membership_pending'};if(op.metafields?.length){record.metadataState='pending';metadata.push({op,record,id,position});}results.push(record);saveStep(position,record);checkpoint(results);continue;}
        const {collection}=await api.gql(shop,'query CollectionCheck($id:ID!){collection(id:$id){id ruleSet{appliedDisjunctively}}}',{id});
        if(!collection||collection.ruleSet)throw Error('Destination collection unavailable or now automated');
        const current=await pages(async after=>(await api.gql(shop,'query Membership($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).collection.products);
        const existing=new Set(current.map(p=>p.id)),members=[...new Set(op.memberIds.map(id=>ids.get(id)).filter(Boolean))].filter(id=>!existing.has(id));
        for(const productIds of chunks(members,100))checked(await api.gql(shop,'mutation Add($id:ID!,$productIds:[ID!]!){collectionAddProducts(id:$id,productIds:$productIds){collection{id} userErrors{field message}}}',{id,productIds}),'collectionAddProducts');
        record={...record,status:'submitted',id,missingMembers:op.memberIds.filter(id=>!ids.has(id)).length};
        if(reconcile){const actual=await pages(async after=>(await api.gql(shop,'query VerifyMembership($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id,after})).collection.products);const members=new Set(actual.map(p=>p.id));record.verification=op.memberIds.every(s=>members.has(ids.get(s)))?'membership_verified':'mismatch';record.status=record.verification==='membership_verified'&&!op.input.image?'verified':record.verification==='mismatch'?'review_required':'submitted';}
        if(op.metafields?.length){record.metadataState='pending';metadata.push({op,record,id,position});}
      }else if(op.kind==='menu'){
        const mapped=menuItems(op.items,plan.publicOrigin||plan.source,handles,ids,collectionIds);
        if(!mapped.items.length)throw Error('No safe, mapped navigation destinations');
        const r=checked(await api.gql(shop,'mutation Menu($handle:String!,$title:String!,$items:[MenuItemCreateInput!]!){menuCreate(handle:$handle,title:$title,items:$items){menu{id handle} userErrors{field message}}}',{handle:op.handle,title:op.title,items:mapped.items}),'menuCreate');
        record={...record,id:r.menu.id,status:mapped.skipped.length?'review_required':'submitted',skippedLinks:mapped.skipped,handle:r.menu.handle};
      }else if(op.kind==='asset'){
        if(stage){const image=await stage(op.input);const target=linkTarget(op.assetMetadata?.link,plan.publicOrigin||plan.source,handles,ids,collectionIds);record={...record,id:image.id,status:'verified',fileStatus:'READY',fileUrl:image.url,hash:image.hash,reused:image.reused,assetMetadata:{...op.assetMetadata,destination:target}};}
        else{const r=checked(await api.gql(shop,'mutation File($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{field message}}}',{files:[op.input]}),'fileCreate');
        record={...record,id:r.files[0]?.id,status:'submitted',fileStatus:r.files[0]?.fileStatus,assetMetadata:op.assetMetadata};}
      }
    }catch(e){record={...record,status:'review_required',error:String(e.message).slice(0,500)}}
    results.push(record);saveStep(position,record);checkpoint(results);
  }
  // Product references resolve only after all selected product IDs have been mapped.
  for(const {op,record,id,position} of metadata){
    await authorize();record.metadataState='started';saveStep(position,record);
    try{if(op.metafields?.length&&!(await writeMetafields(api,shop,id,op.metafields,ids)))throw Error('Metafield reconciliation failed');if(op.variantMetadata?.some(x=>x.fields.length)){const variants=await readVariants(api,shop,id);const key=v=>JSON.stringify(v.map(x=>[x.optionName,x.name]).sort((a,b)=>a[0].localeCompare(b[0])));const byOptions=new Map(variants.map(v=>[key(v.optionValues),v.id]));for(const m of op.variantMetadata.filter(x=>x.fields.length)){const owner=m.id||byOptions.get(key(m.options));if(!owner||!(await writeMetafields(api,shop,owner,m.fields,ids)))throw Error('Variant metafield reconciliation failed');}}record.metafields='verified';record.metadataState='done';}
    catch(e){record.metadataState='failed';record.status='review_required';record.error=String(e.message).slice(0,500)}saveStep(position,record);checkpoint(results);
  }
  return results;
}

export async function executeRollback(api,shop,records,{authorize=()=>{},checkpoint=()=>{},operationKey='rollback'}={}){
  const results=[];
  for(const r of [...records].reverse()){
    await authorize();
    const out={kind:r.kind,sourceId:r.sourceId,title:r.title,id:r.id,action:'rollback'};
    try{
      const snapshot=r.rollback;
      if(r.kind!=='product'||!snapshot)throw Error('No supported rollback snapshot');
      const state=await readProductState(api,shop,r.id),byId=new Map(state.variants.map(v=>[v.id,v]));
      if(state.updatedAt!==snapshot.afterUpdatedAt||!matchesFields(snapshotFields(state,snapshot.after.product),snapshot.after.product)||!snapshot.after.variants.every(v=>matchesVariant(byId.get(v.id),v)))throw Error('Destination changed after import; rollback refused');
      const stock=new Map(state.variants.flatMap(v=>(v.inventoryItem.inventoryLevels?.nodes||[]).map(l=>[v.inventoryItem.id+':'+l.location.id,l.quantities.find(q=>q.name==='available')?.quantity])));
      if(!snapshot.after.quantities.every(q=>stock.get(q.inventoryItemId+':'+q.locationId)===q.quantity))throw Error('Stock changed after import; rollback refused');
      if(Object.keys(snapshot.before.product).length)checked(await api.gql(shop,productSet,{input:snapshot.before.product,identifier:{id:r.id}}),'productSet');
      for(const variants of chunks(snapshot.before.variants,100))checked(await api.gql(shop,'mutation RollbackVariants($productId:ID!,$variants:[ProductVariantsBulkInput!]!){productVariantsBulkUpdate(productId:$productId,variants:$variants,allowPartialUpdates:false){product{id} userErrors{field message}}}',{productId:r.id,variants}),'productVariantsBulkUpdate');
      await setQuantities(api,shop,snapshot.before.quantities,operationKey+':'+r.id);
      const actual=await readProductState(api,shop,r.id);
      const restored=verifyProductState(actual,{action:'update',input:snapshot.before.product,variantUpdates:snapshot.before.variants,quantityUpdates:snapshot.before.quantities});
      out.status=restored?'verified':'review_required';
      if(!restored)out.error='Rollback was submitted but reconciliation differs';
    }catch(e){out.status='review_required';out.error=String(e.message).slice(0,500)}
    results.push(out);checkpoint(results);
  }
  return results;
}
