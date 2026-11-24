import { load } from 'cheerio';
import { publicUrl,safeGet,imageUrl } from './security.mjs';
import { pages } from './shopify.mjs';
import {readMetafields} from './fidelity.mjs';
import {candidateImage,discoverContent,discoverAdminMenus} from './media.mjs';
const CAP=50000;
const str=v=>typeof v==='string'?v:'';
const tags=v=>Array.isArray(v)?v.map(String):str(v).split(',').map(s=>s.trim()).filter(Boolean);
const money=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?String(v):undefined;
function normalizedImage(i,origin){const url=candidateImage(i?.src||i?.url||'',origin);return url?{url,alt:str(i.alt||i.altText),id:String(i.id||url)}:null}
export function normalizePublic(p,origin){
  if(!p?.id||!p.handle||!p.title)throw Error('Invalid source product');
  const options=(p.options||[]).map((o,i)=>({name:str(o.name),position:i+1,values:(o.values||[...new Set((p.variants||[]).map(v=>v['option'+(i+1)]).filter(x=>x!=null))]).map(String)}));
  if(!options.length&&(p.variants||[]).length===1)options.push({name:'Title',position:1,values:['Default Title']});
  const images=(p.images||[]).map(i=>normalizedImage(i,origin)).filter(Boolean);
  return {id:String(p.id),handle:str(p.handle),title:str(p.title),descriptionHtml:str(p.body_html),vendor:str(p.vendor),productType:str(p.product_type),tags:tags(p.tags),options,images,
    variants:(p.variants||[]).map(v=>({id:String(v.id),sku:v.sku==null?undefined:String(v.sku),barcode:v.barcode==null?undefined:String(v.barcode),price:money(v.price),compareAtPrice:money(v.compare_at_price),available:typeof v.available==='boolean'?v.available:undefined,optionValues:options.map((o,i)=>({optionName:o.name,name:String(v['option'+(i+1)]??(options.length===1&&o.name==='Title'?'Default Title':''))})),imageId:v.featured_image?.id?String(v.featured_image.id):undefined}))};
}
async function publicPages(origin,path,key,get){
  let all=[],seen=new Set();
  for(let page=1;page<=201;page++){
    const data=JSON.parse(await get(origin+path+(path.includes('?')?'&':'?')+'limit=250&page='+page));
    const rows=data[key];if(!Array.isArray(rows))throw Error('Missing public '+key+' endpoint');
    if(!rows.length)return all;
    let added=0;
    for(const row of rows){const id=String(row.id);if(!seen.has(id)){seen.add(id);all.push(row);added++}}
    if(!added)throw Error('Public pagination repeated; scan incomplete');
    if(all.length>CAP)throw Error('Catalog exceeds configured scan limit');
    if(rows.length<250)return all;
  }
  throw Error('Public scan reached pagination limit');
}
export async function discoverPublic(source,{media=false,get=safeGet}={}){
  const url=publicUrl(source),origin=url.origin;
  const productMatch=url.pathname.match(/^\/products\/([a-z0-9-]+)\/?$/i)||url.pathname.match(/^\/collections\/[^/]+\/products\/([a-z0-9-]+)\/?$/i);
  const collectionMatch=url.pathname.match(/^\/collections\/([a-z0-9-]+)\/?$/i);
  if(!productMatch&&!collectionMatch&&url.pathname!=='/')throw Error('Use a store homepage, product or collection URL');
  const raw=productMatch?[JSON.parse(await get(origin+'/products/'+productMatch[1]+'.json')).product]:await publicPages(origin,collectionMatch?'/collections/'+collectionMatch[1]+'/products.json':'/products.json','products',get);
  const products=raw.map(p=>normalizePublic(p,origin));
  const warnings=['Selected image URLs are fetched through the protected staged upload engine; unsupported or inaccessible files are reported.','Public storefront data is incomplete: exact stock, cost, private metafields, taxonomy and unpublished products are not available.','Public prices may reflect the storefront market; confirm currency before importing.'];
  let collections=[];
  if(!productMatch){
    try{
      const rows=await publicPages(origin,'/collections.json','collections',get);
      for(const c of rows.filter(c=>!collectionMatch||c.handle===collectionMatch[1])){
        if(!/^[a-z0-9-]+$/i.test(c.handle))continue;
        let members=[];
        try{members=(await publicPages(origin,'/collections/'+c.handle+'/products.json','products',get)).map(p=>String(p.id))}
        catch(e){warnings.push('Membership unavailable for '+c.handle);continue}
        collections.push({id:String(c.id),handle:c.handle,title:str(c.title),descriptionHtml:str(c.body_html),image:normalizedImage(c.image,origin),members});
      }
    }catch{warnings.push('Collections endpoint unavailable; no collection membership inferred.')}
  }
  let assets=[],menus=[];
  if(media){
    try{({assets,menus}=discoverContent(await get(origin+'/'),origin));warnings.push('Homepage and navigation discovery is heuristic; review slide groups, links and images before import.')}
    catch{warnings.push('Homepage media/navigation discovery failed.')}
  }
  return {source:origin,publicOrigin:origin,products,collections,assets,menus,warnings,currency:null};
}
const PRODUCT_FIELDS='id handle title descriptionHtml vendor productType tags status updatedAt category{id name} seo{title description} options{name position values}';
const VARIANT_FIELDS='id sku barcode price compareAtPrice taxable inventoryPolicy selectedOptions{name value} inventoryItem{id tracked requiresShipping countryCodeOfOrigin harmonizedSystemCode measurement{weight{unit value}} unitCost{amount currencyCode} inventoryLevels(first:10){nodes{location{id name} quantities(names:["available"]){name quantity}} pageInfo{hasNextPage endCursor}}} media(first:1){nodes{id}}';
export async function discoverAdmin(api,sourceShop,{metafields=false,media=false}={}){
  const source='https://'+sourceShop;
  const raw=await pages(async after=>(await api.gql(sourceShop,'query Source($after:String){products(first:100,after:$after){nodes{'+PRODUCT_FIELDS+'} pageInfo{hasNextPage endCursor}}}',{after})).products);
  const warnings=[],products=[];
  for(const p of raw){
    const media=await pages(async after=>(await api.gql(sourceShop,'query Media($id:ID!,$after:String){product(id:$id){media(first:100,after:$after){nodes{... on MediaImage{id alt image{url}}} pageInfo{hasNextPage endCursor}}}}',{id:p.id,after})).product.media,2000);
    const variants=await pages(async after=>(await api.gql(sourceShop,'query VariantPage($id:ID!,$after:String){product(id:$id){variants(first:20,after:$after){nodes{'+VARIANT_FIELDS+'} pageInfo{hasNextPage endCursor}}}}',{id:p.id,after})).product.variants,2048);
    for(const v of variants){
      const levels=v.inventoryItem.inventoryLevels;
      let cursor=levels.pageInfo.endCursor;
      let more=levels.pageInfo.hasNextPage;
      while(more){
        const next=(await api.gql(sourceShop,'query Levels($id:ID!,$after:String){inventoryItem(id:$id){inventoryLevels(first:50,after:$after){nodes{location{id name} quantities(names:["available"]){name quantity}} pageInfo{hasNextPage endCursor}}}}',{id:v.inventoryItem.id,after:cursor})).inventoryItem.inventoryLevels;
        if(!cursor||next.pageInfo.endCursor===cursor||levels.nodes.length+next.nodes.length>1000)throw Error('Inventory location pagination exceeded safe bounds');
        levels.nodes.push(...next.nodes);more=next.pageInfo.hasNextPage;cursor=next.pageInfo.endCursor;
      }
    }
    if(metafields){p.metafields=await readMetafields(api,sourceShop,p.id);for(const v of variants)v.metafields=await readMetafields(api,sourceShop,v.id)}
    products.push({metafields:p.metafields,id:p.id,handle:p.handle,title:p.title,descriptionHtml:p.descriptionHtml,vendor:p.vendor,productType:p.productType,tags:p.tags,status:p.status,category:p.category?.id,categoryName:p.category?.name,seo:p.seo,options:p.options,
      images:media.filter(m=>m.image).map(m=>normalizedImage({id:m.id,src:m.image.url,alt:m.alt},source)).filter(Boolean),
      variants:variants.map(v=>({id:v.id,sku:v.sku,barcode:v.barcode,price:v.price,compareAtPrice:v.compareAtPrice,taxable:v.taxable,inventoryPolicy:v.inventoryPolicy,shipping:{requiresShipping:v.inventoryItem.requiresShipping,countryCodeOfOrigin:v.inventoryItem.countryCodeOfOrigin,harmonizedSystemCode:v.inventoryItem.harmonizedSystemCode,measurement:v.inventoryItem.measurement},metafields:v.metafields,optionValues:v.selectedOptions.map(o=>({optionName:o.name,name:o.value})),imageId:v.media.nodes[0]?.id,tracked:v.inventoryItem.tracked,cost:v.inventoryItem.unitCost?.amount,inventory:v.inventoryItem.inventoryLevels.nodes.map(l=>({location:l.location.id,name:l.location.name,quantity:l.quantities.find(q=>q.name==='available')?.quantity}))}))});
  }
  const rows=await pages(async after=>(await api.gql(sourceShop,'query Collections($after:String){collections(first:50,after:$after){nodes{id handle title descriptionHtml seo{title description} sortOrder image{url altText} ruleSet{appliedDisjunctively rules{column relation condition}}} pageInfo{hasNextPage endCursor}}}',{after})).collections);
  const collections=[];
  for(const c of rows){
    const members=await pages(async after=>(await api.gql(sourceShop,'query Members($id:ID!,$after:String){collection(id:$id){products(first:250,after:$after){nodes{id} pageInfo{hasNextPage endCursor}}}}',{id:c.id,after})).collection.products);
    collections.push({...c,metafields:metafields?await readMetafields(api,sourceShop,c.id):undefined,image:normalizedImage(c.image,source),members:members.map(p=>p.id)});
  }
  const {shop}=await api.gql(sourceShop,'query Currency{shop{currencyCode primaryDomain{url}}}');
  warnings.push('Supported automated collection rules can be recreated on request. Unsupported conditions fall back to manual memberships. Portable metafields require the authorized metadata scan; metaobject definitions, rich media and theme sections still require additional support.');
  let assets=[],menus=[];const publicOrigin=shop.primaryDomain?.url||source;
  if(media){try{({assets}=discoverContent(await safeGet(new URL('/',publicOrigin).href),publicOrigin))}catch{warnings.push('Source homepage is unavailable for media discovery.')}try{menus=await discoverAdminMenus(api,sourceShop)}catch{warnings.push('Authorized navigation discovery unavailable; verify app scopes.')}}
  return {source,publicOrigin,products,collections,assets,menus,warnings,currency:shop.currencyCode};
}
