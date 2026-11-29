import {publicUrl,safeGet} from './security.mjs';
import {candidateImage,discoverContent} from './media.mjs';
import {portableWooMetadata} from './woo-content.mjs';

const CAP=50000, PAGE=100, LOCATION='woo:stock';
const str=x=>typeof x==='string'?x:'';
const id=x=>Number.isSafeInteger(x)&&x>0?x:null;
const money=x=>typeof x==='string'&&/^\d+(?:\.\d+)?$/.test(x)&&Number.isFinite(Number(x))?x:undefined;
const handle=(value,fallback)=>str(value).toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,255)||fallback;
const unique=xs=>[...new Set(xs)];
const rows=x=>Array.isArray(x)?x:[];
const names=x=>unique(rows(x).map(r=>str(r?.name).trim()).filter(Boolean));
const images=(raw,origin)=>rows(raw).map(i=>{const url=candidateImage(i?.src,origin);return url?{id:String(i.id||url),url,alt:str(i.alt)}:null}).filter(Boolean);
const units={kg:'KILOGRAMS',g:'GRAMS',lbs:'POUNDS',oz:'OUNCES'};

export function wooConnection(input){
  const url=publicUrl(String(input.url||''));
  if(url.search||url.hash||!/^(?:\/[a-zA-Z0-9_.~-]+)*\/?$/.test(url.pathname))throw Error('Use the WooCommerce installation URL, without a query or fragment');
  const key=str(input.consumerKey).trim(),secret=str(input.consumerSecret).trim();
  if(!/^ck_[a-f0-9]{40}$/i.test(key)||!/^cs_[a-f0-9]{40}$/i.test(secret))throw Error('Enter a valid WooCommerce consumer key and secret');
  return {url:url.origin+url.pathname.replace(/\/+$/,''),key,secret};
}
export function wooClient(connection,{get=safeGet,authorize=()=>{}}={}){
  const {url,key,secret}=connection;
  const authorization='Basic '+Buffer.from(key+':'+secret).toString('base64');
  return async(path,params={},paged=false)=>{
    authorize();
    const target=new URL(url+'/wp-json/wc/v3/'+path);
    for(const [k,v] of Object.entries(params))target.searchParams.set(k,String(v));
    try{
      const response=await get(target.href,{authorization,redirects:0,responseHeaders:paged});
      const result=JSON.parse(typeof response==='string'?response:response.body);
      if(result===null||typeof result!=='object'||result.code)throw Error('Unexpected WooCommerce response');
      return paged?{result,totalPages:response.totalPages,total:response.total}:result;
    }catch(e){
      // Never surface response bodies, credential-bearing headers or raw network errors.
      const http=/^Source returned HTTP (401|403|404|429|5\d\d)$/.exec(e?.message||'');
      const hint=http?({401:'Check the consumer key and secret.',403:'Check the API user permissions and firewall.',404:'Check the installation URL and pretty permalinks.',429:'The source is rate limiting requests; retry later.'}[http[1]]||'The source is temporarily unavailable.'):'Use the canonical HTTPS URL (redirects are blocked) and verify REST API access.';
      throw Error('WooCommerce API request failed. '+hint);
    }
  };
}
async function list(request,path,cap=CAP){
  const all=[],seen=new Set();let expectedPages,expectedTotal;
  for(let page=1;page<=Math.ceil(cap/PAGE)+1;page++){
    const {result,totalPages,total}=await request(path,{per_page:PAGE,page,orderby:'id',order:'asc'},true);
    if(totalPages!==undefined){
      const n=Number(totalPages);
      if(!Number.isSafeInteger(n)||n<0||n>Math.ceil(cap/PAGE))throw Error('Invalid or excessive WooCommerce page count');
      if(expectedPages!==undefined&&expectedPages!==n)throw Error('WooCommerce catalog changed during pagination; scan again');
      expectedPages=n;
    }
    if(total!==undefined){
      const n=Number(total);
      if(!Number.isSafeInteger(n)||n<0||n>cap)throw Error('Invalid or excessive WooCommerce record count');
      if(expectedTotal!==undefined&&expectedTotal!==n)throw Error('WooCommerce catalog changed during pagination; scan again');
      expectedTotal=n;
    }
    if(!Array.isArray(result)||result.length>PAGE)throw Error('WooCommerce returned an invalid list');
    for(const row of result){
      if(!id(row?.id)||seen.has(row.id))throw Error('WooCommerce pagination repeated or contained an invalid ID; scan incomplete');
      seen.add(row.id);all.push(row);
      if(all.length>cap)throw Error('WooCommerce source exceeds the supported scan limit');
    }
    if(expectedPages!==undefined?page>=expectedPages:result.length<PAGE){
      if(expectedTotal!==undefined&&all.length!==expectedTotal)throw Error('WooCommerce record count differs from pagination headers; scan again');
      return all;
    }
    if(result.length<PAGE)throw Error('WooCommerce returned a short intermediate page; scan again');
  }
  throw Error('WooCommerce pagination exceeded the scan limit');
}
function variant(p,v,optionValues,imageId,weightUnit){
  const price=money(v.price),regular=money(v.regular_price);
  const tracked=v.manage_stock===true&&Number.isSafeInteger(v.stock_quantity);
  const weight=Number(v.weight||p.weight);
  const shipping={};
  if(typeof (v.virtual??p.virtual)==='boolean')shipping.requiresShipping=!(v.virtual??p.virtual);
  if(units[weightUnit]&&str(v.weight||p.weight)&&Number.isFinite(weight)&&weight>=0)shipping.measurement={weight:{unit:units[weightUnit],value:weight}};
  if(/^\d{6,14}$/.test(str(v.customs_commodity_code||p.customs_commodity_code)))shipping.harmonizedSystemCode=v.customs_commodity_code||p.customs_commodity_code;
  const taxStatus=v.tax_status==='parent'?p.tax_status:v.tax_status??p.tax_status;
  return {id:'woo:variant:'+v.id,sku:str(v.sku)||undefined,barcode:str(v.global_unique_id)||undefined,
    price,compareAtPrice:price!==undefined&&regular!==undefined&&Number(regular)>Number(price)?regular:undefined,
    available:v.stock_status==='instock'||v.stock_status==='onbackorder',optionValues,imageId,tracked,
    inventory:tracked?[{location:LOCATION,name:'WooCommerce stock',quantity:v.stock_quantity}]:[],
    cost:portableWooMetadata(v).cost,
    taxable:taxStatus==='taxable'?true:taxStatus==='none'?false:undefined,
    inventoryPolicy:['yes','notify'].includes(v.backorders??p.backorders)?'CONTINUE':'DENY',shipping};
}
export function normalizeWoo(p,variations,origin,weightUnit){
  const productImages=images(p.images,origin),imageMap=new Map(productImages.map(i=>[i.id,i]));
  const brandNames=names(p.brands),categories=names(p.categories);
  const out={id:'woo:product:'+p.id,handle:handle(p.slug,'woo-product-'+p.id),title:str(p.name),descriptionHtml:str(p.description)||str(p.short_description),vendor:brandNames[0]||'',productType:categories[0]||'',tags:unique([...names(p.tags),...brandNames.slice(1).map(n=>'Brand: '+n)]),images:productImages,options:[],variants:[],
    categoryIds:rows(p.categories).map(c=>c.id).filter(id),brands:rows(p.brands).filter(b=>id(b?.id)&&str(b.name)),status:p.status};
  const metadata=portableWooMetadata(p);out.seo=metadata.seo;out.metafields=metadata.metafields;
  const fail=reason=>{out.incomplete=true;out.incompleteReason=reason;return out};
  if(!out.title)return fail('Missing product title');
  if(!['simple','variable'].includes(p.type)||p.downloadable===true)return fail('Unsupported WooCommerce product type or downloadable product');
  if(p.type==='simple'){
    out.options=[{name:'Title',position:1,values:['Default Title']}];
    out.variants=[variant(p,p,[{optionName:'Title',name:'Default Title'}],undefined,weightUnit)];
    if(p.manage_stock===true&&!Number.isSafeInteger(p.stock_quantity))out.inventoryUnsupported='Tracked WooCommerce product has no reliable quantity';
  }else{
    const attrs=rows(p.attributes).filter(a=>a.variation===true);
    if(!attrs.length||attrs.length>3||new Set(attrs.map(a=>a.name)).size!==attrs.length||attrs.some(a=>!str(a.name).trim()))return fail('Unsupported or ambiguous variant options');
    if(!variations.length||variations.length>250)return fail('No variants or more than 250 variants');
    if(Array.isArray(p.variations)&&(p.variations.length!==variations.length||p.variations.some(v=>!variations.some(x=>x.id===v))))return fail('Variation list differs from parent product');
    out.options=attrs.map((a,i)=>({name:a.name,position:i+1,values:[]}));
    const combinations=new Set();
    for(const v of variations){
      if(v.downloadable===true||v.status&&v.status!=='publish')return fail('Disabled or downloadable variation requires manual review');
      const optionValues=attrs.map(a=>{
        const matches=rows(v.attributes).filter(x=>a.id?x.id===a.id:x.name===a.name);
        return {optionName:a.name,name:matches.length===1?str(matches[0].option).trim():''};
      });
      const key=JSON.stringify(optionValues.map(o=>o.name));
      if(optionValues.some(o=>!o.name)||combinations.has(key))return fail('Wildcard or duplicate variation combination requires manual mapping');
      combinations.add(key);
      optionValues.forEach((o,i)=>{if(!out.options[i].values.includes(o.name))out.options[i].values.push(o.name)});
      const image=images(v.image?[v.image]:[],origin)[0];
      if(image&&!imageMap.has(image.id)){productImages.push(image);imageMap.set(image.id,image)}
      out.variants.push(variant(p,v,optionValues,image?.id,weightUnit));
      if(v.manage_stock==='parent'||(p.manage_stock===true&&v.manage_stock!==true))out.inventoryUnsupported='Shared parent stock cannot be distributed safely across Shopify variants';
      else if(v.manage_stock===true&&!Number.isSafeInteger(v.stock_quantity))out.inventoryUnsupported='Tracked variation has no reliable quantity';
    }
  }
  if(out.variants.some(v=>v.price===undefined))return fail('Product has a missing or invalid active price');
  return out;
}

export async function discoverWoo(connection,{media=false,get=safeGet,authorize=()=>{}}={}){
  const request=wooClient(connection,{get,authorize});
  const currency=(await request('settings/general/woocommerce_currency')).value;
  if(!/^[A-Z]{3}$/.test(str(currency)))throw Error('WooCommerce store currency could not be verified');
  let weightUnit;
  try{weightUnit=(await request('settings/products/woocommerce_weight_unit')).value}catch{}
  const rawCategories=await list(request,'products/categories');
  const raw=await list(request,'products');
  const products=[],brands=new Map(),collections=[];
  const warnings=['WooCommerce connection verified. Products are imported as drafts; live status is not copied automatically.',
    'WooCommerce categories become manual collections with direct memberships; hierarchy is not recreated. Brands map to vendors and brand collections.',
    'Tracked stock requires a selected Shopify location. Untracked quantities are never guessed; review availability and tax configuration before publishing.',
    'Additional data (customers, orders, coupons, pages, posts and redirects) is handled separately. SEO and cost are copied only when recognized source fields exist. Reviews need a dedicated destination review app.'];
  if(!units[weightUnit])warnings.push('WooCommerce weight unit unavailable; weights will not be copied.');
  for(const p of raw){
    let variations=[];
    // Products above the destination variant limit are reported, not truncated.
    if(p.type==='variable'&&rows(p.variations).length<=250){
      try{variations=await list(request,'products/'+p.id+'/variations',2048)}catch(e){throw Error('Variation scan failed for WooCommerce product '+p.id+': '+e.message)}
    }
    const normalized=normalizeWoo(p,variations,connection.url,weightUnit);
    for(const b of normalized.brands){
      if(!brands.has(b.id))brands.set(b.id,{...b,members:[]});
      brands.get(b.id).members.push(normalized.id);
    }
    products.push(normalized);
  }
  const occupied=new Set();
  const categoryMembers=new Map();
  for(const p of products)for(const category of p.categoryIds){const members=categoryMembers.get(category)||[];members.push(p.id);categoryMembers.set(category,members)}
  const collectionHandle=(slug,fallback)=>{
    let result=handle(slug,fallback);
    if(occupied.has(result))result=handle(result.slice(0,220)+'-'+fallback,fallback);
    occupied.add(result);return result;
  };
  for(const c of rawCategories)collections.push({id:'woo:category:'+c.id,handle:collectionHandle(c.slug,'woo-category-'+c.id),title:str(c.name)||'Category '+c.id,descriptionHtml:str(c.description),image:images(c.image?[c.image]:[],connection.url)[0],members:categoryMembers.get(c.id)||[]});
  for(const b of brands.values())collections.push({id:'woo:brand:'+b.id,handle:collectionHandle('brand-'+(b.slug||b.name),'woo-brand-'+b.id),title:b.name,descriptionHtml:'',members:b.members});
  const incomplete=products.filter(p=>p.incomplete).length,stock=products.filter(p=>p.inventoryUnsupported).length;
  if(incomplete)warnings.push(incomplete+' products need manual review and will be excluded from imports.');
  if(stock)warnings.push(stock+' products have shared or unavailable tracked stock and will be excluded when inventory is selected.');
  if(!brands.size)warnings.push('No native WooCommerce brand data returned; third-party brand plugins may require a separate mapping.');
  const byParent=new Map();for(const c of rawCategories){const children=byParent.get(c.parent||0)||[];children.push(c);byParent.set(c.parent||0,children)}
  const visited=new Set();function categoryTree(parent,depth=1){if(depth>3)return [];return (byParent.get(parent)||[]).filter(c=>!visited.has(c.id)).slice(0,100).map(c=>{visited.add(c.id);return {title:str(c.name),type:'COLLECTION',resourceId:'woo:category:'+c.id,items:categoryTree(c.id,depth+1)}})}
  const tree=categoryTree(0);const menus=tree.length?[{id:'woo:category-menu',title:'WooCommerce categories',handle:'woocommerce-categories',items:tree}]:[];
  if(visited.size<rawCategories.length)warnings.push('Some category menu nodes exceed Shopify depth/size limits or have invalid ancestry; review manually.');
  let assets=[];
  if(media){try{authorize();assets=discoverContent(await get(connection.url+'/',{redirects:3}),connection.url).assets;warnings.push('Homepage image candidates are heuristic; theme and layout are not copied.')}catch{warnings.push('Homepage media could not be discovered.')}}
  // Strip temporary category/brand data; never retain source responses or credentials.
  const clean=products.map(({categoryIds,brands,...p})=>p);
  return {platform:'woocommerce',source:connection.url,publicOrigin:connection.url,products:clean,collections,assets,menus,warnings,currency};
}
export function wooDemoRules(scan,rules){
  const selected=rules.products==='all'?null:new Set(Array.isArray(rules.products)?rules.products.map(String):[]);
  const excluded=new Set(Array.isArray(rules.excludedProducts)?rules.excludedProducts.map(String):[]);
  const products=scan.products.filter(p=>!p.incomplete&&(!selected||selected.has(p.id))&&!excluded.has(p.id)&&!(rules.fields?.includes('inventory')&&p.inventoryUnsupported)).slice(0,20).map(p=>p.id);
  if(!products.length)throw Error('Select at least one eligible product for the demo');
  return {...rules,products,excludedProducts:[],collections:[],assets:[],menus:[],recordRules:{},assetRules:{},mode:'skip'};
}
