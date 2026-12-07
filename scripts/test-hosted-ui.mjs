import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
if(!process.argv.includes('--no-build'))execFileSync(process.execPath,['shopify-hosted/scripts/check-bundle.mjs','--emit'],{stdio:'inherit'});
const source=readFileSync('shopify-hosted/extensions/app-home/dist/app-home.js');
const operationNames=JSON.parse(readFileSync('shopify-hosted/extensions/app-home/dist/app-home.js.map','utf8')).x_storeclone_operations;
const customerSource=readFileSync('shopify-hosted/extensions/customer-audit/dist/customer-audit.js');
const customerOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/customer-audit/dist/customer-audit.js.map','utf8')).x_storeclone_operations;
const districtSource=readFileSync('shopify-hosted/extensions/customer-district-backfill/dist/customer-district-backfill.js');
const districtOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/customer-district-backfill/dist/customer-district-backfill.js.map','utf8')).x_storeclone_operations;
const catalogSource=readFileSync('shopify-hosted/extensions/catalog-audit/dist/catalog-audit.js');
const catalogOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/catalog-audit/dist/catalog-audit.js.map','utf8')).x_storeclone_operations;
const targetedLinkSource=readFileSync('shopify-hosted/extensions/targeted-product-links/dist/targeted-product-links.js');
const targetedLinkOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/targeted-product-links/dist/targeted-product-links.js.map','utf8')).x_storeclone_operations;
const additionalSource=readFileSync('shopify-hosted/extensions/additional-data-action/dist/additional-data-action.js');
const additionalOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/additional-data-action/dist/additional-data-action.js.map','utf8')).x_storeclone_operations;
const orderSource=readFileSync('shopify-hosted/extensions/order-audit/dist/order-audit.js');
const orderOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/order-audit/dist/order-audit.js.map','utf8')).x_storeclone_operations;
const recoverySource=readFileSync('shopify-hosted/extensions/order-contact-recovery/dist/order-contact-recovery.js');
const recoveryOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/order-contact-recovery/dist/order-contact-recovery.js.map','utf8')).x_storeclone_operations;
const discountSource=readFileSync('shopify-hosted/extensions/discount-audit/dist/discount-audit.js');
const discountOperationNames=JSON.parse(readFileSync('shopify-hosted/extensions/discount-audit/dist/discount-audit.js.map','utf8')).x_storeclone_operations;
assert.ok(Object.keys(operationNames).length>70);
const translations=Object.fromEntries(['app-home','customer-audit','customer-district-backfill','catalog-audit','targeted-product-links',
 'additional-data-action','order-audit','order-contact-recovery','discount-audit'].map(handle=>[handle,
 JSON.parse(readFileSync(`shopify-hosted/extensions/${handle}/locales/en.default.json`,'utf8'))]));
const auditHash=createHash('sha256').update(JSON.stringify(['https://source.example.com','orders',73])).digest('hex');
const auditTag='scwoo-'+auditHash.slice(0,48);
const orderReferenceTarget={
 __typename:'ProductVariant',id:'gid://shopify/ProductVariant/87',sku:'ORDER-REFERENCE-87',
 product:{id:'gid://shopify/Product/87'},
};
const customerAuditTag='scwoo-'+createHash('sha256').update(JSON.stringify(['https://source.example.com','customers',1])).digest('hex').slice(0,48);
const secondCustomerAuditTag='scwoo-'+createHash('sha256').update(JSON.stringify(['https://source.example.com','customers',2])).digest('hex').slice(0,48);
const districtAddressKey=JSON.stringify(['','','','district fixture road','','dhaka','','bd','1207','']);
const districtValue={version:1,addresses:[['billing','BD-13',createHash('sha256').update(JSON.stringify(districtAddressKey)).digest('hex')]]};
const discountCases=[{id:301,code:'synthetic-exact-coupon',amount:'7.00'},{id:302,code:'synthetic-drift-coupon',amount:'9.00'}]
 .map(row=>({...row,hash:createHash('sha256').update(JSON.stringify(['https://source.example.com','coupons',row.id])).digest('hex')}));
const mediaFilename=(id,extension)=>'storeclone-'+createHash('sha256').update(JSON.stringify(['https://source.example.com','media',id])).digest('hex').slice(0,32)+'.'+extension;
const inlineFilename=mediaFilename(21,'webp'),videoFilename=mediaFilename(22,'mp4');
const bundles={'/bundle.js':source,'/customer-audit.js':customerSource,'/customer-district-backfill.js':districtSource,
 '/catalog-audit.js':catalogSource,'/targeted-product-links.js':targetedLinkSource,'/additional-data-action.js':additionalSource,'/order-audit.js':orderSource,
 '/order-contact-recovery.js':recoverySource,'/discount-audit.js':discountSource};
const server=createServer((req,res)=>{
 if(Object.hasOwn(bundles,req.url)){
  res.writeHead(200,{'Content-Type':'text/javascript'});
  return res.end(bundles[req.url]);
 }
 const script=Object.hasOwn(bundles,req.url+'.js')?req.url+'.js':'/bundle.js';
 res.writeHead(200,{'Content-Type':'text/html'});
 res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><script type="module" src="'+script+'"></script></body></html>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH}:{})});
 const page=await browser.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(({translations,auditTag,orderReferenceTarget,customerAuditTag,secondCustomerAuditTag,districtValue,discountCases,operationNames,customerOperationNames,districtOperationNames,catalogOperationNames,targetedLinkOperationNames,additionalOperationNames,orderOperationNames,recoveryOperationNames,discountOperationNames,inlineFilename,videoFilename})=>{
   // This tests the compiled Preact flow with mocked Shopify host services, not
   // the visual appearance of the real extension-native Admin renderer.
   const messages=translations[location.pathname.slice(1)]??translations['app-home'];
   const writes=[];let saved=null,digest=null,rev=0,history=null,historyDigest=null,historyRev=0,fullRun=null,fullDigest=null,fullRev=0,customer=null;
   const customerAction=location.pathname==='/customer-audit';
   const districtAction=location.pathname==='/customer-district-backfill';
   const catalogAction=location.pathname==='/catalog-audit';
   let cutoverHeadReads=0;
   const targetedLinkAction=location.pathname==='/targeted-product-links';
   const productMetadataFixture=targetedLinkAction&&sessionStorage.getItem('mock-product-metadata-repair')==='yes';
   const additionalAction=location.pathname==='/additional-data-action';
   const historyFixture=JSON.parse(sessionStorage.getItem('mock-migration-history')||'null');
   if(historyFixture){fullRun=historyFixture;fullDigest='migration-history-start'}
   const catalogRecoveryWorkspace=JSON.parse(sessionStorage.getItem('mock-catalog-recovery-workspace')||'null');
   if(catalogRecoveryWorkspace){saved=catalogRecoveryWorkspace;digest='recovery-start'}
   const mappedMode=additionalAction&&sessionStorage.getItem('mock-exact-mapped-preview');
   const splitMappedVariants=mappedMode==='split';
   const mappedPolicySelection=mappedMode==='policy';
   const exactVariantPreview=mappedMode==='variants'||splitMappedVariants||mappedPolicySelection;
   const exactRedirectPreview=mappedMode==='redirects';
   const exactMappedPreview=mappedMode==='yes'||exactVariantPreview||exactRedirectPreview;
   const mappedProductIncludes=[];
   window.__mappedProductIncludes=mappedProductIncludes;
   const customerMigrationFixture=additionalAction&&sessionStorage.getItem('mock-customer-migration')==='yes';
   const customerMigrationContactFields='id,email,billing,shipping';
   const customerMigrationKeys=new Set(['full_run_v2','history_pending_v1','customer_resume_v1']);
   const customerMigrationFields=JSON.parse(sessionStorage.getItem('mock-customer-migration-fields')||'{}');
   const customerMigrationProfiles=JSON.parse(sessionStorage.getItem('mock-customer-migration-profiles')||'[]');
   const customerMigrationOwner='gid://shopify/AppInstallation/1';
   const orderAction=location.pathname==='/order-audit';
   const recoveryAction=location.pathname==='/order-contact-recovery';
   const orderPage=orderAction||recoveryAction;
   const discountAction=location.pathname==='/discount-audit';
   const nativeAudit=customerAction||catalogAction||orderPage||discountAction;
   const storagePrefix=recoveryAction?'mock-order-contact-recovery-storage:':discountAction?'mock-discount-audit-storage:':orderAction?'mock-order-audit-storage:':catalogAction?'mock-catalog-audit-storage:':
    districtAction?'mock-district-backfill-storage:':targetedLinkAction?'mock-targeted-product-links-storage:':customerAction?'mock-audit-storage:':'mock-storage:';
   window.__writes=writes;
   const catalogReads=[],catalogSourceReads=[],wooStamps=[];
   window.__catalogReads=catalogReads;
   window.__catalogSourceReads=catalogSourceReads;
   window.__wooStamps=wooStamps;
   const orderReads=[],orderSourceReads=[],orderExternalReads=[],orderContactIds=[];
   let orderDetailReads=0,censusResumeFirstPageReads=0,orderFilterPartitionReads=0;
   window.__orderReads=orderReads;
   window.__orderSourceReads=orderSourceReads;
   window.__orderExternalReads=orderExternalReads;
   window.__orderContactIds=orderContactIds;
   const discountReads=[];
   window.__discountReads=discountReads;
   const couponSourceReads=[];
   window.__couponSourceReads=couponSourceReads;
   const districtReads=[],districtIncludes=[];
   window.__districtReads=districtReads;
   window.__districtIncludes=districtIncludes;
   const targetedLinks={includes:[],mutations:[],readback:[]};
   window.__targetedLinks=targetedLinks;
   const linkedStockReads=[];
   window.__linkedStockReads=linkedStockReads;
   window.shopify={i18n:{translate(key){if(typeof messages[key]!=='string')throw Error('Missing translation: '+key);return messages[key]}},auth:{idToken:async()=>['header',btoa(JSON.stringify({sub:'fixture-shopify-staff'})),'signature'].join('.')},storage:{get:async k=>JSON.parse(localStorage.getItem(storagePrefix+k)),set:async(k,v)=>localStorage.setItem(storagePrefix+k,JSON.stringify(v)),delete:async k=>localStorage.removeItem(storagePrefix+k)},loading(){},toast:{show(){}},resourcePicker:async()=>undefined,close(){window.__closed=true}};
   window.shopify.extend=(target,init)=>{
     const requested=discountAction?'admin.discount-index.action.render':orderPage?'admin.order-index.action.render':
      catalogAction||targetedLinkAction||additionalAction?'admin.product-index.action.render':customerAction||districtAction?'admin.customer-index.action.render':'admin.app.home.render';
     if(target!==requested)throw Error('Unexpected Shopify extension target '+target);
     return init();
   };
   // Custom-element hosts expose the same public value/checked props. No native UI
   // rendering is claimed here; page and table events are exercised on their hosts.
   for(const name of ['s-page','s-section','s-stack','s-box','s-heading','s-text','s-paragraph','s-button','s-link','s-select','s-option','s-text-field','s-password-field','s-text-area','s-number-field','s-checkbox','s-banner','s-badge','s-table','s-table-header-row','s-table-header','s-table-body','s-table-row','s-table-cell','s-thumbnail','s-search-field','s-divider','s-app-nav','s-spinner','s-modal','s-admin-action']){
     if(customElements.get(name))continue;
     customElements.define(name,class extends HTMLElement{
       connectedCallback(){if(name==='s-modal')this.hidden=true}
       showOverlay(){this.hidden=false}
       hideOverlay(){this.hidden=true}
       get value(){return this.getAttribute('value')||''}set value(v){this.setAttribute('value',String(v))}
       get checked(){return this.hasAttribute('checked')}set checked(v){this.toggleAttribute('checked',!!v)}
       get disabled(){return this.hasAttribute('disabled')}set disabled(v){this.toggleAttribute('disabled',!!v)}
     });
   }
   const original=window.fetch.bind(window);
   const shop={name:'Destination',myshopifyDomain:'destination.myshopify.com',currencyCode:'USD',primaryDomain:{url:'https://destination.myshopify.com'}};
   const products=['dress','coat'].map((handle,i)=>({id:i+1,handle,title:handle==='dress'?'Linen dress':'Cotton coat',vendor:'Brand',product_type:'Clothing',body_html:'<p>Test</p>',options:[{name:'Title'}],variants:[{option1:'Default Title',sku:'SKU-'+i,price:'10.00'}],images:[]}));
   const linkSource={id:87,slug:'legacy-cream',name:'Legacy cream',type:'simple',status:'publish',sku:'LEGACY-87',virtual:false,backorders:'yes',price:'10.00',regular_price:'10.00',
    ...(exactMappedPreview?{price:'12.50',regular_price:'12.50',manage_stock:true,stock_quantity:7}:{})};
   const linkVariant={id:'gid://shopify/ProductVariant/87',sku:linkSource.sku,price:'10.00',compareAtPrice:null,inventoryPolicy:'DENY',
    inventoryItem:{requiresShipping:false,...(exactMappedPreview?{id:'gid://shopify/InventoryItem/87',tracked:true}:{})},selectedOptions:[{name:'Title',value:'Default Title'}]};
   const shippingFixture=sessionStorage.getItem('mock-shipping-preview')==='yes';
   const legacy={id:'gid://shopify/Product/87',handle:targetedLinkAction?'shopify-legacy-cream':linkSource.slug,title:linkSource.name,descriptionHtml:'',vendor:'',productType:'',updatedAt:'before',metafield:shippingFixture||exactMappedPreview?{value:JSON.stringify(['https://source.example.com','woo:87'])}:null,variants:{nodes:[linkVariant],pageInfo:{hasNextPage:false}}};
   const draftRedirect={id:'gid://shopify/Product/89',handle:'draft-cream',status:'DRAFT',metafield:{value:JSON.stringify(['https://source.example.com','woo:89'])}};
   const auditShop={...shop,id:'gid://shopify/Shop/1'},catalogStamp='2026-11-29T08:00:00Z';
   const productMetadataSources=[411,412].map((id,index)=>({id,status:'publish',date_modified_gmt:'2026-11-29T08:00:00',
    short_description:index===0?'<p>First approved excerpt.</p>':'<p>Second approved excerpt.</p>',
    attributes:[index===0?{name:'Texture',options:['Smooth'],variation:false}:{name:'Material',options:['Cotton','Linen'],variation:false},
     {name:'Variant-only size',options:['Synthetic variant XL'],variation:true}]}));
   const productMetadataTargets=productMetadataSources.map(({id})=>({
    id:'gid://shopify/Product/9'+id,handle:'product-metadata-'+id,status:'ACTIVE',
    metafield:{value:JSON.stringify(['https://source.example.com','woo:'+id])},
   }));
   const variantMetadataParent={id:38963,status:'publish',type:'variable',date_modified_gmt:catalogStamp,weight:'100',
    attributes:[{id:9,name:'Size',variation:true,options:['Large','Small']}],variations:[39497,39498]};
   const variantMetadataProduct={id:'gid://shopify/Product/938963',handle:'variant-metadata-parent',status:'ACTIVE',
    metafield:{value:JSON.stringify(['https://source.example.com','woo:'+variantMetadataParent.id])}};
   const variantMetadataSources=['Large','Small'].map((option,index)=>({
    id:variantMetadataParent.variations[index],parent_id:variantMetadataParent.id,status:'publish',date_modified_gmt:catalogStamp,
    sku:'VARIANT-METADATA-'+option.toUpperCase(),attributes:[{id:9,name:'Size',option}],weight:'12',virtual:false,downloadable:false,meta_data:[
     {key:'_wc_gla_mpn',value:'MODEL-'+option.toUpperCase()},{key:'_wc_gla_gtin',value:'001234567890'+(5+index)},
     {key:'_wc_gla_sync_status',value:'Private Google plugin state'},
    ],
   }));
   const variantMetadataTargets=variantMetadataSources.map(({id,sku,attributes})=>({
    id:'gid://shopify/ProductVariant/9'+id,sku,selectedOptions:[{name:'Size',value:attributes[0].option}],product:variantMetadataProduct,
   }));
   const variantMetadataIncludes=[];
   window.__variantMetadataIncludes=variantMetadataIncludes;
   const productMetadataValues=new Map();
   const warehouse='gid://shopify/Location/44',inventoryItem='gid://shopify/InventoryItem/87';
   const mappedStock=new Map([[inventoryItem,2],['gid://shopify/InventoryItem/88',4]]);
   const mappedVariations=[];
   if(exactVariantPreview){
     legacy.options=[{id:'gid://shopify/ProductOption/87',name:'Color'}];
     const sibling={...structuredClone(linkVariant),id:'gid://shopify/ProductVariant/88',sku:'LEGACY-88'};
     sibling.inventoryItem.id='gid://shopify/InventoryItem/88';
     legacy.variants.nodes.push(sibling);
     Object.assign(linkSource,{type:'variable',attributes:[{name:'Color',variation:true}],variations:[871,872]});
     legacy.variants.nodes.forEach((variant,i)=>{
       const color=['Black','Blue'][i];
       variant.selectedOptions=[{name:'Color',value:color}];
       if(splitMappedVariants&&i===0)variant.inventoryItem.requiresShipping=true;
       if(mappedPolicySelection&&i===1)variant.inventoryPolicy='CONTINUE';
       mappedVariations.push({id:linkSource.variations[i],sku:variant.sku,status:'publish',virtual:false,price:'10.00',regular_price:'10.00',
        manage_stock:true,stock_quantity:i===0?7:splitMappedVariants?4:5,stock_status:'instock',backorders:mappedPolicySelection&&i===0?'yes':'no',attributes:[{name:'Color',option:color}]});
     });
   }
   const correctionSku='CORRECT-90',correctionInstall='gid://shopify/AppInstallation/90';
   const retainedGroupsFixture=targetedLinkAction&&sessionStorage.getItem('mock-retained-groups')==='yes';
   const correctionProduct={id:90,parent_id:0,type:'simple',status:'publish',name:'Stock correction fixture',slug:'stock-correction-primary',sku:correctionSku,
    price:'9.00',regular_price:'10.00',virtual:false,manage_stock:true,stock_quantity:0,stock_status:'outofstock',backorders:'no'};
   const buildCorrectionVariants=source=>[source.id,source.id+1].map((id,index)=>({id:'gid://shopify/ProductVariant/'+id,sku:source.sku,
    availableForSale:!!index&&!retainedGroupsFixture,inventoryQuantity:0,inventoryPolicy:'DENY',selectedOptions:[{name:'Title',value:'Default Title'}],
    product:{id:'gid://shopify/Product/'+id,handle:index?source.slug+'-duplicate':source.slug,status:'ACTIVE',metafield:null},
    inventoryItem:{id:'gid://shopify/InventoryItem/'+id,sku:source.sku,tracked:!index||retainedGroupsFixture,requiresShipping:true,trackedEditable:{locked:false},
     inventoryLevels:{nodes:[{id:'gid://shopify/InventoryLevel/44?inventory_item_id='+id,isActive:true,location:{id:warehouse,isActive:true},
      quantities:['available','committed','damaged','incoming','on_hand','quality_control','reserved','safety_stock'].map(name=>({name,quantity:0}))}],
      pageInfo:{hasNextPage:false,endCursor:null}}}}));
   const correctionVariants=buildCorrectionVariants(correctionProduct);
   const correctionGroups=[{source:correctionProduct,variants:correctionVariants}];
   if(retainedGroupsFixture){
     const source={...correctionProduct,id:92,name:'Second stock correction fixture',slug:'stock-correction-second',sku:'CORRECT-92'};
     correctionGroups.push({source,variants:buildCorrectionVariants(source)});
   }
   const findCorrectionGroup=(ids)=>correctionGroups.find(({variants})=>JSON.stringify(ids)===JSON.stringify(variants.map(row=>row.id)));
   const exactCount=count=>({count,precision:'EXACT'}),exactOne=exactCount(1);
   const closedPage=nodes=>({nodes,pageInfo:{hasNextPage:false}}),emptyPage=closedPage([]);
   const variantWeightTarget={...variantMetadataTargets[0],price:'10.00',compareAtPrice:null,inventoryPolicy:'DENY',inventoryQuantity:4,
    barcodes:closedPage([{value:'0012345678905'}]),inventoryItem:{id:'gid://shopify/InventoryItem/939497',tracked:true,requiresShipping:true,
     measurement:{weight:{value:0,unit:'KILOGRAMS'}},variants:closedPage([{id:variantMetadataTargets[0].id}])}};
   const auditCategory={id:3,name:'Audit category',slug:'audit-category',description:'',image:null,count:1};
   const includesAuditCollections=()=>sessionStorage.getItem('mock-audit-collections')==='yes';
   const zeroStockPreview=()=>sessionStorage.getItem('mock-zero-stock-preview')==='yes';
   const catalogProduct={...legacy,updatedAt:catalogStamp,publishedAt:catalogStamp,status:'ACTIVE',variantsCount:exactOne,tags:[],productType:auditCategory.name,
    options:[{name:'Color',position:1,optionValues:[{name:'Pink'}]}],metafield:{value:JSON.stringify(['https://source.example.com','woo:87'])},
    metafields:emptyPage,media:emptyPage};
   const catalogVariant={...linkVariant,updatedAt:catalogStamp,barcode:null,barcodes:emptyPage,availableForSale:true,taxable:true,
    product:{id:catalogProduct.id,updatedAt:catalogStamp},selectedOptions:[{name:'Color',value:'Pink'}],
    inventoryItem:{id:inventoryItem,tracked:true,requiresShipping:true},metafields:emptyPage,media:emptyPage};
   const storefrontOrigin='https://catalog.example.com',storefrontColors=['Pink','Blue'];
   let storefrontRequested=false;
   const storefrontProduct={...catalogProduct,vendor:'Fixture brand',variantsCount:exactCount(2),
    options:[{name:'Color',position:1,optionValues:storefrontColors.map(name=>({name}))}],
    onlineStoreUrl:'https://destination.myshopify.com/products/'+catalogProduct.handle,metafield:{value:JSON.stringify([storefrontOrigin,'401'])}};
   const storefrontVariants=storefrontColors.map((color,i)=>({...catalogVariant,
    id:'gid://shopify/ProductVariant/'+(200+i),sku:'PUBLIC-'+i,price:(10+i)+'.00',selectedOptions:[{name:'Color',value:color}],
    inventoryItem:{...catalogVariant.inventoryItem,id:'gid://shopify/InventoryItem/'+(200+i),tracked:false}}));
   const publicProduct={id:401,handle:storefrontProduct.handle,title:storefrontProduct.title,vendor:storefrontProduct.vendor,
    product_type:storefrontProduct.productType,tags:[],body_html:'',published_at:catalogStamp,options:[{name:'Color'}],images:[],
    variants:storefrontVariants.map((row,i)=>({id:501+i,sku:row.sku,option1:storefrontColors[i],price:row.price,
      barcode:null,compare_at_price:null,available:true,taxable:true,requires_shipping:true,featured_image:null}))};
   const navApp={id:'gid://shopify/AppInstallation/1',accessScopes:[{handle:'read_online_store_navigation'}]};
   const redirectPath='/product/legacy-cream';
   const redirectRows=[{id:'gid://shopify/UrlRedirect/9',path:redirectPath,target:'/products/'+catalogProduct.handle},
    {id:'gid://shopify/UrlRedirect/10',path:'/external',target:'https://private.example.com/?token=redact-fixture'}];
   const spareWooProduct={...linkSource,id:88,slug:'other-member',name:'Other fixture product',sku:'MEMBER-88',
    date_modified_gmt:catalogStamp.slice(0,-1),description:'',categories:[],brands:[],tags:[],tax_status:'taxable',
    manage_stock:true,stock_quantity:7,stock_status:'instock',backorders:'no'};
   const spareShopifyProduct={...catalogProduct,id:'gid://shopify/Product/88',handle:spareWooProduct.slug,title:spareWooProduct.name,productType:'',
    options:[{name:'Title',position:1,optionValues:[{name:'Default Title'}]}],metafield:{value:JSON.stringify(['https://source.example.com','woo:88'])}};
   const spareInventory='gid://shopify/InventoryItem/88',spareShopifyVariant={...catalogVariant,id:'gid://shopify/ProductVariant/88',sku:spareWooProduct.sku,
    product:{id:spareShopifyProduct.id,updatedAt:catalogStamp},selectedOptions:linkVariant.selectedOptions,inventoryItem:{...catalogVariant.inventoryItem,id:spareInventory}};
   const includedCollection={id:'gid://shopify/Collection/3',handle:auditCategory.slug,title:auditCategory.name,descriptionHtml:'',image:null,
    updatedAt:catalogStamp,sortOrder:'MANUAL',ruleSet:null,sources:[],metafield:{value:JSON.stringify(['https://source.example.com','woo:category:3'])},
    productsCount:exactOne,products:closedPage([{id:spareShopifyProduct.id}])};
   const storefrontCollection={...includedCollection,metafield:{value:JSON.stringify([storefrontOrigin,'8'])},
    products:closedPage([{id:storefrontProduct.id}])};
   const storefrontTerminalStatus=()=>Number(sessionStorage.getItem('mock-storefront-terminal-status'));
   const couponExpiry='2090-02-01T17:00:00';
   const coupons=discountCases.map(({id,code,amount})=>({
    id,code,discount_type:'percent',amount,date_expires_gmt:couponExpiry,usage_count:0,individual_use:true,product_ids:[],excluded_product_ids:[],
    usage_limit:1,usage_limit_per_user:0,limit_usage_to_x_items:0,free_shipping:false,product_categories:[],excluded_product_categories:[],
    exclude_sale_items:false,minimum_amount:'0.00',maximum_amount:'0.00',email_restrictions:[]
   }));
   const discounts=discountCases.map(({id,code,hash})=>({id:'gid://shopify/DiscountCodeNode/'+id,discount:{
    __typename:'DiscountCodeBasic',tags:['scwoo-'+hash.slice(0,48),'storeclone-original-expiry-'+couponExpiry.slice(0,10)],
    status:'SCHEDULED',startsAt:'2099-01-01T00:00:00Z',endsAt:null,asyncUsageCount:0,usageLimit:1,appliesOncePerCustomer:false,
    codes:closedPage([{code:code.toUpperCase()}]),minimumRequirement:null,context:{__typename:'DiscountBuyerSelectionAll'},
    combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false},
    customerGets:{items:{__typename:'AllDiscountItems'},value:{__typename:'DiscountPercentage',percentage:0.07}}
   }}));
   discounts.push({id:'gid://shopify/DiscountCodeNode/303',discount:{...discounts[0].discount,
    tags:['scwoo-'+'0'.repeat(48)],codes:closedPage([{code:'synthetic-unlinked-coupon'}])}});
   const isLinkFixture=()=>additionalAction;
   const isCollectionFixture=()=>isLinkFixture()&&sessionStorage.getItem('mock-collection-preview')==='yes';
   const verifiedMembersFixture=isCollectionFixture()&&sessionStorage.getItem('mock-verified-collection-members')==='yes';
   const brandMembersFixture=verifiedMembersFixture&&sessionStorage.getItem('mock-brand-collection-members')==='yes';
   const collectionMutations=[];
   window.__collectionMutations=collectionMutations;
   const exactOrderPilotFixture=additionalAction&&sessionStorage.getItem('mock-exact-order-pilot')==='yes';
   const exactCouponImport=additionalAction&&sessionStorage.getItem('mock-exact-coupon-import')==='yes';
   const isOrderAuditFixture=()=>orderPage||exactOrderPilotFixture||isLinkFixture()&&sessionStorage.getItem('mock-order-audit')==='yes';
   const customerAuditProfile={id:'gid://shopify/Customer/101',updatedAt:'2026-12-01T00:00:00Z',firstName:'Test',lastName:'Changed',tags:[customerAuditTag],defaultEmailAddress:{emailAddress:'fixture@example.com'},
    addressesV2:closedPage([{id:'gid://shopify/MailingAddress/101',address1:'District Fixture Road',city:'Dhaka',countryCodeV2:'BD',zip:'1207'}]),wooDistricts:null};
   const districtProfiles=[
    {...customerAuditProfile,defaultAddress:{id:'gid://shopify/MailingAddress/101'}},
    {...customerAuditProfile,id:'gid://shopify/Customer/102',tags:[secondCustomerAuditTag],defaultEmailAddress:{emailAddress:'other-district@example.test'},
     defaultAddress:{id:'gid://shopify/MailingAddress/102'},addressesV2:closedPage([{
      ...customerAuditProfile.addressesV2.nodes[0],id:'gid://shopify/MailingAddress/102',address1:'Other District Fixture Road'
     }])}
   ];
   const isCutover=()=>location.pathname==='/cutover';
   let wordpressPage=null;
   const money=amount=>({shopMoney:{amount,currencyCode:'USD'}});
   const auditIdentity={id:'gid://shopify/Order/73',tags:[],sourceIdentifier:auditTag};
   const orderUpdated='2026-11-30T12:00:00Z';
   const indexedTotal={...money('10.00'),presentmentMoney:{amount:'10.00',currencyCode:'USD'}};
   const indexedOrder={...auditIdentity,name:'#73',updatedAt:orderUpdated,processedAt:'2020-01-01T12:00:00Z',
    totalPriceSet:indexedTotal,currentTotalPriceSet:indexedTotal};
   const referenceOrder={id:indexedOrder.id,updatedAt:orderUpdated};
   const referenceLine=(id,quantity,currentQuantity,unfulfilledQuantity,product,variant)=>({
    id:'gid://shopify/LineItem/'+id,sku:orderReferenceTarget.sku,quantity,currentQuantity,unfulfilledQuantity,product,variant,
   });
   const referenceLines=[
    referenceLine(730,3,2,1,orderReferenceTarget.product,{id:orderReferenceTarget.id,product:orderReferenceTarget.product}),
    referenceLine(731,7,7,7,null,null),
    referenceLine(732,5,5,5,orderReferenceTarget.product,{id:'gid://shopify/ProductVariant/88',product:orderReferenceTarget.product}),
   ];
   const importedOrderReference={...indexedOrder,tags:['storeclone-woocommerce',auditTag],customAttributes:[{key:'WooCommerce order number',value:'73'}]};
   const contactPreview=()=>recoveryAction||orderAction&&sessionStorage.getItem('mock-order-contact-preview')==='yes';
   const historicalScopes=['read_orders','read_all_orders','read_products','read_customers'].map(handle=>({handle}));
   const historyAccessFixture=()=>sessionStorage.getItem('mock-history-access');
   const historyAccessReads=[];
   window.__historyAccessReads=historyAccessReads;
   const orderCatalogProduct={...legacy,metafield:orderAction?catalogProduct.metafield:legacy.metafield};
   const extraProduct={id:'gid://shopify/Product/88',handle:'new-member',metafield:{value:JSON.stringify(['https://source.example.com','woo:88'])}};
   const collectionProducts=[{...legacy,metafield:{value:JSON.stringify(['https://source.example.com','woo:87'])}},extraProduct];
   const oneCollection={id:'gid://shopify/Collection/88',handle:'sample',updatedAt:'before',metafield:{value:JSON.stringify(['https://source.example.com',brandMembersFixture?'woo:brand:3':'woo:category:3'])}};
   const collectionMembers=[{id:legacy.id},...(verifiedMembersFixture?[{id:'gid://shopify/Product/97'}]:[])];
   const initialCollectionMemberCount=collectionMembers.length;
   const inlineSource={id:21,media_type:'image',mime_type:'image/webp',source_url:'https://source.example.com/wp-content/uploads/guide.webp',alt_text:'Attachment title'};
   const inlineUrl='https://cdn.shopify.com/s/files/1/1234/files/'+inlineFilename+'?v=72';
   const inlineOriginal='https://cdn.shopify.com/s/files/1/1234/files/'+inlineFilename+'?signed=mock';
   const auditPage={id:'gid://shopify/Page/12',__typename:'Page',handle:'wp-guide',title:'WP guide & care',isPublished:false,templateSuffix:null,
    body:'<p><a href="https://source.example.com/help/">Help</a></p><img src="'+inlineUrl+'" alt="Texture">'};
   const readyImage={id:'gid://shopify/MediaImage/21',__typename:'MediaImage',image:{url:inlineUrl},alt:inlineSource.alt_text,fileStatus:'READY',updatedAt:'2026-11-30T00:00:00Z',
    imageMimeType:'image/webp',imageOriginalSource:{url:inlineOriginal,fileSize:8}};
   const readyVideo={id:'gid://shopify/Video/22',__typename:'Video',filename:videoFilename,alt:'Guide clip',fileStatus:'READY',status:'READY',updatedAt:catalogStamp,
    originalSource:{mimeType:'video/mp4'},sources:[{mimeType:'video/mp4',url:'https://cdn.shopify.com/videos/c/vp/fixture.mp4'}]};
   const wooAliasReads=[];
   window.__wooAliasReads=wooAliasReads;
   window.fetch=async(input,opts)=>{
     const url=String(input);
     if(localStorage.getItem('mock-woo-api-route')&&url.includes('/wp-json/wc/v3/')){
       const endpoint=new URL(url);
       if(endpoint.origin!=='https://legacy.source.example.com'||opts?.redirect!=='error'||
          !new Headers(opts?.headers).get('Authorization')?.startsWith('Basic '))throw Error('Woo API traffic did not stay on the approved route');
       wooAliasReads.push(endpoint.pathname);
     }
     if(orderAction&&url.startsWith('https://'))orderExternalReads.push(url);
     if(url===inlineOriginal||url===inlineSource.source_url){
       if(opts?.credentials!=='omit'||opts.redirect!=='error'||opts.mode!=='cors')throw Error('Unexpected image verification request');
       return new Response('original');
     }
     if(url.startsWith('shopify:admin/')){
       const {query:document,variables}=JSON.parse(opts.body);let data;
       // Order Audit augments the compiled money read with its three receipt fields.
       const auditReceiptPrefix='order(id:$id){parentReceiptType:metafield(namespace:"$app",key:"woo_order_parent_only_items"){type} retiredReceiptType:metafield(namespace:"$app",key:"woo_order_retired_items"){type} wooAddressDistricts:metafield(namespace:"$app",key:"woo_order_address_districts"){type jsonValue} ';
       const indexedDocument=orderAction?document.replace(auditReceiptPrefix,'order(id:$id){'):document;
       const name=(recoveryAction?recoveryOperationNames:discountAction?discountOperationNames:orderAction?orderOperationNames:catalogAction?catalogOperationNames:
        targetedLinkAction?targetedLinkOperationNames:additionalAction?additionalOperationNames:districtAction?districtOperationNames:customerAction?customerOperationNames:operationNames)[indexedDocument];
       const query=!name?document:document.startsWith('{')?'query '+name+document:
        document.replace(/^(query|mutation)(?: \w+)?/,'$1 '+name);
       if(historyFixture&&additionalAction&&!/^query\b/.test(query))throw Error('Migration history attempted a write');
       if(verifiedMembersFixture&&query.startsWith('mutation '))collectionMutations.push(/^mutation (\w+)/.exec(query)?.[1]);
       if((nativeAudit||exactMappedPreview&&!exactVariantPreview)&&(!/^\s*(?:query(?=[\s({])|\{)/.test(document)||/\b(?:mutation|subscription)\b/.test(document))){
         writes.push({unexpectedMutation:true});throw Error('Native audit admitted a non-query operation');
       }
       if(exactMappedPreview&&/^query (?:Destination|CollectionHandles)\b/.test(query))throw Error('Exact mapped preview read an unrelated destination index');
       if(districtAction&&!/^query\b/.test(query)&&!/^mutation StoreCloneDistrictBackfill\b/.test(query)){
         writes.push({unexpectedMutation:true});throw Error('District action admitted an unrelated write');
       }
       if(targetedLinkAction&&!/^query\b/.test(query)){
         targetedLinks.mutations.push({name:/^mutation (\w+)/.exec(query)?.[1],fields:variables.fields});
         if(!/^mutation StoreCloneLinkSource\b/.test(query)&&
            !/^mutation StoreCloneEnableDuplicateTracking\b/.test(query)&&
            !(productMetadataFixture&&/^mutation StoreClone(?:SaveProductMetadata|FillVariantWeights)\b/.test(query))&&
            !(/^mutation WriteAppField\b/.test(query)&&variables.fields?.[0]?.key==='history_pending_v1'))throw Error('Targeted links admitted an unrelated write');
       }
       if(catalogAction&&/^query StoreClone(?:Catalog|Collection|Redirect|StockAudit|TargetedStock|StockTracking)/.test(query))catalogReads.push({name:/^query (\w+)/.exec(query)[1],variables});
       if(orderAction)orderReads.push(/^query (\w+)/.exec(query)?.[1]);
       if(discountAction&&query.startsWith('query DiscountAudit'))discountReads.push(/^query (\w+)/.exec(query)[1]);
       if(query.startsWith('query HostedIdentity')||query.startsWith('query Destination')||query.startsWith('query FullStoreIdentity'))data={shop};
       else if(catalogAction&&/^query StoreClone(?:CatalogAuditTarget|StockAuditTarget)\b/.test(query))data={shop:auditShop};
       else if(catalogAction&&query.startsWith('query StoreCloneTargetedStockOwners')){
         if(variables.location!==warehouse||variables.q!=='sku:"LEGACY-87"'||variables.first!==100)throw Error('Unexpected stock owner lookup');
         const location={id:warehouse,name:'Audit warehouse',isActive:true};
         const owner={...catalogVariant,inventoryQuantity:12,product:{id:catalogProduct.id,handle:catalogProduct.handle,status:'ACTIVE'},
           inventoryItem:{...catalogVariant.inventoryItem,inventoryLevel:{location:{id:warehouse},quantities:[{name:'available',quantity:7}]}}};
         const duplicate={...owner,id:'gid://shopify/ProductVariant/88',inventoryQuantity:0,
           product:{id:'gid://shopify/Product/88',handle:'other-copy',status:'ACTIVE'},
           inventoryItem:{id:'gid://shopify/InventoryItem/88',tracked:false,requiresShipping:zeroStockPreview(),inventoryLevel:null}};
         data={shop:auditShop,location,productVariants:closedPage([owner,duplicate])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneStockTrackingEvidence')){
         if(JSON.stringify(variables.ids)!==JSON.stringify(['gid://shopify/ProductVariant/88'])||!/includeInactive\s*:\s*true/.test(query))throw Error('Unexpected stock tracking targets');
         const quantities=['available','on_hand','committed','incoming','reserved','damaged','safety_stock','quality_control'].map(name=>({name,quantity:0}));
         const level={id:'gid://shopify/InventoryLevel/91?inventory_item_id=88',isActive:true,location:{id:warehouse,isActive:true},quantities};
         data={shop:auditShop,nodes:[{...catalogVariant,id:'gid://shopify/ProductVariant/88',inventoryQuantity:0,
           product:{id:'gid://shopify/Product/88',handle:'other-copy',status:'ACTIVE',metafield:null},
           inventoryItem:{id:'gid://shopify/InventoryItem/88',sku:catalogVariant.sku,tracked:false,requiresShipping:true,trackedEditable:{locked:false},inventoryLevels:closedPage([level])}}]};
       }
       else if(catalogAction&&/^query StoreClone(?:ContentAuditTarget|WordPressMediaShop)\b/.test(query))data={shop:auditShop};
       else if(catalogAction&&query.startsWith('query StoreCloneContentAuditBlogs'))data={blogs:closedPage([])};
       else if(catalogAction&&query.startsWith('query StoreCloneContentAuditFields')){
         if(JSON.stringify(variables.ids)!==JSON.stringify([auditPage.id]))throw Error('Unexpected WordPress content detail lookup');
         data={shop:auditShop,nodes:[auditPage]};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneWordPressFileUpper')){
         if(variables.filter!=='')throw Error('Unexpected Shopify file upper bound');
         data={shop:auditShop,files:closedPage([{id:readyVideo.id,updatedAt:readyVideo.updatedAt}])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneWordPressFileIndex')){
         if(variables.first!==50||variables.filter!=='id:<=22')throw Error('Unexpected Shopify file index request');
         const {imageOriginalSource,...indexImage}=readyImage;
         data={shop:auditShop,files:closedPage([indexImage,readyVideo])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneWordPressImageOriginal')){
         if(variables.id!==readyImage.id)throw Error('Unexpected Shopify original image request');
         data={shop:auditShop,node:readyImage};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneWordPressFiles')){
         const matches=new Map([[inlineFilename,readyImage],[videoFilename,readyVideo]]);
         data={shop:auditShop};
         for(const [key,filter] of Object.entries(variables))if(/^q\d+$/.test(key)){
           const index=key.slice(1);
           if(!variables['on'+index]||!filter.startsWith('filename:'))throw Error('Unexpected WordPress file lookup');
           const names=filter.split(' OR ').map(part=>JSON.parse(part.slice('filename:'.length)));
           data['f'+index]=closedPage(names.map(name=>matches.get(name)).filter(Boolean));
         }
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogCounts')){
         const count=includesAuditCollections()?exactCount(2):exactOne;
         const productCount=storefrontRequested?exactOne:count;
         data={shop:auditShop,productsCount:productCount,productVariantsCount:storefrontRequested?exactCount(2):count,
          onlinePublished:productCount,onlineUnpublished:exactCount(0)};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogPublication')){
         if(!['published_status:published','published_status:unpublished'].includes(variables.filter))throw Error('Unexpected product publication filter');
         const products=storefrontRequested?[storefrontProduct]:includesAuditCollections()?[catalogProduct,spareShopifyProduct]:[catalogProduct];
         data={shop:auditShop,products:closedPage(variables.filter==='published_status:published'?products:[])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogProducts')){
         const product=sessionStorage.getItem('mock-legacy-catalog')==='yes'?{...catalogProduct,metafield:null}:catalogProduct;
         data={shop:auditShop,products:closedPage(storefrontRequested?[storefrontProduct]:includesAuditCollections()?[product,spareShopifyProduct]:[product])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogVariants')){
         data={shop:auditShop,productVariants:closedPage(storefrontRequested?storefrontVariants:includesAuditCollections()?[catalogVariant,spareShopifyVariant]:[catalogVariant])};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneRedirectCounts')){
         data={shop:auditShop,currentAppInstallation:navApp,urlRedirectsCount:exactCount(redirectRows.length)};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneRedirectCensus')){
         if(variables.filter!==null||variables.first!==200)throw Error('Unexpected redirect census page');
         data={shop:auditShop,currentAppInstallation:navApp,urlRedirects:closedPage(redirectRows)};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogLocation')){
         if(variables.location!==warehouse)throw Error('Unexpected catalog location');
         data={shop:auditShop,location:{id:warehouse}};
       }
       else if(catalogAction&&query.startsWith('query StoreCloneCatalogInventory')){
         const ids=includesAuditCollections()?[inventoryItem,spareInventory]:[inventoryItem];
         if(variables.location!==warehouse||JSON.stringify(variables.ids)!==JSON.stringify(ids))throw Error('Unexpected available inventory lookup');
         data={shop:auditShop,nodes:ids.map(id=>({id,tracked:true,inventoryLevel:{location:{id:warehouse},quantities:[{name:'available',quantity:7}]}}))};
       }
       else if(catalogAction&&includesAuditCollections()&&query.startsWith('query StoreCloneCollectionCounts')){
         if(sessionStorage.getItem('mock-collection-unavailable')==='yes')throw Error('Fixture Shopify collection scan unavailable');
         data={shop:auditShop,collectionsCount:exactOne,onlinePublished:exactOne,onlineUnpublished:exactCount(0)};
       }
       else if(catalogAction&&includesAuditCollections()&&query.startsWith('query StoreCloneCollectionCensus')){
         data={shop:auditShop,collections:closedPage([storefrontRequested?storefrontCollection:includedCollection])};
       }
       else if(catalogAction&&includesAuditCollections()&&query.startsWith('query StoreCloneCollectionPublication')){
         const {id,updatedAt,productsCount}=includedCollection;
         if(!['published_status:published','published_status:unpublished'].includes(variables.filter))throw Error('Missing collection publication filter');
         data={shop:auditShop,collections:closedPage(variables.filter==='published_status:published'?[{id,updatedAt,productsCount}]:[])};
       }
       else if((orderAction||isOrderAuditFixture())&&query.startsWith('query StoreCloneOrderIndexCount')){
         data={shop:auditShop,ordersCount:exactOne,currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:historicalScopes}};
       }
       else if(orderAction&&(query.startsWith('query StoreCloneOrderReferenceShop')||query.startsWith('query StoreCloneOrderIdentityShop'))){
         data={shop:auditShop};
       }
       else if(orderAction&&query.startsWith('query StoreCloneOrderReferenceTargets')){
         if(JSON.stringify(variables.ids)!==JSON.stringify([orderReferenceTarget.id]))throw Error('Unexpected Shopify variant lookup');
         data={shop:auditShop,nodes:[orderReferenceTarget]};
       }
       else if(orderAction&&query.startsWith('query StoreCloneOrderReferenceCensus')){
         if(variables.first!==250||variables.after!==null)throw Error('Unexpected Shopify order reference page');
         data={shop:auditShop,orders:{nodes:[referenceOrder],pageInfo:{hasNextPage:false,endCursor:null}}};
       }
       else if(orderAction&&query.startsWith('query StoreCloneOrderReferenceLines')){
         if(JSON.stringify(variables.ids)!==JSON.stringify([referenceOrder.id]))throw Error('Unexpected Shopify order line lookup');
         data={shop:auditShop,nodes:[{__typename:'Order',...referenceOrder,lineItems:{nodes:referenceLines,pageInfo:{hasNextPage:false,endCursor:null}}}]};
       }
       else if((orderAction||isOrderAuditFixture())&&query.startsWith('query StoreCloneOrderIndexPage')){
         if(variables.first!==250||variables.after!==null)throw Error('Unexpected Shopify historical order page');
         data={shop:auditShop,orders:{nodes:[indexedOrder],pageInfo:{hasNextPage:false}}};
       }
       else if(isOrderAuditFixture()&&query.startsWith('query StoreCloneOrderMarkerPage')){
         if(variables.first!==250||variables.after!==null)throw Error('Unexpected Shopify marker page');
         const {id,updatedAt,name,sourceIdentifier,tags}=indexedOrder;
         data={shop:auditShop,orders:closedPage([{id,updatedAt,name,sourceIdentifier,tags}])};
       }
       else if(recoveryAction&&query.startsWith('query StoreCloneContactRecoveryPermissions')){
         data={shop,currentAppInstallation:{accessScopes:[...historicalScopes,{handle:'write_orders'}]}};
       }
       else if(orderPage&&query.startsWith('query ImportedOrderReferencesCount')){
         if(variables.filter!=='tag:storeclone-woocommerce')throw Error('Targeted audit did not limit Shopify reads to imported orders');
         data={shop:auditShop,ordersCount:exactOne,currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:historicalScopes}};
       }
       else if(orderPage&&query.startsWith('query ImportedOrderReferencesPage')){
         if(variables.filter!=='tag:storeclone-woocommerce'||variables.after!==null)throw Error('Unexpected Shopify imported-order references page');
         data={shop:auditShop,orders:closedPage([importedOrderReference])};
       }
       else if(orderPage&&query.startsWith('query StoreCloneOrderContactOrders')){
         if(!contactPreview()||JSON.stringify(variables.ids)!==JSON.stringify([importedOrderReference.id]))throw Error('Unexpected orders requested for contact review');
         orderContactIds.push(variables.ids);
         data={nodes:[{...importedOrderReference,currencyCode:'USD',presentmentCurrencyCode:'USD',cancelledAt:null,closed:false,closedAt:null,
          displayFinancialStatus:'PAID',displayFulfillmentStatus:'UNFULFILLED',totalTaxSet:money('0.00'),currentTotalTaxSet:money('0.00'),
          totalReceivedSet:money('10.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('10.00'),phone:null,billingAddress:null,shippingAddress:null,
          email:'fixture-buyer@example.com',customer:{id:'gid://shopify/Customer/90',defaultEmailAddress:{emailAddress:'fixture-buyer@example.com'},tags:[]},
          transactionsCount:exactOne,transactions:[{kind:'SALE',status:'SUCCESS',gateway:'WooCommerce',processedAt:'2020-01-01T12:05:00Z',amountSet:money('10.00')}]}]};
       }
       else if(discountAction&&query.startsWith('query DiscountAuditShop'))data={shop:auditShop,currentAppInstallation:{accessScopes:[{handle:'read_discounts'}]}};
       else if(discountAction&&query.startsWith('query DiscountAuditDestination')){
         if(variables.after!==null)throw Error('Unexpected discount pagination cursor');
         data={discountNodes:closedPage(discounts)};
       }
       else if((query.startsWith('query ReadAppField')&&variables.key==='workspace_v1'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:saved?{value:JSON.stringify(saved),compareDigest:digest}:null}};
       else if(additionalAction&&catalogRecoveryWorkspace&&query.startsWith('query StoreCloneArchiveCheck')){
        const row=saved.active.rows.find(row=>row.id===variables.id);
        if(!row)throw Error('Unexpected draft archive read');
        data={product:{...row,status:'DRAFT',metafield:{value:JSON.stringify([saved.active.origin,row.sourceId])}}};
       }
       else if(additionalAction&&catalogRecoveryWorkspace&&query.startsWith('mutation StoreCloneArchive')){
        const row=saved.active.rows.find(row=>row.id===variables.product.id);
        if(row?.state!=='archive_started'||variables.product.status!=='ARCHIVED')throw Error('Expected checked archive claim');
        writes.push({archived:row.id});
        data={productUpdate:{product:{id:row.id,status:'ARCHIVED'},userErrors:[]}};
       }
       else if((query.startsWith('query ReadAppField')&&variables.key==='woo_connection_v1'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:JSON.parse(localStorage.getItem('mock-woo-connection'))}};
       else if(query.startsWith('query ReadAppField')&&variables.key==='woo_api_route_v1')data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:JSON.parse(localStorage.getItem('mock-woo-api-route'))}};
       else if((query.startsWith('mutation WriteAppField')&&variables.fields[0].key==='woo_connection_v1')){const {value,compareDigest}=variables.fields[0];if(compareDigest!==(JSON.parse(localStorage.getItem('mock-woo-connection'))?.compareDigest??null))throw Error('Woo digest mismatch');const metafield={value,compareDigest:value};localStorage.setItem('mock-woo-connection',JSON.stringify(metafield));data={metafieldsSet:{metafields:[metafield],userErrors:[]}}}
       else if((query.startsWith('mutation WriteAppField')&&variables.fields[0].key==='workspace_v1')){const f=variables.fields[0];if(f.compareDigest!==digest)throw Error('Checkpoint digest mismatch');saved=JSON.parse(f.value);window.__saved=saved;digest='r'+(++rev);data={metafieldsSet:{metafields:[{compareDigest:digest}],userErrors:[]}}}
       else if(query.startsWith('query HistoryPermissions'))data={shop,currentAppInstallation:{id:customerMigrationOwner,accessScopes:orderAction?
        historicalScopes.filter(scope=>historyAccessFixture()!=='missing-scope'||scope.handle!=='read_all_orders'):
        ['write_customers','write_products','read_orders','read_all_orders','write_content',...(exactCouponImport?['write_discounts']:[]),...(exactMappedPreview?['write_inventory']:[]),...(exactRedirectPreview?['write_online_store_navigation']:[]),...(isCutover()||exactOrderPilotFixture?['write_orders']:[])].map(handle=>({handle}))}};
       else if(exactCouponImport&&query.startsWith('query HistoryCoupon'))data={codeDiscountNodeByCode:null};
       else if(exactCouponImport&&query.startsWith('query MappedCoupon'))data={codeDiscountNodes:closedPage([])};
       else if(orderAction&&query.startsWith('query HistoricalOrderAccess')){
        if(!query.replace(/[\s,]/g,'').includes('orders(first:1sortKey:CREATED_ATquery:$q){nodes{createdAt}}')||
           !/^created_at:<'[\dT:.Z-]+'$/.test(variables.q))throw Error('Unexpected access verification query');
        historyAccessReads.push(variables.q);
        data={orders:{nodes:historyAccessFixture()==='empty'?[]:[{createdAt:'2020-01-01T00:00:00.000Z'}]}};
       }
       else if(query.startsWith('query WooReconcilePages'))data={pages:closedPage(catalogAction?[auditPage]:wordpressPage?[wordpressPage]:[])};
       else if(query.startsWith('query WooReconcileArticles'))data={articles:closedPage([])};
       else if(query.startsWith('query WooMediaLookup')){
         if(variables.q!=='filename:"'+inlineFilename+'"')throw Error('Unexpected inline image lookup');
         data={files:closedPage([readyImage])};
       }
       else if(query.startsWith('mutation HistoryContentCreate')){
         const {input}=variables;
         const body='<p><a href="https://source.example.com/help/">Help</a></p><img src="'+inlineUrl+'" alt="Texture">';
         if(!history?.pending||input.handle!=='wp-guide'||input.title!=='WP guide & care'||input.isPublished!==false||input.body!==body)throw Error('Unexpected WordPress draft');
         const [metafield]=input.metafields;
         if(metafield.namespace!=='$app'||metafield.key!=='storeclone_source_identity'||metafield.type!=='json'||!/^[a-f0-9]{64}$/.test(JSON.parse(metafield.value)))throw Error('Missing WordPress source marker');
         wordpressPage={...input,metafield,id:'gid://shopify/Page/12',__typename:'Page'};
         writes.push({page:input.handle});
         data={pageCreate:{page:wordpressPage,userErrors:[]}};
       }
       else if(query.startsWith('query WooReconcileContent'))data={node:wordpressPage?.id===variables.id?wordpressPage:null};
       else if(query.startsWith('query OrderDuplicateIdentity')&&isOrderAuditFixture()){
         if(!exactOrderPilotFixture&&!variables.q.includes(auditTag))throw Error('Unexpected WooCommerce order identity');
         data={orders:closedPage(exactOrderPilotFixture?[]:[auditIdentity])};
       }
       else if(exactOrderPilotFixture&&query.startsWith('query OrderDuplicateLegacy'))data={orders:closedPage([])};
       else if(query.startsWith('query ImportedOrderMoney')&&isOrderAuditFixture())data={order:{...auditIdentity,updatedAt:orderUpdated,processedAt:'2020-01-01T12:00:00Z',closedAt:'2020-01-02T12:00:00Z',currencyCode:'USD',presentmentCurrencyCode:'USD',displayFinancialStatus:'PENDING',displayFulfillmentStatus:'FULFILLED',totalPriceSet:money('10.00'),totalTaxSet:money('0.00'),currentTotalPriceSet:money('10.00'),currentTotalTaxSet:money('0.00'),totalReceivedSet:money('0.00'),totalRefundedSet:money('0.00'),netPaymentSet:money('0.00'),transactionsCount:{count:0,precision:'EXACT'},transactions:[],customer:null,billingAddress:null,lineItems:{nodes:[{variant:null}],pageInfo:{hasNextPage:false}}}};
       else if(query.startsWith('query OrderLineAudit')&&isOrderAuditFixture())data={order:{id:auditIdentity.id,updatedAt:orderUpdated,discountCodes:[],shippingLines:{nodes:[],pageInfo:{hasNextPage:false}},lineItems:{nodes:[{title:linkSource.name,quantity:1,currentQuantity:1,sku:linkSource.sku,requiresShipping:true,variant:null,customAttributes:[{key:'WooCommerce product ID',value:'87'},{key:'WooCommerce variation ID',value:''},{key:'Original subtotal',value:'10.00'}],originalTotalSet:money('10.00'),discountAllocations:[],taxLines:[]}],pageInfo:{hasNextPage:false}}}};
       else if(orderPage&&query.startsWith('query ImportedOrderLineEvidence')){
         if(variables.id!==importedOrderReference.id||variables.after!==null)throw Error('Unexpected native line evidence request');
         data={order:{...importedOrderReference,cancelledAt:null,lineItems:closedPage([{
          id:'gid://shopify/LineItem/733',title:linkSource.name,sku:linkSource.sku,quantity:1,currentQuantity:1,
          requiresShipping:true,variant:null,customAttributes:[{key:'WooCommerce product ID',value:'87'},{key:'Original subtotal',value:'10.00'}],
          originalTotalSet:money('10.00'),discountAllocations:[],taxLines:[],
         }])}};
       }
       else if(query.startsWith('query HistoryVariants')&&isOrderAuditFixture())data={product:{...orderCatalogProduct,hasOnlyDefaultVariant:true,variants:{nodes:[{...linkVariant,inventoryItem:{requiresShipping:true}}],pageInfo:{hasNextPage:false}}}};
       else if(customerMigrationFixture&&query.startsWith('query ReadAppField')&&customerMigrationKeys.has(variables.key)){
        data={currentAppInstallation:{id:customerMigrationOwner,metafield:customerMigrationFields[variables.key]||null}};
       }
       else if(customerMigrationFixture&&query.startsWith('mutation WriteAppField')&&variables.fields.every(row=>customerMigrationKeys.has(row.key))){
        const fields=variables.fields;
        if(fields.some(row=>row.ownerId!==customerMigrationOwner||row.namespace!=='storeclone'||row.type!=='json'||
          row.compareDigest!==(customerMigrationFields[row.key]?.compareDigest??null)))throw Error('Unexpected customer migration CAS');
        const metafields=fields.map(row=>customerMigrationFields[row.key]={value:row.value,compareDigest:crypto.randomUUID()});
        sessionStorage.setItem('mock-customer-migration-fields',JSON.stringify(customerMigrationFields));
        const historyState=fields.find(row=>row.key==='history_pending_v1');
        if(historyState&&JSON.parse(historyState.value).cursor?.outcomes==='c'&&sessionStorage.getItem('mock-customer-migration-pause')==='yes'){
         sessionStorage.removeItem('mock-customer-migration-pause');
         await new Promise(resolve=>{window.__continueCustomerMigration=resolve});
        }
        data={metafieldsSet:{metafields,userErrors:[]}};
       }
       else if(customerMigrationFixture&&query.startsWith('query HistoryCustomer')){
        data={customers:closedPage(customerMigrationProfiles.filter(profile=>variables.q.includes('email:'+JSON.stringify(profile.defaultEmailAddress.emailAddress))||
         profile.tags.some(tag=>variables.q.includes('tag:'+JSON.stringify(tag)))))};
       }
       else if(customerMigrationFixture&&query.startsWith('query MergeCustomer'))data={customer:customerMigrationProfiles.find(row=>row.id===variables.id)||null};
       else if(customerMigrationFixture&&query.startsWith('mutation HistoryCustomerCreate')){
        const {input}=variables;
        if(customerMigrationProfiles.some(row=>row.defaultEmailAddress.emailAddress===input.email))throw Error('Duplicate fixture customer');
        const profile={id:'gid://shopify/Customer/'+(810+customerMigrationProfiles.length),firstName:input.firstName,lastName:input.lastName,
         tags:input.tags,defaultEmailAddress:{emailAddress:input.email},addressesV2:closedPage([])};
        customerMigrationProfiles.push(profile);
        sessionStorage.setItem('mock-customer-migration-profiles',JSON.stringify(customerMigrationProfiles));
        writes.push({customer:profile.id});
        data={customerCreate:{customer:{id:profile.id},userErrors:[]}};
       }
       else if((query.startsWith('query ReadAppField')&&variables.key==='full_run_v2'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:fullRun?{value:JSON.stringify(fullRun),compareDigest:fullDigest}:null}};
       else if((query.startsWith('mutation WriteAppField')&&variables.fields[0].key==='full_run_v2')){const f=variables.fields[0];if(f.compareDigest!==fullDigest)throw Error('Full run checkpoint mismatch');fullRun=JSON.parse(f.value);fullDigest='f'+(++fullRev);data={metafieldsSet:{metafields:[{compareDigest:fullDigest}],userErrors:[]}}}
       else if((query.startsWith('query ReadAppField')&&variables.key==='history_pending_v1'))data={currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:history?{value:JSON.stringify(history),compareDigest:historyDigest}:null}};
       else if((query.startsWith('mutation WriteAppField')&&variables.fields[0].key==='history_pending_v1')){const f=variables.fields[0];if(f.compareDigest!==historyDigest)throw Error('History checkpoint mismatch');history=JSON.parse(f.value);historyDigest='h'+(++historyRev);data={metafieldsSet:{metafields:[{compareDigest:historyDigest}],userErrors:[]}}}
       else if(query.startsWith('query HistoryCustomer'))data={customers:{nodes:variables.q.includes(customerAuditTag)&&customerAction?[customerAuditProfile]:customer?[customer]:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ExactHistoricalGuestContacts')){
        const owner = customer ? {id:customer.id} : null;
        const email = customer?.defaultEmailAddress?.emailAddress?.trim().toLowerCase();
        const phone = customer?.defaultPhoneNumber?.phoneNumber;
        data = {};
        if(variables.hasEmail) data.emailOwner = email === variables.email ? owner : null;
        if(variables.hasPhone) data.phoneOwner = phone === variables.phone ? owner : null;
       }
       else if(query.startsWith('query MergeCustomer'))data={customer:variables.id===customerAuditProfile.id?customerAuditProfile:customer};
       else if(districtAction&&query.startsWith('query WooBulkCustomerLatest'))data={customers:closedPage([{id:districtProfiles[1].id}])};
       else if(districtAction&&query.startsWith('query WooBulkCustomerCount')){
         if(variables.q!=='id:<=102')throw Error('Unbounded district customer count');
         data={customersCount:exactCount(2)};
       }
       else if(districtAction&&query.startsWith('query WooBulkCustomerIdentities')){
         if(variables.q!=='id:<=102')throw Error('Unbounded district customer index');
         data={customers:closedPage(districtProfiles)};
       }
       else if(districtAction&&query.startsWith('query WooCustomerAuditProfiles')){
         if(!query.includes('defaultAddress{id}')||!query.includes('key:"woo_address_districts"'))throw Error('Incomplete district customer read');
         const nodes=variables.ids.map(id=>districtProfiles.find(profile=>profile.id===id)??null);
         districtReads.push({ids:variables.ids,metadata:nodes.map(profile=>profile?.wooDistricts?.jsonValue??null)});
         data={nodes};
       }
       else if(districtAction&&query.startsWith('mutation StoreCloneDistrictBackfill')){
         const [field]=variables.fields;
         const expected={namespace:'$app',key:'woo_address_districts',type:'json',value:JSON.stringify(districtValue),ownerId:districtProfiles[0].id,compareDigest:null};
         if(variables.fields.length!==1||Object.keys(field).length!==Object.keys(expected).length||
          Object.entries(expected).some(([key,value])=>field[key]!==value)||districtProfiles[0].wooDistricts!==null)throw Error('Unexpected district write');
         districtProfiles[0].wooDistricts={jsonValue:JSON.parse(field.value)};
         writes.push(field);
         data={metafieldsSet:{metafields:[{compareDigest:'district-fixture-digest'}],userErrors:[]}};
       }
       else if(customerAction&&query.startsWith('query WooBulkCustomerLatest'))data={customers:{nodes:[{id:customerAuditProfile.id}]}};
       else if(customerAction&&query.startsWith('query WooBulkCustomerCount')){if(variables.q!=='id:<=101')throw Error('Unbounded customer count');data={customersCount:{count:1,precision:'EXACT'}};}
       else if(customerAction&&query.startsWith('query WooBulkCustomerIdentities')){if(variables.q!=='id:<=101')throw Error('Unbounded customer index');data={customers:{nodes:[customerAuditProfile],pageInfo:{hasNextPage:false}}};}
       else if(customerAction&&query.startsWith('query WooCustomerAuditProfiles')){
        if(JSON.stringify(variables.ids)!==JSON.stringify([customerAuditProfile.id]))throw Error('Unexpected customer audit lookup');
        const profile=sessionStorage.getItem('mock-customer-page-address-detail')==='yes'
         ? {...customerAuditProfile,defaultAddress:{id:customerAuditProfile.addressesV2.nodes[0].id}} : customerAuditProfile;
        data={nodes:[profile]};
       }
       else if(additionalAction&&sessionStorage.getItem('mock-customer-selection-preview')==='exact'&&query.startsWith('mutation HistoryCustomerCreate')){
        const {input}=variables;
        const districts=input.metafields?.[0];
        if(input.email!=='selection-only@example.test'||input.addresses?.length!==1||input.addresses[0].provinceCode||
           districts?.namespace!=='$app'||districts?.key!=='woo_address_districts')throw Error('Unexpected selected customer write');
        const address={...input.addresses[0],id:'gid://shopify/MailingAddress/501'};
        customer={id:'gid://shopify/Customer/501',firstName:input.firstName,lastName:input.lastName,tags:input.tags,
         defaultEmailAddress:{emailAddress:input.email},addressesV2:closedPage([address]),defaultAddress:{id:address.id},
         wooDistricts:{jsonValue:JSON.parse(districts.value)}};
        writes.push({customer:203});
        data={customerCreate:{customer:{id:customer.id},userErrors:[]}};
       }
       else if(query.startsWith('mutation HistoryCustomerCreate')){const input=variables.input;writes.push({customer:true});customer={id:'gid://shopify/Customer/1',firstName:input.firstName,lastName:input.lastName,tags:input.tags,defaultEmailAddress:{emailAddress:input.email},addressesV2:{nodes:input.addresses,pageInfo:{hasNextPage:false}}};data={customerCreate:{customer:{id:customer.id},userErrors:[]}}}
       else if(query.startsWith('query StockLocations'))data={locations:{
        nodes:catalogAction||exactMappedPreview?[{id:warehouse,name:'Audit warehouse',isActive:true},{id:'gid://shopify/Location/45',name:'Other warehouse',isActive:true}]:
         targetedLinkAction||isCutover()?[{id:warehouse,name:'Audit warehouse',isActive:true}]:[],
        pageInfo:{hasNextPage:false}
       }};
       else if(query.startsWith('query ProductHandles'))data={products:{nodes:isCollectionFixture()?collectionProducts:isOrderAuditFixture()?[orderCatalogProduct]:
        productMetadataFixture?[...productMetadataTargets,variantMetadataProduct]:targetedLinkAction?[legacy,...correctionGroups.flatMap(({variants})=>variants.map(row=>row.product))]:exactRedirectPreview?[legacy,draftRedirect]:isLinkFixture()?[legacy]:[],pageInfo:{hasNextPage:false}}};
       else if(exactRedirectPreview&&query.startsWith('query HistoryRedirectProduct')){
        if(!['id:87 published_status:published','id:89 published_status:published'].includes(variables.q))throw Error('Unexpected published redirect target lookup');
        data={products:{nodes:variables.q.startsWith('id:87 ')?[{...legacy,status:'ACTIVE'}]:[],pageInfo:{hasNextPage:false}}};
       }else if(exactRedirectPreview&&query.startsWith('query HistoryRedirect')){
        if(variables.q!=='path:"/product/legacy-cream"')throw Error('Unexpected exact redirect path lookup');
        data={urlRedirects:{nodes:[],pageInfo:{hasNextPage:false}}};
       }
       else if(query.startsWith('query CollectionHandles'))data={collections:{nodes:isCollectionFixture()?[oneCollection]:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query MappedCollectionMembers'))data={collection:{...oneCollection,products:{nodes:collectionMembers,pageInfo:{hasNextPage:false}}}};
       else if(query.startsWith('query StoreCloneCollectionMembers')){
         if(!verifiedMembersFixture&&history?.pending?.entity!=='collection_merge')throw Error('Collection mapping read before claim');
         const targets=verifiedMembersFixture?[oneCollection,...collectionProducts]:collectionProducts;
         data={nodes:variables.ids.map(id=>targets.find(target=>target.id===id)||null)};
       }
       else if(query.startsWith('mutation MergeCollectionMembers')){
         const {id,sourcesToCreate}=variables.collection;
         const selections=sourcesToCreate[0].source.inclusion.selections;
         if(id!==oneCollection.id||sourcesToCreate.length!==1||selections.length!==1||selections[0].productId!==extraProduct.id||
            !history?.pending||collectionMembers.length!==initialCollectionMemberCount)throw Error('Unexpected collection update');
         collectionMembers.push({id:selections[0].productId});writes.push({updated:id});
         data={collectionUpdate:{collection:{id},job:null,userErrors:[]}};
       }
       else if(targetedLinkAction&&query.startsWith('query CutoverProduct')&&correctionGroups.some(({variants})=>variants[0].product.id===variables.id)){
         const {source,variants:[retained]}=correctionGroups.find(({variants})=>variants[0].product.id===variables.id);
         data={product:{...retained.product,title:source.name,updatedAt:catalogStamp,variants:closedPage([retained])}};
       }
       else if(query.startsWith('query CutoverProduct')){
         if(exactMappedPreview&&variables.id!==legacy.id)throw Error('Unexpected mapped product detail');
         if(targetedLinkAction){
           if(variables.id!==legacy.id)throw Error('Unexpected product detail requested');
           targetedLinks.readback.push(legacy.metafield?.value??null);
         }
         data={product:targetedLinkAction&&sessionStorage.getItem('productLinkTitleMismatch')?{...legacy,title:'Different Shopify title'}:legacy};
       }
       else if(exactMappedPreview&&query.startsWith('query CutoverStock')){
         const allowed=exactVariantPreview&&variables.ids.every(id=>mappedStock.has(id))||JSON.stringify(variables.ids)===JSON.stringify([inventoryItem]);
         if(!allowed||variables.location!==warehouse)throw Error('Unexpected mapped stock read');
         data={nodes:variables.ids.map(id=>({id,tracked:true,inventoryLevel:{quantities:[{name:'available',quantity:mappedStock.get(id)}]}}))};
       }
       else if(query.startsWith('mutation CutoverPrices')){
         const [patch]=variables.variants;
         if(!(shippingFixture||exactVariantPreview)||!history?.pending||variables.id!==legacy.id||variables.variants.length!==1||patch.id!==linkVariant.id||Object.keys(patch).length!==2)throw Error('Unexpected variant update');
         if(patch.inventoryPolicy==='CONTINUE'){
          linkVariant.inventoryPolicy=patch.inventoryPolicy;writes.push({backorder:patch.id});
         }else{
          if(JSON.stringify(patch.inventoryItem)!=='{"requiresShipping":true}')throw Error('Unexpected shipping update');
          linkVariant.inventoryItem.requiresShipping=true;writes.push({shipping:patch.id});
         }
         data={productVariantsBulkUpdate:{productVariants:[{id:patch.id}],userErrors:[]}};
       }
       else if(exactVariantPreview&&query.startsWith('mutation CutoverInventory')){
         const [change]=variables.input.quantities;
         if(!history?.pending||variables.input.quantities.length!==1||change.inventoryItemId!==inventoryItem||
            change.locationId!==warehouse||change.changeFromQuantity!==mappedStock.get(inventoryItem)||change.quantity!==7)throw Error('Unexpected exact variant stock write');
         mappedStock.set(inventoryItem,change.quantity);writes.push({quantity:change});
         data={inventorySetQuantities:{inventoryAdjustmentGroup:{},userErrors:[]}};
       }
       else if(query.startsWith('query StoreCloneLinkSkus'))data={productVariants:legacy.variants};
       else if(targetedLinkAction&&query.startsWith('query StoreCloneRenamedProduct')){
         if(variables.q!=='sku:"LEGACY-87"')throw Error('Unexpected Shopify SKU lookup');
         const owners=[{id:linkVariant.id,sku:linkVariant.sku,product:{id:legacy.id,handle:legacy.handle,status:'DRAFT'}}];
         if(sessionStorage.getItem('productLinkSkuConflict'))owners.push({id:'gid://shopify/ProductVariant/991',sku:linkVariant.sku,
          product:{id:'gid://shopify/Product/991',handle:'archived-cream',status:'ARCHIVED'}});
         data={productVariants:closedPage(owners)};
       }
       else if(targetedLinkAction&&query.startsWith('query StoreCloneDuplicateTrackingScope')){
         data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain},
          currentAppInstallation:{id:correctionInstall,accessScopes:[{handle:'write_inventory'},{handle:'write_products'}]}};
       }
       else if(productMetadataFixture&&query.startsWith('query StoreCloneProductMetadataScope')){
        data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain},
         currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:[{handle:'write_products'},{handle:'write_inventory'}]}};
       }
       else if(productMetadataFixture&&query.startsWith('query StoreCloneProductMetadataTargets')){
        const {ids,key}=variables;
        const both='gid://shopify/Product/9411,gid://shopify/Product/9412';
        const selected=key==='short_description'?'gid://shopify/Product/9411':'gid://shopify/Product/9412';
        if(!['short_description','attributes'].includes(key)||!Array.isArray(ids)||![both,selected].includes(ids.join()))
         throw Error('Unexpected Shopify metadata selection');
        data={nodes:ids.map(id=>({...productMetadataTargets.find(target=>target.id===id),
         productMetadata:productMetadataValues.get(id+' '+key)??null}))};
       }
       else if(productMetadataFixture&&query.startsWith('query StoreCloneVariantMetadataOwners')){
        const scope=variantMetadataTargets.map(({sku})=>'sku:'+JSON.stringify(sku));
        if(![scope.join(' OR '),scope[0]].includes(variables.q))throw Error('Unexpected Shopify variant SKU selection');
        data={productVariants:closedPage(variantMetadataTargets.filter((_,index)=>variables.q.includes(scope[index])))};
       }
       else if(productMetadataFixture&&query.startsWith('query StoreCloneVariantMetadataTargets')){
        const {ids,key}=variables,targetIds=variantMetadataTargets.map(target=>target.id);
        if(key!=='google_product_attributes'||![targetIds.join(),targetIds[0]].includes(ids?.join()))
         throw Error('Unexpected Shopify variant metadata selection');
        data={nodes:ids.map(id=>({...variantMetadataTargets.find(target=>target.id===id),
         productMetadata:productMetadataValues.get(id+' '+key)??null}))};
       }
       else if(productMetadataFixture&&query.startsWith('query StoreCloneVariantWeightTargets')){
        if(variables.ids?.length!==1||variables.ids[0]!==variantWeightTarget.id)throw Error('Unexpected Shopify variant weight selection');
        data={nodes:[variantWeightTarget]};
       }
       else if(productMetadataFixture&&query.startsWith('mutation StoreCloneFillVariantWeights')){
        const {productId,variants}=variables;
        const weight={value:12,unit:'GRAMS'};
        const patch={id:variantWeightTarget.id,inventoryItem:{measurement:{weight}}};
        if(history?.pending?.entity!=='product_updates'||productId!==variantMetadataProduct.id||
           JSON.stringify(variants)!==JSON.stringify([patch])||variantWeightTarget.inventoryItem.measurement.weight.value!==0)
         throw Error('Unexpected variant weight write');
        variantWeightTarget.inventoryItem.measurement.weight=weight;
        writes.push({productId,variants});
        data={productVariantsBulkUpdate:{productVariants:[{id:patch.id}],userErrors:[]}};
       }
       else if(productMetadataFixture&&query.startsWith('mutation StoreCloneSaveProductMetadata')){
        const [field]=variables.fields??[];
        const description=field?.key==='short_description',googleVariant=field?.key==='google_product_attributes';
        const ownerId=googleVariant?variantMetadataTargets[0].id:description?'gid://shopify/Product/9411':'gid://shopify/Product/9412';
        const storageKey=ownerId+' '+field?.key;
        const value=googleVariant?JSON.stringify({mpn:'MODEL-LARGE',gtin:'0012345678905'}):
         description?'First approved excerpt.':JSON.stringify([{name:'Material',values:['Cotton','Linen']}]);
        if(variables.fields?.length!==1||Object.keys(field??{}).length!==6||field.ownerId!==ownerId||
           field.namespace!=='woocommerce'||!['short_description','attributes','google_product_attributes'].includes(field.key)||
           field.type!==(description?'multi_line_text_field':'json')||field.value!==value||field.compareDigest!==null||
           productMetadataValues.has(storageKey))throw Error('Unexpected product metadata write');
        const productMetadata={type:field.type,value:field.value};
        productMetadataValues.set(storageKey,productMetadata);
        writes.push(field);
        data={metafieldsSet:{metafields:[{owner:{id:ownerId},namespace:field.namespace,key:field.key,...productMetadata}],userErrors:[]}};
       }
       else if(targetedLinkAction&&query.startsWith('query StoreCloneLinkedStockScope')){
         if(variables.id!==warehouse)throw Error('Unexpected linked stock location');
         linkedStockReads.push(variables.id);
         data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain,currencyCode:auditShop.currencyCode},
          currentAppInstallation:{id:correctionInstall,accessScopes:[{handle:'write_inventory'}]},
          location:{id:warehouse,name:'Audit warehouse',isActive:true}};
       }
       else if(targetedLinkAction&&query.startsWith('query StoreCloneDuplicateTrackingOwners')){
         const group=correctionGroups.find(({source})=>variables.q==='sku:"'+source.sku+'"');
         if(!group)throw Error('Unexpected duplicate SKU search');
         data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain},currentAppInstallation:{id:correctionInstall},
          productVariants:closedPage(group.variants.map(({id,sku,product})=>({id,sku,product:{id:product.id}})))};
       }
       else if(targetedLinkAction&&query.startsWith('query StoreCloneStockTrackingEvidence')){
         const exact=variables.ids.length===1&&variables.ids[0]===correctionVariants[1].id;
         const variants=exact?[correctionVariants[1]]:findCorrectionGroup(variables.ids)?.variants;
         if(!variants)throw Error('Unexpected duplicate evidence target');
         if(exact)linkedStockReads.push(variables.ids[0]);
         data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain},nodes:variants};
       }
       else if(targetedLinkAction&&query.startsWith('query StoreCloneRetainedLinkBarcodes')){
         const group=findCorrectionGroup(variables.ids);
         if(!group)throw Error('Unexpected retained barcode check');
         data={shop:{id:auditShop.id,myshopifyDomain:auditShop.myshopifyDomain},currentAppInstallation:{id:correctionInstall},
          nodes:group.variants.map(({id,sku})=>({id,sku,barcode:null,barcodes:closedPage([])}))};
       }
       else if(targetedLinkAction&&query.startsWith('mutation StoreCloneEnableDuplicateTracking')){
         const duplicate=correctionVariants[1];
         if(duplicate.inventoryItem.tracked||variables.id!==duplicate.inventoryItem.id||JSON.stringify(variables.input)!=='{"tracked":true}')
           throw Error('Unexpected duplicate tracking write');
         duplicate.inventoryItem.tracked=true;
         duplicate.availableForSale=false;
         writes.push({tracking:variables.id});
         data={inventoryItemUpdate:{inventoryItem:{id:variables.id,tracked:true},userErrors:[]}};
       }
       else if(targetedLinkAction&&query.startsWith('mutation StoreCloneLinkSource')&&correctionGroups.some(({variants})=>variants[0].product.id===variables.fields[0]?.ownerId)){
         const {source,variants:[retained,duplicate]}=correctionGroups.find(({variants})=>variants[0].product.id===variables.fields[0].ownerId);
         const value=JSON.stringify(['https://source.example.com','woo:'+source.id]);
         const expected={ownerId:retained.product.id,namespace:'$app',key:'storeclone_source_identity',type:'json',value,compareDigest:null};
         if(JSON.stringify(variables.fields)!==JSON.stringify([expected])||retained.product.metafield||!duplicate.inventoryItem.tracked)
           throw Error('Unexpected retained source link');
         retained.product.metafield={value};
         writes.push({linked:retained.product.id});
         data={metafieldsSet:{metafields:[{value}],userErrors:[]}};
       }
       else if(query.startsWith('mutation StoreCloneLinkSource')){
         const f=variables.fields[0];
         if(f.ownerId!==legacy.id||f.compareDigest!==null||legacy.metafield||!history?.pending)throw Error('Unexpected product link');
         if(targetedLinkAction&&history.pending.entity!=='product_links')throw Error('Missing product-link journal claim');
         legacy.metafield={value:f.value};writes.push({linked:legacy.id});
         data={metafieldsSet:{metafields:[legacy.metafield],userErrors:[]}};
       }
       else if(query.startsWith('query WooDuplicateVariants'))data={productVariants:{nodes:[],pageInfo:{hasNextPage:false}}};
       else if(query.startsWith('query ExistingProduct'))data={productByIdentifier:null};
       else if(query.startsWith('query ExistingCollection'))data={collectionByIdentifier:null};
       else if(query.startsWith('mutation CreateDraft')){if(saved.active.rows.find(r=>r.handle===variables.input.handle)?.state!=='started')throw Error('Missing pre-write claim');writes.push(variables);data={productSet:{product:{id:'gid://shopify/Product/'+(41+writes.length),handle:variables.input.handle,updatedAt:'2026-11-29T00:00:00Z'},userErrors:[]}}}
       else if(query.startsWith('mutation CreateCollection')){const {handle}=variables.collection;if(saved.active.rows.find(r=>r.handle===handle)?.state!=='started')throw Error('Missing pre-write claim');writes.push({collection:handle});data={collectionCreate:{collection:{id:'gid://shopify/Collection/3',handle,updatedAt:'2026-11-29T00:00:00Z'},userErrors:[]}}}
       else throw Error('Unexpected Shopify operation '+query.slice(0,50));
       return new Response(JSON.stringify({data}),{status:200,headers:{'Content-Type':'application/json'}});
     }
     if(catalogAction)catalogSourceReads.push(url);
     if(catalogAction&&url.startsWith(storefrontOrigin+'/')){
       if(opts?.credentials!=='omit'||opts.redirect!=='error'||opts.headers?.Authorization){
         throw Error('Unexpected anonymous Shopify storefront request');
       }
       const {pathname,search}=new URL(url),terminalStatus=storefrontTerminalStatus();
       if(pathname==='/products.json'&&search==='?limit=250&page=1'){
         storefrontRequested=true;
         const others=terminalStatus?Array.from({length:249},(_,i)=>({id:900+i,handle:'outside-'+i,title:'Outside '+i})):[];
         return Response.json({products:[publicProduct,...others]});
       }
       if(pathname==='/products.json'&&search==='?limit=250&page=2'&&terminalStatus){
         return new Response(null,{status:terminalStatus,headers:{'Retry-After':'0'}});
       }
       if(terminalStatus===400&&search==='?limit=250&page=1'){
         if(pathname==='/collections.json')return Response.json({collections:[{
           id:8,handle:storefrontCollection.handle,title:storefrontCollection.title,body_html:'',image:null,published_at:catalogStamp,
         }]});
         if(pathname==='/collections/'+storefrontCollection.handle+'/products.json')return Response.json({products:[publicProduct]});
       }
       throw Error('Unexpected anonymous Shopify storefront path');
     }
     if(url.includes('/wp-json/wc/v3/settings/general/woocommerce_currency'))return new Response(JSON.stringify({value:'USD'}),{status:200});
     if(productMetadataFixture&&url==='https://source.example.com/wp-json/wc/v3/settings/products/woocommerce_weight_unit'){
       if(opts.method!=='GET'||opts.cache!=='no-store'||opts.redirect!=='error'||opts.credentials!=='omit')throw Error('Unexpected WooCommerce weight unit read');
       return Response.json({id:'woocommerce_weight_unit',value:'g'});
     }
     if(isOrderAuditFixture()&&sessionStorage.getItem('mock-order-filter')==='yes'){
       const {pathname,searchParams:params}=new URL(url);
       if(pathname==='/wp-json/')return Response.json({gmt_offset:0,timezone_string:'UTC'});
       if(pathname==='/wp-json/wc/v3/system_status')return Response.json({environment:{version:'11.2.1',wp_version:'6.9.1'},settings:{
         HPOS_enabled:true,order_datastore:'Automattic\\WooCommerce\\Internal\\DataStores\\Orders\\OrdersTableDataStore',
       }});
       if(pathname==='/wp-json/wc/v3/orders'){
         if(opts.method!=='GET'||opts.credentials!=='omit'||opts.cache!=='no-store'||params.get('_fields')!=='id,date_modified_gmt'){
           throw Error('Unexpected request for the bounded order window');
         }
         const include=params.get('include')?.split(',').map(Number),after=params.get('modified_after'),before=params.get('modified_before');
         const page=Number(params.get('page')),per=Number(params.get('per_page'));
         const kind=params.get('orderby');
         if(kind==='id'&&page===1&&per===1&&!include&&!after&&!before)orderFilterPartitionReads++;
         const rechecking=orderFilterPartitionReads>1;
         const revisions=[{id:74,date_modified_gmt:'2020-01-02T12:00:00'},{id:73,date_modified_gmt:'2020-01-02T12:00:01'},
           {id:75,date_modified_gmt:rechecking?'2020-01-02T12:00:03':'2020-01-02T12:00:02'}];
         const rows=revisions.filter(({id,date_modified_gmt:time})=>(!include||include.includes(id))&&(!after||time>after)&&(!before||time<before));
         if(kind==='modified'&&params.get('order')==='desc')rows.sort((a,b)=>b.date_modified_gmt.localeCompare(a.date_modified_gmt)||b.id-a.id);
         else if(kind==='id'&&params.get('order')==='asc')rows.sort((a,b)=>a.id-b.id);
         else throw Error('Unexpected order for the bounded order window');
         if(rechecking&&!after&&!before&&include?.includes(75))(window.__orderFilterClosingWitnesses??=[]).push(...rows);
         return Response.json(rows.slice((page-1)*per,page*per),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/per))}});
       }
     }
     if(exactCouponImport&&url.includes('/wp-json/wc/v3/coupons')){
       const params=new URL(url).searchParams,page=params.get('page'),include=params.get('include');
       if(page!=='1'||include!=='301,302'||params.get('order')!=='asc'||params.get('orderby')!=='id'||
          params.has('modified_after')||opts.cache!=='no-store')throw Error('Unexpected exact coupon import scope');
       couponSourceReads.push({page,include});
       return Response.json(coupons,{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
     }
     if(discountAction&&url.includes('/wp-json/wc/v3/coupons')){
       const params=new URL(url).searchParams;
       if(opts.method!=='GET'||opts.credentials!=='omit'||opts.cache!=='no-store'||params.get('page')!=='1'||params.get('orderby')!=='id'||
          !params.get('_fields')?.split(',').includes('date_expires_gmt'))throw Error('Unexpected WooCommerce coupon census');
       const include=params.get('include'),perPage=params.get('per_page'),byCode=params.has('code'),head=params.get('order')==='desc';
       if(head&&(include||byCode||perPage!=='1'))throw Error('Unexpected WooCommerce coupon cutoff query');
       if(!head&&params.get('order')!=='asc')throw Error('Unexpected WooCommerce coupon page order');
       if(include&&(include!=='301'||perPage!=='1'))throw Error('The exact discount audit must request only the selected WooCommerce coupon');
       if(byCode&&(include||params.get('code')!==discountCases[0].code||perPage!=='1'))throw Error('The Shopify discount audit must look up only the selected code');
       couponSourceReads.push({include,perPage,...(byCode?{byCode:true}:{}),...(head?{head:true}:{})});
       if(head)return Response.json(coupons.slice(-1),{headers:{'X-WP-Total':String(coupons.length),'X-WP-TotalPages':String(coupons.length)}});
       const rows=include?coupons.filter(coupon=>coupon.id===Number(include)):byCode?coupons.filter(coupon=>coupon.code===discountCases[0].code):
        [...coupons,{...coupons[0],id:304,code:'synthetic-appended-coupon'}];
       return Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
     }
     if(catalogAction&&url.includes('/wp-json/wc/v3/products')){
       const u=new URL(url),path=u.pathname.split('/wc/v3/')[1];
       if(opts.method!=='GET'||opts.credentials!=='omit'||opts.redirect!=='error')throw Error('Unexpected WooCommerce catalog request');
       if(path==='products/categories'||path==='products/brands'){
         if(!includesAuditCollections()||u.searchParams.get('hide_empty')!=='false')throw Error('Unexpected WooCommerce term census');
         const rows=path==='products/categories'?[auditCategory]:[];
         return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(rows.length)}});
       }
       if(u.searchParams.get('status')!=='any')throw Error('The WooCommerce product census excluded a status');
       const changed=sessionStorage.getItem('mock-catalog-change')==='yes',color=changed?'Pale pink':'Pink';
       const date_modified_gmt=catalogStamp.slice(0,-1);
       const parent={...linkSource,type:'variable',permalink:'https://source.example.com'+redirectPath+'/',date_modified_gmt,tax_status:'taxable',description:'',tags:[],brands:[],categories:[auditCategory],
        attributes:[{id:1,name:'Color',variation:true}],variations:[880]};
       const variation={id:880,parent_id:87,sku:linkVariant.sku,date_modified_gmt,status:'publish',price:'10.00',regular_price:'10.00',
        virtual:false,manage_stock:true,stock_quantity:zeroStockPreview()?0:changed?9:7,stock_status:zeroStockPreview()?'outofstock':'instock',backorders:'no',attributes:[{id:1,name:'Color',option:color}]};
       if(!['products','products/87/variations'].includes(path))throw Error('Unexpected WooCommerce catalog endpoint');
       wooStamps.push([path,date_modified_gmt]);
       const include=u.searchParams.get('include');
       if(include&&(path!=='products'||include!=='87'))throw Error('Unexpected WooCommerce stock product scope');
       const rows=path.endsWith('/variations')?[variation]:includesAuditCollections()&&!include?[parent,spareWooProduct]:[parent];
       return new Response(JSON.stringify(rows),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
     }
     if(url.includes('/wp-json/wc/v3/customers')){
       const params=new URL(url).searchParams,per=Number(params.get('per_page')),page=Number(params.get('page'));
       const billing=customerAction||districtAction?{address_1:'District Fixture Road',city:'Dhaka',country:'BD',state:'BD-13',postcode:'1207'}:{};
       let rows=[{id:1,email:'fixture@example.com',first_name:'Test',last_name:'Person',billing,shipping:{}}];
       const customerSelection=additionalAction&&sessionStorage.getItem('mock-customer-selection-preview');
       if(customerSelection){
        const billing=customerSelection==='exact'?{address_1:'District Fixture Road',city:'Dhaka',country:'BD',state:'BD-13',postcode:'1207'}:{};
        rows.push({id:203,email:'selection-only@example.test',first_name:'Private selection fixture',last_name:'Person',billing,shipping:{}});
        const include=params.get('include');
        (window.__customerSelectionReads??=[]).push([include,page,opts.cache]);
        if(customerSelection==='exact'){
         if(include!=='1,203'||page!==1||opts.cache!=='no-store')throw Error('Exact customer preview must read only the requested WooCommerce IDs');
         rows.push({id:309,email:'unselected@example.test',billing:{},shipping:{}});
         rows=rows.filter(({id})=>include.split(',').includes(String(id)));
        }
       }
       if(customerAction&&sessionStorage.getItem('mock-customer-page-address-detail')==='yes'){
        if(page!==1||per!==100||params.get('order')!=='asc'||params.has('_fields'))throw Error('Detailed customer audit scanned outside the exact source page');
        (window.__customerDetailSource??=[]).push(page);
       }
       if(customerMigrationFixture){
        const descending=params.get('order')==='desc',thin=params.get('_fields');
        if(opts.cache!=='no-store'||params.get('orderby')!=='id'||(descending?(per!==1||thin!=='id'):
          (params.get('order')!=='asc'||per!==100||thin!==null&&thin!==customerMigrationContactFields)))throw Error('Unexpected customer migration source request');
        const failures=Number(sessionStorage.getItem('mock-customer-cohort-failures')||0);
        if(!descending&&thin===customerMigrationContactFields&&failures>0){
         sessionStorage.setItem('mock-customer-cohort-failures',String(failures-1));
         throw TypeError('Synthetic temporary customer cohort failure');
        }
        const total=Number(sessionStorage.getItem('mock-customer-migration-total')||2);
        rows=Array.from({length:total},(_,index)=>({id:index+1,email:'customer-resume-'+(index+1)+'@example.test',first_name:'Fixture',last_name:'Person',billing:{},shipping:{}}));
        if(sessionStorage.getItem('mock-customer-review-preview')==='yes')rows[0].email='';
       }
       if(districtAction){
        rows.push({id:2,email:'other-district@example.test',first_name:'Test',last_name:'Person',shipping:{},
         billing:{...billing,address_1:'Other District Fixture Road'}});
        const include=params.get('include');
        if(include){
         if(include!=='1'||per!==1||page!==1||params.get('order')!=='asc')throw Error('District apply must refetch only the selected customer');
         districtIncludes.push(include);
         rows=rows.filter(row=>String(row.id)===include);
        }
       }
       if(customerAction&&sessionStorage.getItem('mock-postcode-coverage')==='yes'){
        const fields=params.get('_fields');
        if(fields==='id'&&params.get('order')==='desc')return new Response(JSON.stringify([{id:2}]),{headers:{'X-WP-Total':'2','X-WP-TotalPages':'2'}});
        if(fields!=='id,billing.country,billing.state,billing.postcode,shipping.country,shipping.state,shipping.postcode')throw Error('The postcode audit requested unexpected data');
        return new Response(JSON.stringify([
         {id:1,billing:{country:'BD',state:'BD-13',postcode:'1207'},shipping:{country:'BD',state:'BD-10',postcode:'1207'}},
         {id:2,billing:{country:'BD',state:'BD-13',postcode:''},shipping:{country:'BD',state:'',postcode:'Other format'}},
        ]),{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
       }
       if(customerAction&&sessionStorage.getItem('mock-missing-customer')==='yes')rows.push(
        {id:2,email:'missing-customer@example.test',last_name:'Customer',
         billing:{last_name:'Customer',address_1:'Fixture Mailing Road',city:'Austin',country:'US',state:'TX',postcode:'78701',phone:'+15125550104'}},
        {id:3,email:'distinct-recipient@example.test',first_name:'Synthetic',last_name:'Customer',
         billing:{first_name:'Recipient',last_name:'Customer',address_1:'Recipient Road',city:'Austin',country:'US',state:'TX',postcode:'78701'}},
        {id:4,email:'missing-district@example.test',first_name:'Synthetic',last_name:'Customer',
         billing:{first_name:'Synthetic',last_name:'Customer',address_1:'District Road',city:'Dhaka',country:'BD',state:'BD-13',postcode:'1207'}}
       );
       if(params.get('order')==='desc')rows.reverse();
       const paged=rows.slice((page-1)*per,page*per);
       const requestedFields=params.get('_fields');
       const body=requestedFields==='id'?paged.map(({id})=>({id})):
        customerMigrationFixture&&requestedFields===customerMigrationContactFields?paged.map(({id,email,billing,shipping})=>({id,email,billing,shipping})):paged;
       return new Response(JSON.stringify(body),{status:200,headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/per))}});
     }
     if(url.includes('/wp-json/wc/v3/orders')&&isCutover()){
       const params=new URL(url).searchParams,per=Number(params.get('per_page')),page=Number(params.get('page'));
       if(params.has('modified_after')||params.has('modified_before')||params.has('dates_are_gmt'))throw Error('The cutover audit must pin dates locally');
       const recent={id:2,date_modified_gmt:'2026-09-28T01:00:00'};
       const all=[{id:1,date_modified_gmt:'2020-01-01T12:00:00'},recent],include=params.get('include');
       const descending=params.get('order')==='desc';
       if(descending?cutoverHeadReads++>0:cutoverHeadReads>0)all.push({id:3,date_modified_gmt:'2026-09-29T00:01:00'});
       const rows=include?all.filter(row=>include.split(',').includes(String(row.id))):descending?all.toReversed():all;
       return new Response(JSON.stringify(rows.slice((page-1)*per,page*per)),{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':String(Math.ceil(rows.length/per))}});
     }
     if(url.includes('/wp-json/wc/v3/orders')&&isOrderAuditFixture()){
       const censusResumeFixture=orderAction&&sessionStorage.getItem('mock-order-census-resume');
       if(censusResumeFixture){
         const {searchParams:params}=new URL(url);
         const page=Number(params.get('page')),perPage=Number(params.get('per_page')),order=params.get('order');
         if(opts.method!=='GET'||opts.cache!=='no-store'||params.size!==5||params.get('orderby')!=='id'||
            params.get('_fields')!=='id,date_modified_gmt')throw Error('Unexpected resumed order census request');
         orderSourceReads.push({page,perPage,order});
         if(order==='asc'&&page===1&&perPage===100)censusResumeFirstPageReads++;
         if(censusResumeFixture==='interrupt'&&page===2&&perPage===100&&censusResumeFirstPageReads>1){
           return new Response(null,{status:503});
         }
         const orders=Array.from({length:102},(_,index)=>({id:801+index,
          date_modified_gmt:index===0?'2020-01-02T12:00:00':'2020-01-01T12:00:00'}));
         const rows=order==='desc'?orders.slice(-1):orders.slice((page-1)*perPage,page*perPage);
         return Response.json(rows,{headers:{'X-WP-Total':'102','X-WP-TotalPages':String(Math.ceil(102/perPage))}});
       }
       if(orderPage&&sessionStorage.getItem('mock-order-page-check')==='yes'){
         const {pathname,searchParams:params}=new URL(url);
         const page=Number(params.get('page')),perPage=Number(params.get('per_page'));
         const fields=params.get('_fields');
         if(pathname!=='/wp-json/wc/v3/orders'||opts.method!=='GET'||opts.cache!=='no-store'||
            opts.credentials!=='omit'||opts.redirect!=='error'||params.size!==5||params.get('orderby')!=='id'||
            params.get('order')!=='asc'||fields!=='id,date_modified_gmt')throw Error('Unexpected WooCommerce page check request');
         orderSourceReads.push({page,perPage,fields});
         if(page===2&&perPage===100)return new Response('Private fixture upstream response',{status:503});
         const orders=Array.from({length:152},(_,offset)=>({id:901+offset,date_modified_gmt:'2020-01-02T12:00:00',
          billing:{email:'page-check-private@example.test'},order_key:'page-check-private-order-key'}));
         return Response.json(orders.slice((page-1)*perPage,page*perPage),{
          headers:{'X-WP-Total':String(orders.length),'X-WP-TotalPages':String(Math.ceil(orders.length/perPage))},
         });
       }
       if(exactOrderPilotFixture){
         const params=new URL(url).searchParams,include=params.get('include');
         if(opts.method!=='GET'||opts.cache!=='no-store'||params.get('page')!=='1'||params.get('per_page')!=='100'||
            params.get('orderby')!=='id'||params.get('order')!=='asc'||include!=='74,75')throw Error('Order pilot did not request only the exact IDs');
         orderSourceReads.push({include});
         const guest={id:74,number:'74',status:'pending',currency:'USD',date_created_gmt:'2020-02-03T12:00:00',
          date_modified_gmt:'2020-02-03T12:00:00',customer_id:0,
          billing:{first_name:'Synthetic',last_name:'Buyer',email:'pilot-74@storeclone.invalid',
           address_1:'Pilot Fixture Lane 74',city:'Dhaka',country:'BD',state:'BD-13',postcode:'1207'},
          shipping:{},total:'5.00',total_tax:'0.00',
          shipping_total:'0.00',discount_total:'0.00',line_items:[{id:130,product_id:0,variation_id:0,name:'Fixture guest item',quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'}],
          shipping_lines:[],refunds:[],coupon_lines:[],fee_lines:[]};
         const feeOrder={...guest,id:75,number:'75',billing:{},total:'6.00',fee_lines:[{id:251,name:'Private fixture fee',total:'1.00'}]};
         return Response.json([guest,feeOrder],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
       }
       const present={
        id:73,number:'73',status:'completed',currency:'USD',date_created_gmt:'2020-01-01T12:00:00',
        date_modified_gmt:'2020-01-02T12:00:00',date_paid_gmt:'2020-01-01T12:05:00',date_completed_gmt:'2020-01-02T12:00:00',
        billing:{first_name:'Private fixture name',address_1:'Private fixture road',city:'Portland',country:'US',email:'fixture-buyer@example.com',phone:'+12025550197'},
        total:'10.00',total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',line_items:[{id:129,product_id:87,variation_id:0,name:linkSource.name,sku:linkSource.sku,quantity:1,total:'10.00',subtotal:'10.00',total_tax:'0.00'}]
       };
       if(!orderPage)return new Response(JSON.stringify([present]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
       const params=new URL(url).searchParams,fields=params.get('_fields'),include=params.get('include');
       if(opts.method!=='GET'||params.get('page')!=='1'||params.get('orderby')!=='id'||
          params.has('modified_after')||params.has('modified_before'))throw Error('Unexpected historical order source request');
       const absent={id:74,number:'74',status:'pending',currency:'USD',date_created_gmt:'2020-02-03T12:00:00',date_modified_gmt:'2020-02-03T12:00:00',total:'5.00'};
       orderSourceReads.push({fields,include});
       if(fields?.includes('prices_include_tax,discount_total')){
         if(include!=='74'||params.get('per_page')!=='1'||params.get('order')!=='asc'||opts.cache!=='no-store'){
           throw Error('Unexpected exact totals request');
         }
         return Response.json([{id:74,date_modified_gmt:absent.date_modified_gmt,currency:'USD',prices_include_tax:false,
          discount_total:'1.00',discount_tax:'0.00',shipping_total:'0.00',shipping_tax:'0.00',total_tax:'0.00',total:'9.00',
          line_items:[{id:141,quantity:1,name:'Private fixture product name',subtotal:'10.00',total:'8.00',subtotal_tax:'0.00',total_tax:'0.00'}],
          shipping_lines:[],coupon_lines:[],fee_lines:[],refunds:[]}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
       }
       if(fields==='id,date_modified_gmt,fee_lines'){
         const censusFailures=sessionStorage.getItem('mock-fee-census');
         if(censusFailures!==null&&!include){
           if(opts.cache!=='no-store')throw Error('The fee census must re-read the source');
           const size=Number(params.get('per_page')), head=params.get('order')==='desc';
           if(head?size!==1:size!==50&&size!==100)throw Error('Unexpected full fee census request');
           if(!head&&Number(censusFailures)>0){
             sessionStorage.setItem('mock-fee-census',String(Number(censusFailures)-1));
             throw TypeError('Synthetic temporary network outage');
           }
           const records=head?[absent,present]:[present,absent];
           const body=records.slice(0,size).map(({id,date_modified_gmt})=>({id,date_modified_gmt,fee_lines:id===74?[{id:201}]:[]}));
           return Response.json(body,{headers:{'X-WP-Total':'2','X-WP-TotalPages':String(Math.ceil(2/size))}});
         }
         if(include!=='73,74'||params.get('per_page')!=='2'||params.get('order')!=='asc')throw Error('Unexpected exact fee request');
         const rows=[present,absent].map(({id,date_modified_gmt})=>({id,date_modified_gmt,fee_lines:id===74?[{id:201,name:'Private fixture fee',total:'5.00'}]:[]}));
         return Response.json(rows,{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
       }
       const windowCensusFailures=sessionStorage.getItem('mock-order-window');
       if(fields==='id,date_modified_gmt'&&windowCensusFailures!==null){
         if(opts.cache!=='no-store'||include)throw Error('The exact order window must re-read the source census');
         const size=Number(params.get('per_page')), head=params.get('order')==='desc';
         if(head?size!==1:size!==50&&size!==100)throw Error('Unexpected exact order census request');
         if(!head&&Number(windowCensusFailures)>0){
           sessionStorage.setItem('mock-order-window',String(Number(windowCensusFailures)-1));
           throw TypeError('Synthetic temporary network outage');
         }
         if(!head&&windowCensusFailures==='drift')sessionStorage.setItem('mock-order-window','drift-recheck');
         const first=windowCensusFailures==='drift-recheck'?{...present,date_modified_gmt:'2020-01-02T12:00:00.500'}:present;
         const sorted=head?[absent,present]:[first,absent];
         const rows=sorted.slice(0,size).map(({id,date_modified_gmt})=>({id,date_modified_gmt}));
         return Response.json(rows,{headers:{'X-WP-Total':String(sorted.length),'X-WP-TotalPages':String(Math.ceil(sorted.length/size))}});
       }
       if(fields==='id'&&!include){
         const order=params.get('order'),size=params.get('per_page');
         if(order==='desc'&&size==='1')return Response.json([{id:74}],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'2'}});
         if(order==='asc'&&size==='100')return Response.json([{id:73},{id:74}],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
         throw Error('Unexpected order cohort boundary request');
       }
       if(params.get('order')!=='asc')throw Error('Unexpected historical order source sort');
       const fault=sessionStorage.getItem('mock-order-recheck');
       if(include==='73'&&!fields&&params.get('per_page')==='1'){
         if(++orderDetailReads===2&&fault==='unrechecked')return new Response(null,{status:403});
         const detail=contactPreview()?{...present,status:'processing',date_completed_gmt:null,customer_id:0,
          shipping:{...present.billing,address_1:'Private shipping fixture road'}}:present;
         return new Response(JSON.stringify([detail]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
       }
       if(!fields&&['74','73,74'].includes(include)){
         const detail={...absent,customer_id:0,total_tax:'0.00',shipping_total:'0.00',discount_total:'0.00',
          line_items:[{id:130,product_id:0,variation_id:0,name:'Fixture guest item',quantity:1,total:'5.00',subtotal:'5.00',total_tax:'0.00'}]};
         if(fault==='totals'){
           detail.total_tax='1.00';
           detail.shipping_total='1.00';
           detail.line_items[0].total='4.00';
         }
         const rows=include==='74'?[detail]:[present,detail];
         if(params.get('per_page')!==String(rows.length))throw Error('Unexpected exact preflight request size');
         return Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
       }
       if(fields!=='id,date_modified_gmt,number,date_created_gmt,total,currency,status'||
          (include?include!=='73,74'||params.get('per_page')!=='2':params.get('per_page')!=='100'))throw Error('Unexpected indexed order detail request');
       if(!include)orderDetailReads=0;
       const lastOrder=include&&fault==='changed'?{...absent,total:'6.00'}:absent;
       const census=[present,lastOrder].map(row=>Object.fromEntries(fields.split(',').map(key=>[key,row[key]])));
       return new Response(JSON.stringify(census),{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
     }
     if(catalogAction&&url.includes('/wp-json/wp/v2/')&&(opts?.credentials!=='omit'||opts.redirect!=='error'||opts.headers?.Authorization)){
       throw Error('Unexpected public WordPress audit request');
     }
     if(url.includes('/wp-json/wp/v2/media')){
       const params=new URL(url).searchParams;
       if(catalogAction&&!params.has('include'))return Response.json([
         inlineSource,
         {id:22,media_type:'file',mime_type:'video/mp4',source_url:'https://source.example.com/wp-content/uploads/guide.mp4',alt_text:'Guide clip'},
         {...inlineSource,id:23,source_url:'https://source.example.com/wp-content/uploads/missing.webp'},
       ],{headers:{'X-WP-Total':'3','X-WP-TotalPages':'1'}});
       if(params.get('include')!=='21'&&!(catalogAction&&params.get('include')==='21,999'))throw Error('Unexpected WordPress attachment lookup');
       return new Response(JSON.stringify([inlineSource]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
     }
     if(catalogAction&&url.includes('/wp-json/wp/v2/posts'))return Response.json([],{headers:{'X-WP-Total':'0','X-WP-TotalPages':'0'}});
     if(url.includes('/wp-json/wp/v2/pages'))return new Response(JSON.stringify([
       {id:8,status:'publish',slug:'wp-guide',title:{rendered:'WP guide &amp; care'},content:{rendered:'<p><a href="/help/" onclick="unsafe()">Help</a></p><img class="wp-image-21" src="/wp-content/uploads/guide.webp" alt="Texture" onerror="unsafe()">'}},
       {id:9,status:'publish',slug:'wp-fashion',title:{rendered:'WP fashion'},content:{rendered:'<p>Fashion</p>'+Array.from({length:111},(_,i)=>'<img src="/wp-content/uploads/'+(i%92)+'.png">').join('')}}
     ]),{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
     if(url.includes('/wp-json/wc/v3/products/brands')&&brandMembersFixture){
       if(new URL(url).searchParams.get('slug')!=='sample-brand'||opts.cache!=='no-store')throw Error('Unexpected WooCommerce brand term read');
       return Response.json([{id:3,name:'Sample Brand',slug:'sample-brand'}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
     }
     if(url.includes('/wp-json/wc/v3/products/categories')&&isCollectionFixture())return new Response(JSON.stringify([{id:3,name:'Sample',slug:'sample'}]),{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
     if(url.includes('/wp-json/wc/v3/products/categories'))return new Response(JSON.stringify([
       {id:1,name:'Sample catalog category',slug:'sample-catalog-category'},
       {id:2,name:'Other catalog category',slug:'other-catalog-category'},
     ]),{status:200,headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
     if(url.includes('/wp-json/wc/v3/products')){
       if(productMetadataFixture){
        const {pathname,searchParams,origin}=new URL(url),include=searchParams.get('include'),fields=searchParams.get('_fields');
        const productsPath='/wp-json/wc/v3/products',variationPath=productsPath+'/38963/variations',sku=searchParams.get('sku');
        if(origin!=='https://source.example.com'||opts.method!=='GET'||opts.cache!=='no-store'||opts.credentials!=='omit'||opts.redirect!=='error'||
           searchParams.get('page')!=='1'||searchParams.get('orderby')!=='id'||searchParams.get('order')!=='asc'||searchParams.get('context')!=='edit')
         throw Error('Unexpected WooCommerce metadata transport');
        const response=rows=>Response.json(rows,{headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':'1'}});
        if(sku!==null){
         const source=variantMetadataSources.find(row=>row.sku===sku);
         if(!source||pathname!==productsPath||include!==null||fields!=='id,parent_id,sku'||
            searchParams.get('per_page')!=='100'||searchParams.get('status')!=='any')throw Error('Unexpected WooCommerce variant SKU selection');
         return response([{id:source.id,parent_id:source.parent_id,sku:source.sku}]);
        }
        if(searchParams.get('per_page')!=='25'||searchParams.get('status')!=='publish')throw Error('Unexpected WooCommerce metadata scope');
        if(pathname===productsPath&&include==='38963'){
         if(!['id,status,date_modified_gmt,type,attributes,variations','id,status,date_modified_gmt,type,attributes,variations,weight'].includes(fields))
          throw Error('Unexpected WooCommerce variant parent fields');
         return response([variantMetadataParent]);
        }
        if(pathname===variationPath){
         const variantFields='id,status,date_modified_gmt,parent_id,sku,attributes,';
         if(!['39497,39498','39497'].includes(include)||![variantFields+'meta_data',variantFields+'weight,virtual,downloadable'].includes(fields))
          throw Error('Unexpected WooCommerce variant metadata scope');
         variantMetadataIncludes.push(include);
         return response(variantMetadataSources.filter(row=>include.split(',').includes(String(row.id))));
        }
        const key=fields?.split(',').at(-1),selected=key==='short_description'?'411':'412';
        if(pathname!==productsPath||!['411,412',selected].includes(include)||
           !['short_description','attributes'].includes(key)||fields!=='id,status,date_modified_gmt,'+key)
         throw Error('Unexpected WooCommerce product metadata scope');
        targetedLinks.includes.push(include);
        const rows=productMetadataSources.filter(row=>include.split(',').includes(String(row.id))).map(
         ({id,status,date_modified_gmt,...values})=>({id,status,date_modified_gmt,[key]:values[key]}));
        return response(rows);
       }
       const fixture=sessionStorage.getItem('mock-source-changed')==='yes'?{...linkSource,virtual:true}:linkSource;
       if(exactMappedPreview){
         const {pathname,searchParams,origin}=new URL(url);
         if(exactVariantPreview&&pathname==='/wp-json/wc/v3/products/87/variations'&&opts.method==='GET'){
           return Response.json(mappedVariations,{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
         }
         if(origin!=='https://source.example.com'||pathname!=='/wp-json/wc/v3/products'||opts.method!=='GET'||opts.credentials!=='omit'||opts.redirect!=='error'||opts.cache!=='no-store'||
            searchParams.get('include')!==(exactRedirectPreview?'87,89':'87')||searchParams.get('page')!=='1'||searchParams.get('per_page')!=='100'||
            searchParams.get('orderby')!=='id'||searchParams.get('order')!=='asc')throw Error('Unexpected exact mapped WooCommerce product read');
         mappedProductIncludes.push(searchParams.get('include'));
         if(exactRedirectPreview)return Response.json([
          {...fixture,permalink:'https://source.example.com/product/legacy-cream'},
          {id:89,permalink:'https://source.example.com/product/draft-cream'},
         ],{headers:{'X-WP-Total':'2','X-WP-TotalPages':'1'}});
       }
       if(targetedLinkAction){
         const {pathname,searchParams,origin}=new URL(url),include=searchParams.get('include');
         const matchedSource=correctionGroups.find(({source})=>include===String(source.id)||searchParams.get('sku')===source.sku)?.source;
         if(matchedSource&&origin==='https://source.example.com'&&
            pathname==='/wp-json/wc/v3/products'&&opts.method==='GET'&&opts.credentials==='omit'&&opts.redirect==='error'){
           if(linkedStockReads.length&&opts.cache==='no-store')linkedStockReads.push(include?'woo:'+include:'sku:'+matchedSource.sku);
           if(include)return Response.json([matchedSource],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
           if(searchParams.get('context')!=='edit'||searchParams.get('status')!=='any')throw Error('Incomplete source SKU lookup');
           return Response.json([{id:matchedSource.id,parent_id:0,sku:matchedSource.sku}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
         }
         if(origin!=='https://source.example.com'||pathname!=='/wp-json/wc/v3/products'||opts.method!=='GET'||opts.credentials!=='omit'||opts.redirect!=='error'||
            (include!==null&&include!=='87,89')||searchParams.get('page')!=='1'||searchParams.get('per_page')!=='100'||searchParams.get('orderby')!=='id'||searchParams.get('order')!=='asc')
           throw Error('Unexpected targeted WooCommerce product read');
         if(searchParams.has('sku')){
           if(include!==null||searchParams.get('sku')!==fixture.sku||searchParams.get('_fields')!=='id,parent_id,sku')throw Error('Unexpected WooCommerce SKU lookup');
           return Response.json([{id:fixture.id,parent_id:0,sku:fixture.sku}],{headers:{'X-WP-Total':'1','X-WP-TotalPages':'1'}});
         }
         targetedLinks.includes.push(include);
       }
       if(verifiedMembersFixture){
         const {searchParams}=new URL(url);
         const kind=brandMembersFixture?'brand':'category',taxonomy=brandMembersFixture?'brands':'categories';
         if(opts.method!=='GET'||opts.cache!=='no-store'||searchParams.get(kind)!=='3'||searchParams.get('status')!=='publish'||
            searchParams.get('_fields')!=='id,slug,status,'+taxonomy)throw Error('Unexpected verified collection member read');
       }
       const rows=isCollectionFixture()?(verifiedMembersFixture?[87,88,89]:[87,88]).map(id=>({id,status:'publish',[brandMembersFixture?'brands':'categories']:[{id:3}],
        ...(verifiedMembersFixture?{slug:'woo-member-'+id}:{})})):
        isLinkFixture()||orderAction||targetedLinkAction?[fixture]:[];
       return new Response(JSON.stringify(rows),{status:200,headers:{'X-WP-Total':String(rows.length),'X-WP-TotalPages':rows.length?'1':'0'}});
     }
     if(url.startsWith('https://source.example.com/'))return new Response(JSON.stringify(new URL(url).pathname==='/collections.json'?{collections:[]}:{products}),{status:200,headers:{'Content-Type':'application/json'}});
     return original(input,opts);
   };
 },{translations,auditTag,orderReferenceTarget,customerAuditTag,secondCustomerAuditTag,districtValue,discountCases,operationNames,customerOperationNames,districtOperationNames,catalogOperationNames,targetedLinkOperationNames,additionalOperationNames,orderOperationNames,recoveryOperationNames,discountOperationNames,inlineFilename,videoFilename});
 await page.goto(base);
 const heading=async text=>page.waitForFunction(t=>document.querySelector('s-page,s-admin-action')?.getAttribute('heading')===t,text,{timeout:15000});
 const action=async text=>{const target=page.locator('s-page s-button,s-admin-action s-button').filter({hasText:text}).first();assert.equal(await target.evaluate(el=>el.disabled),false,text+' must be enabled');return target.evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})))};
 const field=async(label,value)=>page.locator('[label="'+label+'"]').first().evaluate((el,v)=>{if(typeof v==='boolean')el.checked=v;else el.value=v;el.dispatchEvent(new Event(typeof v==='boolean'||el.localName==='s-select'?'change':'input',{bubbles:true,composed:true}))},value);
 const link=async text=>page.locator('s-page s-link').filter({hasText:text}).first().evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 await heading('Migrations');await page.waitForFunction(()=>document.body.textContent.includes('Start your first migration'));
 await action('New migration');await heading('New migration');
 await field('Shopify storefront or collection URL','https://source.example.com');await action('Continue');await heading('Migration options');
 await action('Scan catalog');await heading('https://source.example.com');
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 const detailUrl=page.url();
 await link('View products');await heading('Products');
 await page.waitForFunction(()=>document.querySelectorAll('s-table-body s-table-row').length===2);
 await link('Linen dress');await heading('Linen dress');
 assert.match(await page.locator('s-page').textContent(),/Variants/);
 await link('Products');await heading('Products');
 await action('Exclude results');assert.match(await page.locator('s-page').textContent(),/0 of 2 included/);
 await action('Include results');assert.match(await page.locator('s-page').textContent(),/2 of 2 included/);
 await action('Review migration');await heading('Review migration');
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await field('I have permission to reuse this catalog and its images.',true);
 await field('I verified the source prices for USD; no conversion is applied.',true);
 const confirmation=page.locator('s-modal#confirm-import');
 const confirmImport=async()=>{await action('Import catalog');await confirmation.waitFor({state:'visible'});await confirmation.locator('s-button[slot="primary-action"]').click()};
 await action('Import catalog');await confirmation.waitFor({state:'visible'});
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await confirmation.locator('s-button[slot="secondary-actions"]').click();await confirmation.waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await confirmImport();
 await heading('Migration activity');
 await page.waitForFunction(()=>document.body.textContent.includes('2 of 2 records processed'));
 await page.waitForFunction(()=>window.__saved?.history?.[0]?.completed===true);
 assert.equal(await page.evaluate(()=>window.__writes.length),2);assert.equal(await page.evaluate(()=>window.__saved.active.rows.every(r=>r.state==='created')),true);
 assert.equal(await page.evaluate(()=>window.__writes.every(w=>w.input.status==='DRAFT')),true);
 await link('Migration');await heading('https://source.example.com');
 assert.equal(page.url(),detailUrl);
 // Exercise the unified merchant flow using the same compiled extension.
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await field('WooCommerce installation URL','https://source.example.com');
 await field('Consumer key','ck_'+'a'.repeat(40));
 await field('Consumer secret','cs_'+'b'.repeat(40));
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await field('Remember WooCommerce connection',true);
 const phrase='Unique browser test passphrase';
 await field('Passphrase (16–256 characters)',phrase);
 await field('Confirm passphrase',phrase);
 await action('Continue to data selection');
 await page.locator('s-section[heading="Data to migrate"]').waitFor({state:'attached'});
 assert.equal(await page.locator('s-checkbox[label="Read-only Shopify Bulk API scan"]').count(),0);
 const savedKey=await page.evaluate(()=>localStorage.getItem('mock-woo-connection'));
 for(const value of ['ck_'+'a'.repeat(40),'cs_'+'b'.repeat(40),phrase,'https://source.example.com'])assert.ok(!savedKey.includes(value));
 await page.locator('s-app-nav s-link[href="/incremental"]').evaluate(el=>el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,composed:true})));
 await heading('WooCommerce incremental migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-password-field[label="Consumer secret"]').count(),0);
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').count(),0);
 // An existing vault with no trusted browser must unlock once, then survive reloads.
 await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('mock-storage:storeclone:woo-browser:'))localStorage.removeItem(key)});
 await page.reload();await heading('WooCommerce full-store migration');
 await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)','Incorrect attempt at unlock');await action('Unlock saved connection');
 await page.getByText('Check your passphrase or reconnect.',{exact:true}).waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await page.reload();await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').count(),0);
 assert.equal(await page.locator('s-page s-button').filter({hasText:'Continue to data selection'}).evaluate(el=>el.disabled),true);
 await page.evaluate(()=>localStorage.setItem('mock-woo-api-route',JSON.stringify({compareDigest:'route-revision',value:JSON.stringify({route:{canonicalUrl:'https://source.example.com',apiUrl:'https://legacy.source.example.com'}})})));
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await page.locator('s-section[heading="Data to migrate"]').waitFor({state:'attached'});
 await field('Select all initial migration modules',false);
 await field('Customers and addresses',true);
 await action('Scan selected data');
 await page.waitForFunction(()=>document.body.textContent.includes('Eligibility checked on processing'));
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await field('I verified the source and destination, understand the selected updates and exports, and authorize this migration',true);
 await action('Start full migration');
 await page.waitForFunction(()=>document.body.textContent.includes('1 processed · 1 submitted'));
 await page.waitForFunction(()=>document.body.textContent.includes('Start a fresh preview'));
 assert.equal(await page.evaluate(()=>window.__writes.filter(w=>w.customer).length),1);
 assert.deepEqual(new Set(await page.evaluate(()=>window.__wooAliasReads)),new Set(['/wp-json/wc/v3/settings/general/woocommerce_currency','/wp-json/wc/v3/customers']));
 assert.equal(await page.evaluate(()=>localStorage.getItem('mock-woo-connection')),savedKey);
 await page.evaluate(()=>localStorage.removeItem('mock-woo-api-route'));
 await action('Prepare consolidated CSV');
 const download=page.locator('s-button[download="storeclone-report.csv"]');
 const reportCsv=decodeURIComponent((await download.getAttribute('href')).split(',').slice(1).join(','));
 assert.ok(reportCsv.startsWith('\uFEFF'));assert.match(reportCsv,/customers/);
 assert.equal(await page.locator('s-text-area').count(),0);await action('Show CSV');
 assert.equal(await page.locator('s-text-area').evaluate(el=>el.value),reportCsv.slice(1));
 await page.locator('s-app-nav s-link[href="/migrations"]').click();await heading('Migrations');
 await action('New migration');await heading('New migration');await field('Source platform','woocommerce');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-password-field[label="Consumer secret"]').count(),0);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');await heading('Migration options');
 await action('Scan catalog');await heading('https://source.example.com');
 await link('View collections');await heading('Collections');
 await action('Exclude results');
 await field('Search collections','Sample catalog category');
 await action('Include results');
 assert.match(await page.locator('s-page').textContent(),/1 of 2 included/);
 await link('Migration');await heading('https://source.example.com');
 await action('Collections only');await action('Review migration');await heading('Review migration');
 await field('I have permission to reuse this catalog and its images.',true);
 await field('I verified USD → USD at multiplier 1.',true);
 await action('Import catalog');await confirmation.waitFor({state:'visible'});
 assert.match(await confirmation.textContent(),/0 new products and 1 new collections/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:true}]);
 await confirmation.locator('s-button[slot="primary-action"]').click();await heading('Migration activity');
 await page.waitForFunction(()=>window.__saved?.active?.rows?.[0]?.state==='created');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:true},{collection:'sample-catalog-category'}]);
 await page.goto(base+'/additional');
 await page.locator('s-page s-link[href="shopify:admin/products"]',{hasText:'Open Products'}).waitFor({state:'attached'});
 await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
 const linkProductsInAdmin=page.locator('s-link[href="shopify:admin/products"]',{hasText:'Open Products to link WooCommerce products'});
 await linkProductsInAdmin.waitFor({state:'attached'});
 await page.evaluate(()=>sessionStorage.setItem('mock-shipping-preview','yes'));
 const shipping=page.locator('s-checkbox[label="Requires shipping"]');
 const scanVariantUpdate=async(policy=false)=>{
  await page.reload();await heading('Additional WooCommerce data');
  await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
  await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
  await action('Continue to data selection');
  await field('Data to migrate','product_updates');
  assert.equal(await shipping.evaluate(el=>el.checked),false);
  const backorders=page.locator('s-checkbox[label="Backorder policy"]');
  assert.equal(await backorders.evaluate(el=>el.checked),false);
  await field(policy?'Backorder policy':'Requires shipping',true);
  await action('Scan source page');
  const reviewed=policy?page.locator('s-checkbox[label="Backorder policy · Allow 1 · Deny 0"]'):shipping;
  await reviewed.waitFor({state:'attached'});
  assert.equal(await reviewed.evaluate(el=>el.checked),true);
  assert.equal(await page.evaluate(()=>window.__writes.length),0);
  await field('I confirm this destination and selected records',true);
 };
 await scanVariantUpdate();
 await page.evaluate(()=>sessionStorage.setItem('mock-source-changed','yes'));
 await action('Import selected records');
 await page.getByText('Source page changed. Close the checkpoint and rescan.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-source-changed'));
 await scanVariantUpdate();
 await action('Import selected records');
 await page.getByText('1 updated · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{shipping:'gid://shopify/ProductVariant/87'}]);
 await scanVariantUpdate(true);
 await action('Import selected records');
 await page.getByText('1 updated · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{backorder:'gid://shopify/ProductVariant/87'}]);
 await page.evaluate(()=>{sessionStorage.removeItem('mock-shipping-preview');sessionStorage.setItem('mock-exact-mapped-preview','yes')});
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','product_updates');
 const mappedSourcePage=page.locator('s-number-field[label="Source page (100 records)"]');
 const mappedDemo=page.locator('s-checkbox[label="Demo: five records"]');
 const mappedPageScan=page.getByText('Scan source page',{exact:true});
 await mappedSourcePage.waitFor({state:'attached'});
 assert.equal(await mappedDemo.count(),1);
 assert.equal(await mappedPageScan.count(),1);
 assert.equal(await page.locator('s-text-field[label="WooCommerce product IDs"]').getAttribute('details'),
  'Separate up to 25 IDs with commas or spaces. Leave blank to scan a source page.');
 await field('WooCommerce product IDs','87');
 await mappedSourcePage.waitFor({state:'detached'});
 assert.equal(await mappedDemo.count(),0);
 assert.equal(await mappedPageScan.count(),0);
 await field('Inventory destination','gid://shopify/Location/44');
 await action('Preview selected products');
 await page.locator('s-checkbox[label*="WooCommerce product 87"]').waitFor({state:'attached'});
 await page.getByText('Shopify product 87 · legacy-cream',{exact:true}).waitFor({state:'attached'});
 const mappedVariant=page.getByText(/^Shopify variant 87.* · Price 10\.00 → 12\.50 · Available quantity 2 → 7$/);
 await mappedVariant.waitFor({state:'attached'});
 assert.equal(await page.getByText(/Compare-at price/).count(),0);
 const updateSelected=page.locator('s-admin-action s-button',{hasText:'Update selected products'});
 assert.equal(await updateSelected.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__mappedProductIncludes),['87']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 const targetVariantLabel='Include changes for Shopify variant 87 · LEGACY-87';
 const siblingVariantLabel='Include changes for Shopify variant 88 · LEGACY-88';
 const previewVariants=async mode=>{
  await page.evaluate(value=>sessionStorage.setItem('mock-exact-mapped-preview',value),mode);
  await page.reload();await heading('Additional WooCommerce data');
  await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
  await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
  await action('Continue to data selection');
  await field('Data to migrate','product_updates');
  await field('WooCommerce product IDs','87');
  await field('Inventory destination','gid://shopify/Location/44');
  await field(mode==='policy'?'Backorder policy':'Requires shipping',true);
  await action('Preview selected products');
  await page.locator('s-checkbox[label="'+targetVariantLabel+'"]').waitFor({state:'attached'});
 };
 await previewVariants('split');
 await page.locator('s-checkbox[label="'+siblingVariantLabel+'"]').waitFor({state:'attached'});
 await page.getByText('Available quantity 2 → 7',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Requires shipping false → true',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await previewVariants('variants');
 const siblingQuantity=page.locator('s-checkbox[label="Shopify variant 88 · LEGACY-88 · Available quantity 4 → 5"]');
 assert.equal(await siblingQuantity.evaluate(el=>el.checked&&!el.disabled),true);
 await field(siblingVariantLabel,false);
 assert.equal(await siblingQuantity.evaluate(el=>!el.checked&&el.disabled),true);
 await field('I confirm this destination and selected records',true);
 await action('Update selected products');
 await page.getByText('1 updated · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{shipping:'gid://shopify/ProductVariant/87'},
  {quantity:{inventoryItemId:'gid://shopify/InventoryItem/87',locationId:'gid://shopify/Location/44',quantity:7,changeFromQuantity:2}}]);
 await previewVariants('policy');
 const policySummary=async(allow,deny)=>assert.equal(await page.locator('s-checkbox[label="Backorder policy · Allow '+allow+' · Deny '+deny+'"]').count(),1);
 await policySummary(1,1);
 await field(siblingVariantLabel,false);
 await policySummary(1,0);
 await field(targetVariantLabel,false);
 await policySummary(0,0);
 await field(siblingVariantLabel,true);
 await policySummary(0,1);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-exact-mapped-preview','redirects'));
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','redirects');
 await field('WooCommerce product IDs','89, 87');
 await action('Preview selected products');
 await page.getByText('1 selected · 0 skipped · 1 review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('/product/legacy-cream → /products/legacy-cream',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-checkbox[label="Record 2 · WooCommerce product 89 — review"]').evaluate(el=>el.disabled),true);
 assert.equal(await page.getByText('Create selected redirects',{exact:true}).evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__mappedProductIncludes),['87,89']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{sessionStorage.removeItem('mock-exact-mapped-preview');sessionStorage.setItem('mock-collection-preview','yes')});
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','collection_merge');await field('Woo category slug','sample');
 await action('Scan source page');
 await page.locator('s-checkbox[label*="Sample · 1 present · 1 to add · 0 unmapped"]').waitFor({state:'attached'});
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 const addButton=page.locator('s-admin-action s-button').filter({hasText:'Add collection members'});
 assert.equal(await addButton.evaluate(el=>el.disabled),true);
 await field('I confirm this destination and selected records',true);
 await action('Add collection members');
 await page.getByText('1 updated · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{updated:'gid://shopify/Collection/88'}]);
 await page.evaluate(()=>sessionStorage.setItem('mock-verified-collection-members','yes'));
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','collection_merge');await field('Woo category slug','sample');
 const verifiedMembersLabel='Add only verified members';
 assert.equal(await page.locator('s-checkbox[label="'+verifiedMembersLabel+'"]').evaluate(el=>el.checked),false);
 await field(verifiedMembersLabel,true);
 const createCategoryLabel='Create missing unpublished category';
 const categoryId=page.locator('s-text-field[label="WooCommerce category ID"]');
 await field(createCategoryLabel,true);
 const categoryPreview=page.getByText('Preview unpublished category',{exact:true});
 assert.equal(await categoryPreview.evaluate(el=>el.disabled),true);
 await field('WooCommerce category ID','1e3');
 assert.equal(await categoryPreview.evaluate(el=>el.disabled),true);
 await field('WooCommerce category ID','11');
 assert.equal(await categoryPreview.evaluate(el=>el.disabled),false);
 await field('WooCommerce collection type','brand');
 assert.equal(await categoryId.count(),0);
 assert.equal(await page.locator('s-checkbox[label="'+createCategoryLabel+'"]').count(),0);
 await field('WooCommerce collection type','category');
 assert.equal(await page.locator('s-checkbox[label="'+createCategoryLabel+'"]').evaluate(el=>el.checked),false);
 assert.equal(await categoryId.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Scan source page');
 await page.locator('s-checkbox[label*="Sample · 1 present · 1 to add · 1 unmapped · 1 unmatched"]').waitFor({state:'attached'});
 await page.getByText('WooCommerce product 87 · legacy-cream · Already present',{exact:true}).waitFor({state:'attached'});
 await page.getByText('WooCommerce product 88 · new-member · To add',{exact:true}).waitFor({state:'attached'});
 await page.getByText('WooCommerce product 89 · Review source link',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__collectionMutations),[]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 const addVerified=page.getByText('Add verified members',{exact:true});
 const verifiedConfirmationLabel='I confirm this collection and its proposed additions';
 const verifiedConfirmation=page.locator('s-checkbox[label="'+verifiedConfirmationLabel+'"]');
 assert.equal(await verifiedConfirmation.evaluate(el=>el.checked),false);
 assert.equal(await addVerified.evaluate(el=>el.disabled),true);
 await field(verifiedConfirmationLabel,true);
 await action('Add verified members');
 await page.getByText('1 updated · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 source product needs verified links.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{updated:'gid://shopify/Collection/88'}]);
 await page.evaluate(()=>sessionStorage.setItem('mock-brand-collection-members','yes'));
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','collection_merge');
 await field('Woo category slug','sample');
 await field(verifiedMembersLabel,true);
 await field('WooCommerce collection type','brand');
 assert.equal(await page.locator('s-text-field[label="Woo category slug"]').count(),0);
 assert.equal(await page.locator('s-text-field[label="WooCommerce brand slug"]').evaluate(el=>el.value??''),'');
 await field('WooCommerce brand slug','sample-brand');
 await action('Scan source page');
 await page.locator('s-checkbox[label*="Sample Brand · 1 present · 1 to add · 1 unmapped · 1 unmatched"]').waitFor({state:'attached'});
 await page.getByText('WooCommerce product 88 · new-member · To add',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.getByText('Add verified members',{exact:true}).evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-brand-collection-members');
  sessionStorage.removeItem('mock-verified-collection-members');
  sessionStorage.removeItem('mock-collection-preview');
  sessionStorage.removeItem('mock-shipping-preview');
  sessionStorage.setItem('mock-order-audit','yes');
 });
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','orders_audit');await action('Scan source page');
 await page.locator('s-checkbox[label="Record 1 — eligible"]').waitFor({state:'attached'});
 await field('I confirm this destination and selected records',true);await action('Prepare CSV');
 const auditDownload=page.locator('s-button[download="storeclone-orders_audit-page-1.csv"]');
 const auditCsv=decodeURIComponent((await auditDownload.getAttribute('href')).split(',').slice(1).join(','));
 const [auditHeader,auditRecord]=auditCsv.replace(/^\uFEFF/,'').trimEnd().split('\r\n');
 const auditValues=[...auditRecord.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(([,value])=>value.replaceAll('""','"'));
 const auditRow=Object.fromEntries(auditHeader.split(',').map((name,i)=>[name,auditValues[i]]));
 assert.equal(auditRow.destination_current_total,'10.00');
 assert.equal(auditRow.destination_current_tax,'0.00');
 for(const name of ['order_summary_match','payment_ledger_match','line_items_match','match'])assert.equal(auditRow[name],'review',name);
 for(const name of ['billing_address_match','buyer_email_match','buyer_phone_match'])assert.equal(auditRow[name],'missing',name);
 for(const name of ['catalog_mapping_match','customer_link_match','closed_at_match','line_amounts_match','line_source_identity_match','shipping_lines_match','discount_codes_match'])assert.equal(auditRow[name],'matched',name);
 assert.doesNotMatch(auditCsv,/Private fixture|12025550197|fixture-buyer@example\.com/);
 assert.equal(await page.evaluate(()=>window.__writes.length),0);
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 const customersLink=page.locator('s-admin-action s-link').filter({hasText:'Open Customers for customer audits'});
 assert.equal(await customersLink.getAttribute('href'),'shopify:admin/customers');
 assert.equal(await page.locator('s-option[value="customers_audit"]').count(),0);
 assert.equal(await page.locator('s-checkbox[label="Keep Bangladesh district metadata"]').evaluate(el=>el.checked),false);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-customer-selection-preview','yes'));
 const customerIdsLabel='WooCommerce customer IDs';
 const customerIdsField=page.locator(`s-text-area[label="${customerIdsLabel}"]`);
 const sourcePageField=page.locator('s-number-field[label="Source page (100 records)"]');
 assert.equal(await customerIdsField.count(),1);
 assert.equal(await sourcePageField.count(),1);
 await field(customerIdsLabel,'203, 203');
 assert.equal(await sourcePageField.count(),0);
 assert.equal(await page.locator('s-checkbox[label="Demo: five records"]').count(),0);
 await action('Preview selected customers');
 assert.equal(await customerIdsField.getAttribute('error'),'Enter up to 50 different WooCommerce customer IDs.');
 assert.deepEqual(await page.evaluate(()=>window.__customerSelectionReads||[]),[]);
 await field(customerIdsLabel,'  ');
 assert.equal(await sourcePageField.count(),1);
 await action('Scan source page');
 assert.deepEqual(await page.evaluate(()=>window.__customerSelectionReads.map(([include,page])=>[include,page])),[[null,1]]);
 const customerReview=page.locator('s-section[heading="Review migration batch"]');
 await customerReview.waitFor({state:'attached'});
 const firstCustomer='Record 1 · WooCommerce customer 1 — eligible';
 const exactCustomer='Record 2 · WooCommerce customer 203 — eligible';
 const customerOptions=customerReview.locator(`s-checkbox[label="${firstCustomer}"],s-checkbox[label="${exactCustomer}"]`);
 assert.deepEqual(await customerOptions.evaluateAll(rows=>rows.map(row=>row.checked)),[true,true]);
 assert.doesNotMatch(await customerReview.evaluate(el=>el.outerHTML),/Test Person|Private selection fixture|fixture@example\.com|selection-only@example\.test/);
 const customerConfirmation='I confirm this destination and selected records';
 const confirmCustomer=customerReview.locator(`s-checkbox[label="${customerConfirmation}"]`);
 const importCustomers=customerReview.getByText('Import selected records',{exact:true});
 assert.equal(await importCustomers.evaluate(el=>el.disabled),true);
 await field(customerConfirmation,true);
 assert.equal(await importCustomers.evaluate(el=>el.disabled),false);
 await action('Clear customer selection');
 await customerReview.getByText('0 selected · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await customerOptions.evaluateAll(rows=>rows.map(row=>row.checked)),[false,false]);
 assert.equal(await confirmCustomer.evaluate(el=>el.checked),false);
 assert.equal(await importCustomers.evaluate(el=>el.disabled),true);
 await field(exactCustomer,true);
 await customerReview.getByText('1 selected · 0 skipped · 0 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await customerOptions.evaluateAll(rows=>rows.map(row=>row.checked)),[false,true]);
 assert.equal(await importCustomers.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Discard preview');
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await page.evaluate(()=>sessionStorage.setItem('mock-customer-selection-preview','exact'));
 await field('Demo: five records',true);
 await field('Keep Bangladesh district metadata',true);
 await field(customerIdsLabel,'203\n1');
 await action('Preview selected customers');
 await customerReview.getByText('2 selected source customers',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__customerSelectionReads.slice(1)),[['1,203',1,'no-store']]);
 assert.deepEqual(await customerOptions.evaluateAll(rows=>rows.map(row=>row.checked)),[true,true]);
 assert.doesNotMatch(await customerReview.evaluate(el=>el.outerHTML),/309|Private selection fixture|@example\./);
 assert.equal(await importCustomers.evaluate(el=>el.disabled),true);
 await field(firstCustomer,false);
 await field(customerConfirmation,true);
 assert.deepEqual(await customerOptions.evaluateAll(rows=>rows.map(row=>row.checked)),[false,true]);
 assert.equal(await importCustomers.evaluate(el=>el.disabled),false);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Import selected records');
 const customerResults=page.locator('s-section[heading="Results"]');
 await customerResults.getByText('1 saved · 0 skipped · 1 review',{exact:true}).waitFor({state:'attached'});
 await customerResults.getByText('Record 2 · Saved · District in metadata. Review the native address.',{exact:true}).waitFor({state:'attached'});
 assert.equal(await customerResults.locator('s-link').getAttribute('href'),'shopify:admin/customers/501');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:203}]);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-customer-selection-preview');
  sessionStorage.setItem('mock-exact-coupon-import','yes');
 });
 await page.reload();await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','coupons');
 const couponIdsLabel='WooCommerce coupon IDs';
 const couponIdsField=page.locator(`s-text-area[label="${couponIdsLabel}"]`);
 const couponUpdateLabel='Update amounts and limits for mapped, inactive, unused store-wide discounts.';
 const updateCoupon=page.locator(`s-checkbox[label="${couponUpdateLabel}"]`);
 const demoCoupon=page.locator('s-checkbox[label="Demo: five records"]');
 assert.equal(await couponIdsField.count(),1);
 await field('Source page (100 records)','2');
 await field(couponUpdateLabel,true);
 await field('Demo: five records',true);
 await field(couponIdsLabel,'302, 302');
 assert.equal(await sourcePageField.count(),0);
 assert.equal(await updateCoupon.count(),0);
 assert.equal(await demoCoupon.count(),0);
 await action('Preview selected coupons');
 assert.equal(await couponIdsField.getAttribute('error'),'Enter up to 25 different WooCommerce coupon IDs.');
 assert.deepEqual(await page.evaluate(()=>window.__couponSourceReads),[]);
 await field(couponIdsLabel,'  ');
 assert.equal(await sourcePageField.getAttribute('value'),'2');
 assert.equal(await updateCoupon.evaluate(el=>el.checked),true);
 assert.equal(await demoCoupon.evaluate(el=>el.checked),true);
 await field(couponIdsLabel,'302\n301');
 await action('Preview selected coupons');
 const couponReview=page.locator('s-section[heading="Review migration batch"]');
 await couponReview.getByText('2 selected source coupons',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__couponSourceReads),[{page:'1',include:'301,302'}]);
 const firstCoupon='Record 1 · WooCommerce coupon 301 — eligible';
 const secondCoupon='Record 2 · WooCommerce coupon 302 — eligible';
 const couponRows=couponReview.locator(`s-checkbox[label="${firstCoupon}"],s-checkbox[label="${secondCoupon}"]`);
 assert.deepEqual(await couponRows.evaluateAll(rows=>rows.map(row=>row.checked)),[true,true]);
 assert.doesNotMatch(await couponReview.innerHTML(),/synthetic-(?:exact|drift)-coupon/);
 const createCoupons=couponReview.getByText('Create selected inactive coupons',{exact:true});
 assert.equal(await createCoupons.evaluate(el=>el.disabled),true);
 await field(customerConfirmation,true);
 await field(firstCoupon,false);
 assert.deepEqual(await couponRows.evaluateAll(rows=>rows.map(row=>row.checked)),[false,true]);
 assert.equal(await createCoupons.evaluate(el=>el.disabled),true);
 await field(customerConfirmation,true);
 assert.equal(await createCoupons.evaluate(el=>el.disabled),false);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-exact-coupon-import'));
 await page.goto(base+'/customer-audit');
 await page.locator('s-admin-action[heading="StoreClone customer audit"]').waitFor({state:'attached'});
 await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 assert.equal(await page.getByText('Forget saved connection',{exact:true}).count(),0);
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Audit all customers');
 await page.getByText('0 matched · 0 missing · 1 review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Customers eligible for district metadata · 1',{exact:true}).waitFor({state:'attached'});
 const bulkAuditDownload=page.locator('s-button[download="storeclone-customer-audit-1.csv"]');
 const bulkAuditCsv=decodeURIComponent((await bulkAuditDownload.getAttribute('href')).split(',').slice(1).join(','));
 assert.match(bulkAuditCsv,/source_customer_hash,match,source_link_match/);
 assert.match(bulkAuditCsv,/"review","matched","matched","review","matched"/);
 assert.match(bulkAuditCsv,/billing_district_address_match,shipping_district_address_match,district_metadata_backfill/);
 assert.match(bulkAuditCsv,/billing_default_address,billing_address_first_name_match/);
 assert.match(bulkAuditCsv,/shipping_default_address,shipping_address_first_name_match/);
 const [bulkAuditRow]=await csvRows(bulkAuditDownload);
 assert.equal(bulkAuditRow.billing_district_address_match,'matched');
 assert.equal(bulkAuditRow.shipping_district_address_match,'');
 assert.equal(bulkAuditRow.district_metadata_backfill,'eligible');
 assert.equal(bulkAuditRow.billing_default_address,'review');
 assert.doesNotMatch(bulkAuditCsv,/fixture@example\.com|Changed|Customer\/101|District Fixture Road/);
 const shopifyOwnership=page.locator('s-section[heading="Shopify customer ownership"]');
 await shopifyOwnership.getByText('1 source links · 0 registration email matches · 0 need review · 0 no source match',{exact:true}).waitFor({state:'attached'});
 const customerOwnershipDownload=shopifyOwnership.locator('s-button[download="storeclone-shopify-customer-ownership-1.csv"]').filter({hasText:'Download Shopify ownership CSV'});
 const customerOwnershipCsv=decodeURIComponent((await customerOwnershipDownload.getAttribute('href')).split(',').slice(1).join(','));
 const [ownershipHeader,...ownershipRows]=customerOwnershipCsv.replace(/^\uFEFF/,'').trimEnd().split('\r\n');
 const shopifyCustomerHash=createHash('sha256').update(JSON.stringify(['destination.myshopify.com','shopify-customers','gid://shopify/Customer/101'])).digest('hex');
 const sourceCustomerHash=createHash('sha256').update(JSON.stringify(['https://source.example.com','customers',1])).digest('hex');
 assert.equal(sourceCustomerHash,bulkAuditRow.source_customer_hash);
 assert.equal(ownershipHeader,'shopify_customer_hash,ownership_status,source_customer_hash,source_candidates,source_tag_count');
 assert.deepEqual(ownershipRows,[`"${shopifyCustomerHash}","source_link","${sourceCustomerHash}","1","1"`]);
 assert.doesNotMatch(customerOwnershipCsv,/fixture@example\.com|gid:\/\/shopify|Test|Changed|Person|District Fixture Road|scwoo-/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field('Audit scope','page');
 await bulkAuditDownload.waitFor({state:'detached'});
 await shopifyOwnership.waitFor({state:'detached'});
 await action('Scan source page');
 const selectedCustomer=page.locator('s-checkbox[label="Record 1 · review"]');
 await selectedCustomer.waitFor({state:'attached'});
 assert.equal(await selectedCustomer.evaluate(el=>el.checked),true);
 await action('Prepare selected CSV');
 const customerDownload=page.locator('s-button[download="storeclone-customers_audit-page-1.csv"]');
 const customerAuditCsv=decodeURIComponent((await customerDownload.getAttribute('href')).split(',').slice(1).join(','));
 const [customerHeader,customerRecord]=customerAuditCsv.replace(/^\uFEFF/,'').trimEnd().split('\r\n');
 const customerAudit=Object.fromEntries(customerHeader.split(',').map((name,i)=>[name,customerRecord.split(',')[i]?.replace(/^"|"$/g,'')]));
 assert.equal(customerAudit.first_name_match,'matched');
 assert.equal(customerAudit.last_name_match,'review');
 assert.equal(customerAudit.email_match,'matched');
 assert.equal(customerAudit.source_link_match,'matched');
 assert.equal(customerAudit.billing_district_metadata_match,'missing');
 assert.equal(customerAudit.shipping_district_metadata_match,'');
 assert.doesNotMatch(customerAuditCsv,/fixture@example\.com|Changed|Customer\/101/);
 assert.equal(await shopifyOwnership.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-customer-page-address-detail','yes'));
 await field('Audit scope','page-details');
 await customerDownload.waitFor({state:'detached'});
 await action('Audit source page addresses');
 await page.getByText('Page 1 of 1 · 1 of 1 WooCommerce customers · 1 in Shopify',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Source identity conflicts are checked within this page.',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Matched district-free address and missing metadata · 1',{exact:true}).waitFor({state:'attached'});
 const pageDetailDownload=page.locator('s-button[download="storeclone-customer-audit-page-1-1.csv"]');
 const [pageDetailRow]=await csvRows(pageDetailDownload);
 assert.equal(pageDetailRow.source_customer_hash,bulkAuditRow.source_customer_hash);
 assert.equal(pageDetailRow.billing_district_address_match,'matched');
 assert.equal(pageDetailRow.district_metadata_backfill,'binding_verified');
 assert.equal(pageDetailRow.billing_default_address,'matched');
 assert.equal(pageDetailRow.billing_address_line_1_match,'matched');
 assert.equal(pageDetailRow.billing_address_province_match,'review');
 assert.deepEqual(await page.evaluate(()=>({pages:window.__customerDetailSource,writes:window.__writes})),{pages:[1,1],writes:[]});
 await page.evaluate(()=>sessionStorage.removeItem('mock-customer-page-address-detail'));
 await field('Audit scope','missing');
 await pageDetailDownload.waitFor({state:'detached'});
 const missingDownload=page.locator('s-button[download="storeclone-customers-1.csv"]').filter({hasText:'Download customer CSV'});
 await action('Prepare missing customer CSV');
 await page.getByText('0 ready · 1 existing',{exact:true}).waitFor({state:'attached'});
 assert.equal(await missingDownload.count(),0);
 await page.evaluate(()=>sessionStorage.setItem('mock-missing-customer','yes'));
 await action('Prepare missing customer CSV');
 await page.getByText('1 ready · 1 existing',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 pass prechecks for Keep Bangladesh district metadata in Additional data → Customers.',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 need direct import to preserve the address recipient’s name.',{exact:true}).waitFor({state:'attached'});
 const missingCsv=decodeURIComponent((await missingDownload.getAttribute('href')).split(',').slice(1).join(','));
 const missingRows=missingCsv.replace(/^\uFEFF/,'').trimEnd().split('\r\n');
 assert.equal(missingRows.length,2);
 assert.match(missingRows[0],/^First Name,Last Name,Email,Phone,Accepts Email Marketing,Accepts SMS Marketing/);
 assert.match(missingRows[1],/^"","Customer","missing-customer@example\.test","\+15125550104","no","no"/);
 assert.doesNotMatch(missingCsv,/fixture@example\.com|Customer\/101|distinct-recipient@|missing-district@/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-missing-customer'));
 await page.evaluate(()=>sessionStorage.setItem('mock-postcode-coverage','yes'));
 await field('Audit scope','postcodes');
 await action('Check postcode coverage');
 await page.getByText('2 WooCommerce customers checked',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Dhaka · 2 address records · 1 four-digit postcodes · 1 missing · 0 other formats',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Postcodes shared by Dhaka and other known districts · 1',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Address records with shared postcodes · Dhaka 1 · Other known districts 1',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-button[download]').count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-postcode-coverage'));
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/customer-district-backfill');
 const districtPanel=page.locator('s-admin-action[heading="Backfill WooCommerce districts"]');
 await districtPanel.waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 const districtCustomer=districtPanel.locator('s-checkbox[label="WooCommerce customer 1 · Billing"]');
 const unselectedDistrictCustomer=districtPanel.locator('s-checkbox[label="WooCommerce customer 2 · Billing"]');
 const districtConfirmLabel='I confirm saving district metadata for the 1 selected customers';
 const districtConfirm=districtPanel.locator('s-checkbox[label="'+districtConfirmLabel+'"]');
 const saveDistrict=districtPanel.locator('s-button').filter({hasText:'Save district metadata'});
 assert.equal(await districtCustomer.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__districtReads),[]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Preview');
 await districtPanel.getByText('2 eligible · 0 held for review',{exact:true}).waitFor({state:'attached'});
 await districtPanel.getByText('0 selected',{exact:true}).waitFor({state:'attached'});
 assert.equal(await districtCustomer.evaluate(el=>el.checked),false);
 assert.equal(await unselectedDistrictCustomer.evaluate(el=>el.checked),false);
 assert.equal(await districtConfirm.count(),0);
 assert.equal(await saveDistrict.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 assert.doesNotMatch(await districtPanel.innerText(),/fixture@example\.com|District Fixture Road/);
 await field('WooCommerce customer 1 · Billing',true);
 await districtPanel.getByText('1 selected',{exact:true}).waitFor({state:'attached'});
 assert.equal(await districtConfirm.evaluate(el=>el.checked),false);
 assert.equal(await unselectedDistrictCustomer.evaluate(el=>el.checked),false);
 assert.equal(await saveDistrict.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field(districtConfirmLabel,true);
 await action('Save district metadata');
 const districtResult=districtPanel.locator('s-banner[heading="District backfill finished"]');
 await districtResult.waitFor({state:'attached'});
 assert.equal(await districtResult.innerText(),'1 saved and verified · 0 already verified · 0 need review.');
 const savedDistrictCustomerId='gid://shopify/Customer/101',remainingDistrictCustomerId='gid://shopify/Customer/102';
 const expectedDistrictWrites=[{namespace:'$app',key:'woo_address_districts',type:'json',value:JSON.stringify(districtValue),ownerId:savedDistrictCustomerId,compareDigest:null}];
 assert.deepEqual(await page.evaluate(()=>window.__writes),expectedDistrictWrites);
 assert.deepEqual(await page.evaluate(()=>window.__districtIncludes),['1']);
 assert.deepEqual(await page.evaluate(()=>window.__districtReads.slice(-2)),[
  {ids:[savedDistrictCustomerId],metadata:[null]}, {ids:[savedDistrictCustomerId],metadata:[districtValue]},
 ]);
 await action('Preview again');
 await districtPanel.getByText('1 eligible · 0 held for review',{exact:true}).waitFor({state:'attached'});
 await districtPanel.getByText('0 selected',{exact:true}).waitFor({state:'attached'});
 assert.equal(await districtCustomer.count(),0);
 assert.equal(await unselectedDistrictCustomer.evaluate(el=>el.checked),false);
 assert.equal(await saveDistrict.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__districtReads.at(-1)),{ids:[savedDistrictCustomerId,remainingDistrictCustomerId],metadata:[districtValue,null]});
 assert.deepEqual(await page.evaluate(()=>window.__writes),expectedDistrictWrites);
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/targeted-product-links');
 const productLinks=page.locator('s-admin-action[heading="Link WooCommerce products by ID"]');
 await productLinks.waitFor({state:'attached'});
 await productLinks.locator('s-password-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 assert.equal(await productLinks.getByText('Forget saved connection',{exact:true}).count(),0);
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await productLinks.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('WooCommerce product IDs','89, 87');
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks),{includes:[],mutations:[],readback:[]});
 await action('Preview product links');
 await productLinks.getByText('0 ready · 0 already linked · 2 need review',{exact:true}).waitFor({state:'attached'});
 await field('Check products with a different Shopify handle',true);
 await page.evaluate(()=>sessionStorage.setItem('productLinkTitleMismatch','1'));
 await action('Preview product links');
 await productLinks.getByText('The WooCommerce and Shopify product titles differ.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[]);
 await page.evaluate(()=>sessionStorage.removeItem('productLinkTitleMismatch'));
 await page.evaluate(()=>sessionStorage.setItem('productLinkSkuConflict','1'));
 await action('Preview product links');
 await productLinks.getByText('WooCommerce SKU LEGACY-87 · 2 Shopify search matches',{exact:true}).waitFor({state:'attached'});
 await productLinks.getByText('Shopify product 991 · variant 991 · archived-cream · ARCHIVED',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[]);
 await page.evaluate(()=>sessionStorage.removeItem('productLinkSkuConflict'));
 await action('Preview product links');
 await productLinks.getByText('1 ready · 0 already linked · 1 need review',{exact:true}).waitFor({state:'attached'});
 await productLinks.getByText('WooCommerce product 89 · Review',{exact:true}).waitFor({state:'attached'});
 const readyLinkLabel='WooCommerce product 87 · Ready',confirmLinkLabel='I confirm saving 1 product link';
 const readyLink=productLinks.locator('s-checkbox[label="'+readyLinkLabel+'"]');
 const confirmLink=productLinks.locator('s-checkbox[label="'+confirmLinkLabel+'"]');
 const saveLinks=productLinks.locator('s-button').filter({hasText:'Save product links'});
 assert.match(await readyLink.getAttribute('details'),/WooCommerce handle legacy-cream · Shopify handle shopify-legacy-cream/);
 assert.equal(await readyLink.evaluate(el=>el.checked),false);
 assert.equal(await confirmLink.count(),0);
 assert.equal(await saveLinks.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.includes),['87,89','87,89','87,89','87,89']);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[]);
 await field(readyLinkLabel,true);
 assert.equal(await confirmLink.evaluate(el=>el.checked),false);
 assert.equal(await saveLinks.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[]);
 await field(confirmLinkLabel,true);await action('Save product links');
 const linksResult=productLinks.locator('s-banner[heading="Product linking finished"]');
 await linksResult.waitFor({state:'attached'});
 assert.equal(await linksResult.innerText(),'1 linked · 0 already linked · 0 need review.');
 const expectedProductId='gid://shopify/Product/87',expectedProductMarker=JSON.stringify(['https://source.example.com','woo:87']);
 const linkTrace=await page.evaluate(()=>window.__targetedLinks);
 assert.deepEqual(linkTrace.includes,['87,89','87,89','87,89','87,89','87,89']);
 assert.deepEqual(linkTrace.mutations.map(row=>row.name),['WriteAppField','StoreCloneLinkSource','WriteAppField']);
 assert.deepEqual(linkTrace.mutations[1].fields,[{ownerId:expectedProductId,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:expectedProductMarker}]);
 assert.equal(linkTrace.readback.at(-1),expectedProductMarker);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field('Products to preview','page');await field('WooCommerce source page','1');
 await action('Preview product links');
 await productLinks.getByText('Source page 1 of 1',{exact:true}).waitFor({state:'attached'});
 await productLinks.getByText('0 ready · 1 already linked · 0 need review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.includes),['87,89','87,89','87,89','87,89','87,89',null]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field('Task','stock-batch');
 const stockBatchPanel=page.locator('s-admin-action[heading="Correct duplicate stock in bulk"]');
 await field('Duplicate stock variant pairs','90,90,91');
 await action('Preview stock pairs');
 await stockBatchPanel.getByText('1 ready · 0 already corrected · 0 held',{exact:true}).waitFor({state:'attached'});
 assert.equal(await stockBatchPanel.locator('s-button[download="storeclone-duplicate-stock-preview.csv"]').count(),1);
 assert.equal(await stockBatchPanel.getByText('Enable duplicate tracking',{exact:true}).count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field('Task','retain-batch');
 const retainedBatchPanel=page.locator('s-admin-action[heading="Verify retained products"]');
 await action('Verify retained products');
 await retainedBatchPanel.getByText('1 verified · 0 need review',{exact:true}).waitFor({state:'attached'});
 await retainedBatchPanel.getByText('1 tracking correction pending',{exact:true}).waitFor({state:'attached'});
 const retainedBatchCsv=await csvRows(retainedBatchPanel.locator('s-button[download="storeclone-retained-product-preview.csv"]'));
 assert.deepEqual(retainedBatchCsv,[{woo_product_id:'90',retained_product_id:'gid://shopify/Product/90',
  retained_variant_id:'gid://shopify/ProductVariant/90',duplicate_variant_id:'gid://shopify/ProductVariant/91',
  sku:'CORRECT-90',product_status:'corrections_required',full_product_verified:'true',tracking_status:'correction_required',reason:''}]);
 assert.equal(await retainedBatchPanel.locator('s-checkbox[label="Select retained product for WooCommerce product 90"]').count(),0);
 assert.equal(await retainedBatchPanel.getByText('Save retained product link',{exact:true}).count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field('Task','correct');
 await field('WooCommerce product ID','90');
 await field('Retained Shopify variant ID','90');
 await field('Duplicate Shopify variant ID','91');
 await field('Task','retain');
 const retainedPanel=page.locator('s-admin-action[heading="Link retained product after correction"]');
 await action('Preview retained link');
 await retainedPanel.getByText('Complete the duplicate stock correction before linking the retained product.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field('Task','correct');
 await action('Preview correction');
 const confirmCorrection='I confirm enabling inventory tracking on this duplicate variant';
 const correctionPanel=page.locator('s-admin-action[heading="Correct duplicate stock tracking"]');
 const correctionConfirmBox=correctionPanel.locator('s-checkbox[label="'+confirmCorrection+'"]');
 const enableCorrection=correctionPanel.getByText('Enable duplicate tracking',{exact:true});
 await correctionConfirmBox.waitFor({state:'attached'});
 assert.equal(await enableCorrection.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:expectedProductId}]);
 await field(confirmCorrection,true);
 await field('Duplicate Shopify variant ID','92');
 assert.equal(await correctionConfirmBox.count(),0);
 await field('Duplicate Shopify variant ID','91');
 await action('Preview correction');
 await correctionConfirmBox.waitFor({state:'attached'});
 assert.equal(await correctionConfirmBox.evaluate(el=>el.checked),false);
 await field(confirmCorrection,true);
 await action('Enable duplicate tracking');
 await correctionPanel.getByText('Inventory tracking enabled on the duplicate variant.',{exact:true}).waitFor({state:'attached'});
 const correctionWrites=[{linked:expectedProductId},{tracking:'gid://shopify/InventoryItem/91'}];
 assert.deepEqual(await page.evaluate(()=>window.__writes),correctionWrites);
 await action('Preview correction');
 await correctionPanel.getByText('Inventory tracking is already enabled on the duplicate variant.',{exact:true}).waitFor({state:'attached'});
 assert.equal(await correctionConfirmBox.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),correctionWrites);
 await field('Task','retain');
 await action('Preview retained link');
 const retainedConfirmLabel='I confirm saving the WooCommerce source identity on this retained Shopify product';
 const retainedConfirm=retainedPanel.locator('s-checkbox[label="'+retainedConfirmLabel+'"]');
 await retainedConfirm.waitFor({state:'attached'});
 assert.equal(await retainedPanel.getByText('Save retained product link',{exact:true}).evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),correctionWrites);
 await field(retainedConfirmLabel,true);
 await action('Save retained product link');
 await retainedPanel.getByText('WooCommerce source identity saved on the retained product.',{exact:true}).waitFor({state:'attached'});
 const retainedWrites=[...correctionWrites,{linked:'gid://shopify/Product/90'}];
 assert.deepEqual(await page.evaluate(()=>window.__writes),retainedWrites);
 await action('Preview retained link');
 await retainedPanel.getByText('The retained product already has this WooCommerce source identity.',{exact:true}).waitFor({state:'attached'});
 assert.equal(await retainedConfirm.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),retainedWrites);
 await page.reload();await heading('Link WooCommerce products by ID');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Task','stock-batch');
 await field('Duplicate stock variant pairs','90,90,91');
 await action('Preview stock pairs');
 const readyStockLabel='WooCommerce product 90 · Duplicate Shopify variant 91 · Ready';
 const confirmedStockLabel='I confirm enabling tracking on 1 selected zero-stock duplicate';
 const readyStock=stockBatchPanel.locator('s-checkbox[label="'+readyStockLabel+'"]');
 const confirmedStock=stockBatchPanel.locator('s-checkbox[label="'+confirmedStockLabel+'"]');
 const bulkStockAction=stockBatchPanel.getByText('Enable tracking on selected duplicates',{exact:true});
 await readyStock.waitFor({state:'attached'});
 assert.equal(await readyStock.evaluate(el=>el.checked),false);
 assert.equal(await confirmedStock.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field(readyStockLabel,true);
 assert.equal(await bulkStockAction.evaluate(el=>el.disabled),true);
 await field(confirmedStockLabel,true);
 await action('Enable tracking on selected duplicates');
 await stockBatchPanel.getByText('1 corrected · 0 already corrected · 0 held · 0 left unchecked',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{tracking:'gid://shopify/InventoryItem/91'}]);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations.map(row=>row.name)),['StoreCloneEnableDuplicateTracking']);
 await action('Preview stock pairs');
 await stockBatchPanel.getByText('0 ready · 1 already corrected · 0 held',{exact:true}).waitFor({state:'attached'});
 assert.equal(await bulkStockAction.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{tracking:'gid://shopify/InventoryItem/91'}]);
 await field('Task','linked-stock');
 await heading('Repair linked stock');
 const linkedStockPanel=page.locator('s-admin-action[heading="Repair linked stock"]');
 const linkedLocation=linkedStockPanel.locator('s-select[label="Shopify inventory location"]');
 const linkedPreview=linkedStockPanel.getByText('Preview linked stock',{exact:true});
 const linkedApply=linkedStockPanel.getByText('Apply linked stock repair',{exact:true});
 const linkedConfirm=linkedStockPanel.locator('s-checkbox[label="I confirm the selected variant and inventory location"]');
 await linkedLocation.locator('s-option[value="gid://shopify/Location/44"]').waitFor({state:'attached'});
 await page.waitForFunction(()=>document.querySelector('s-select[label="Shopify inventory location"]')?.value==='gid://shopify/Location/44');
 assert.equal(await linkedLocation.locator('s-option[value^="gid://shopify/Location/"]').count(),1);
 assert.equal(await linkedPreview.evaluate(el=>el.disabled),true);
 assert.equal(await linkedApply.count(),0);
 assert.equal(await linkedConfirm.count(),0);
 await field('Shopify variant ID','91');
 assert.equal(await linkedPreview.evaluate(el=>el.disabled),true);
 await field('Shopify variant ID','');
 await field('WooCommerce product ID','90');
 assert.equal(await linkedPreview.evaluate(el=>el.disabled),true);
 await field('Shopify variant ID','91');
 assert.equal(await linkedPreview.evaluate(el=>el.disabled),false);
 await action('Preview linked stock');
 await linkedStockPanel.locator('s-banner[tone="warning"]').getByText('The exact WooCommerce ownership or Shopify stock could not be verified. Preview again.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__linkedStockReads),['gid://shopify/Location/44','gid://shopify/ProductVariant/91','woo:90','sku:CORRECT-90']);
 assert.equal(await linkedApply.count(),0);
 assert.equal(await linkedConfirm.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{tracking:'gid://shopify/InventoryItem/91'}]);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations.map(row=>row.name)),['StoreCloneEnableDuplicateTracking']);
 await page.evaluate(()=>sessionStorage.setItem('mock-retained-groups','yes'));
 await page.reload();await heading('Link WooCommerce products by ID');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Task','retain-batch');
 await field('Duplicate stock variant pairs','90,90,91\n92,92,93');
 await action('Verify retained products');
 await retainedBatchPanel.getByText('2 verified · 0 need review',{exact:true}).waitFor({state:'attached'});
 const chooseFirstGroup='Select retained product for WooCommerce product 90';
 const chooseSecondGroup='Select retained product for WooCommerce product 92';
 const firstGroup=retainedBatchPanel.locator('s-checkbox[label="'+chooseFirstGroup+'"]');
 const secondGroup=retainedBatchPanel.locator('s-checkbox[label="'+chooseSecondGroup+'"]');
 const groupConfirmLabel='I confirm saving the selected WooCommerce source link';
 const groupConfirm=retainedBatchPanel.locator('s-checkbox[label="'+groupConfirmLabel+'"]');
 const saveRetainedGroup=retainedBatchPanel.getByText('Save retained product link',{exact:true});
 assert.equal(await firstGroup.evaluate(el=>el.checked),false);
 assert.equal(await secondGroup.evaluate(el=>el.checked),false);
 assert.equal(await groupConfirm.count(),0);
 assert.equal(await saveRetainedGroup.count(),0);
 await field(chooseFirstGroup,true);
 assert.equal(await saveRetainedGroup.evaluate(el=>el.disabled),true);
 await field(groupConfirmLabel,true);
 assert.equal(await saveRetainedGroup.evaluate(el=>el.disabled),false);
 await field(chooseSecondGroup,true);
 assert.equal(await firstGroup.evaluate(el=>el.checked),false);
 assert.equal(await secondGroup.evaluate(el=>el.checked),true);
 assert.equal(await groupConfirm.evaluate(el=>el.checked),false);
 assert.equal(await saveRetainedGroup.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[]);
 await field(groupConfirmLabel,true);
 await action('Save retained product link');
 await retainedBatchPanel.locator('s-banner[heading="Retained product linked"]').waitFor({state:'attached'});
 assert.equal(await firstGroup.count(),0);
 assert.equal(await secondGroup.count(),0);
 assert.equal(await groupConfirm.count(),0);
 assert.equal(await saveRetainedGroup.count(),0);
 const groupedProductId='gid://shopify/Product/92';
 const groupedProductMarker=JSON.stringify(['https://source.example.com','woo:92']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{linked:groupedProductId}]);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),[{name:'StoreCloneLinkSource',fields:[{
  ownerId:groupedProductId,namespace:'$app',key:'storeclone_source_identity',type:'json',compareDigest:null,value:groupedProductMarker,
 }]}]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-retained-groups'));
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.evaluate(()=>sessionStorage.setItem('mock-product-metadata-repair','yes'));
 await page.reload();await heading('Link WooCommerce products by ID');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Task','short-descriptions');
 await heading('Fill missing short descriptions');
 await field('WooCommerce product IDs','412, 411');
 await action('Preview short descriptions');
 const shortDescriptions=page.locator('s-admin-action[heading="Fill missing short descriptions"]');
 const shortReview=shortDescriptions.locator('s-section[heading="Review short descriptions"]');
 await shortReview.getByText('2 ready · 0 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await shortReview.locator('s-paragraph').allTextContents(),['First approved excerpt.','Second approved excerpt.']);
 const selectAllDescriptions='Select all ready products';
 const firstDescription='WooCommerce product 411 · Shopify product 9411';
 const secondDescription='WooCommerce product 412 · Shopify product 9412';
 const confirmDescriptions='I confirm the selected short descriptions and Shopify destination';
 const selectedDescriptions=shortReview.locator(`s-checkbox[label="${firstDescription}"],s-checkbox[label="${secondDescription}"]`);
 const saveDescriptions=shortDescriptions.getByText('Save selected short descriptions',{exact:true});
 assert.deepEqual(await selectedDescriptions.evaluateAll(rows=>rows.map(row=>row.checked)),[false,false]);
 assert.equal(await saveDescriptions.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks),{includes:['411,412'],mutations:[],readback:[]});
 await field(selectAllDescriptions,true);
 assert.deepEqual(await selectedDescriptions.evaluateAll(rows=>rows.map(row=>row.checked)),[true,true]);
 await field(secondDescription,false);
 assert.deepEqual(await selectedDescriptions.evaluateAll(rows=>rows.map(row=>row.checked)),[true,false]);
 assert.equal(await saveDescriptions.evaluate(el=>el.disabled),true);
 await field(confirmDescriptions,true);
 await action('Save selected short descriptions');
 const shortResult=shortDescriptions.locator('s-section[heading="Short description results"]');
 await shortResult.getByText('1 saved · 0 already present',{exact:true}).waitFor({state:'attached'});
 await shortResult.getByText(firstDescription+' · Saved',{exact:true}).waitFor({state:'attached'});
 const expectedDescriptionWrite={ownerId:'gid://shopify/Product/9411',namespace:'woocommerce',key:'short_description',
  type:'multi_line_text_field',value:'First approved excerpt.',compareDigest:null};
 assert.deepEqual(await page.evaluate(()=>window.__writes),[expectedDescriptionWrite]);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),
  [{name:'StoreCloneSaveProductMetadata',fields:[expectedDescriptionWrite]}]);
 await action('Preview short descriptions');
 await shortReview.getByText('1 ready · 1 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 await shortReview.getByText(firstDescription+' · Already present',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await selectedDescriptions.evaluateAll(rows=>rows.map(row=>row.checked)),[false]);
 assert.equal(await saveDescriptions.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.includes),['411,412','411','411,412']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[expectedDescriptionWrite]);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),
  [{name:'StoreCloneSaveProductMetadata',fields:[expectedDescriptionWrite]}]);
 await field(secondDescription,true);
 await field(confirmDescriptions,true);
 assert.equal(await saveDescriptions.evaluate(el=>el.disabled),false);
 await field('Task','product-attributes');
 await heading('Fill missing product attributes');
 const productAttributes=page.locator('s-admin-action[heading="Fill missing product attributes"]');
 assert.equal(await productAttributes.locator('s-text-area[label="WooCommerce product IDs"]').evaluate(el=>el.value),'');
 assert.equal(await productAttributes.getByText('Save selected product attributes',{exact:true}).count(),0);
 await field('WooCommerce product IDs','411,412');
 await action('Preview product attributes');
 const attributeReview=productAttributes.locator('s-section[heading="Review product attributes"]');
 await attributeReview.getByText('2 ready · 0 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 await attributeReview.getByText('Material',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await attributeReview.locator('s-paragraph').allTextContents(),['Smooth','Cotton, Linen']);
 assert.doesNotMatch(await attributeReview.innerHTML(),/Variant-only size|Synthetic variant XL/);
 const saveAttributes=productAttributes.getByText('Save selected product attributes',{exact:true});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[expectedDescriptionWrite]);
 await field(secondDescription,true);
 assert.equal(await saveAttributes.evaluate(el=>el.disabled),true);
 await field('I confirm the selected product attributes and Shopify destination',true);
 await action('Save selected product attributes');
 const attributeResult=productAttributes.locator('s-section[heading="Product attribute results"]');
 await attributeResult.getByText('1 saved · 0 already present',{exact:true}).waitFor({state:'attached'});
 await attributeResult.getByText(secondDescription+' · Saved',{exact:true}).waitFor({state:'attached'});
 const expectedAttributeWrite={ownerId:'gid://shopify/Product/9412',namespace:'woocommerce',key:'attributes',
  type:'json',value:JSON.stringify([{name:'Material',values:['Cotton','Linen']}]),compareDigest:null};
 const expectedMetadataWrites=[expectedDescriptionWrite,expectedAttributeWrite];
 assert.deepEqual(await page.evaluate(()=>window.__writes),expectedMetadataWrites);
 await action('Preview product attributes');
 await attributeReview.getByText('1 ready · 1 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 await attributeReview.getByText(secondDescription+' · Already present',{exact:true}).waitFor({state:'attached'});
 assert.equal(await saveAttributes.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.includes),['411,412','411','411,412','411,412','412','411,412']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),expectedMetadataWrites);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),
  expectedMetadataWrites.map(field=>({name:'StoreCloneSaveProductMetadata',fields:[field]})));
 await field('Task','google-variant-attributes');
 await heading('Fill missing Google variant attributes');
 const googleVariants=page.locator('s-admin-action[heading="Fill missing Google variant attributes"]');
 const variantInput='WooCommerce parent and variation IDs';
 const variantSelector=googleVariants.locator(`s-text-area[label="${variantInput}"]`);
 assert.equal(await variantSelector.evaluate(el=>el.value),'');
 await field(variantInput,'38963:39497, 38963:39497');
 await action('Preview Google variant attributes');
 assert.equal(await variantSelector.getAttribute('error'),'Enter up to 25 different WooCommerce parent and variation ID pairs.');
 assert.deepEqual(await page.evaluate(()=>window.__variantMetadataIncludes),[]);
 await field(variantInput,'38963:39497, 38963:39498');
 await action('Preview Google variant attributes');
 const variantReview=googleVariants.locator('s-section[heading="Review Google variant attributes"]');
 await variantReview.getByText('2 ready · 0 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 await variantReview.getByText('Destination destination.myshopify.com',{exact:true}).waitFor({state:'attached'});
 const firstGoogleVariant='WooCommerce parent 38963 · WooCommerce variation 39497 · Shopify variant 939497';
 const secondGoogleVariant='WooCommerce parent 38963 · WooCommerce variation 39498 · Shopify variant 939498';
 const variantSelections=variantReview.locator(`s-checkbox[label="${firstGoogleVariant}"],s-checkbox[label="${secondGoogleVariant}"]`);
 const saveGoogleVariants=googleVariants.getByText('Save selected Google variant attributes',{exact:true});
 assert.deepEqual(await variantReview.locator('s-paragraph').allTextContents(),['MODEL-LARGE','0012345678905','MODEL-SMALL','0012345678906']);
 assert.doesNotMatch(await variantReview.innerHTML(),/Private Google plugin state/);
 assert.deepEqual(await variantSelections.evaluateAll(rows=>rows.map(row=>row.checked)),[false,false]);
 assert.equal(await saveGoogleVariants.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),expectedMetadataWrites);
 await field(firstGoogleVariant,true);
 assert.deepEqual(await variantSelections.evaluateAll(rows=>rows.map(row=>row.checked)),[true,false]);
 assert.equal(await saveGoogleVariants.evaluate(el=>el.disabled),true);
 await field('I confirm the selected Google variant attributes and Shopify destination',true);
 await action('Save selected Google variant attributes');
 const variantResult=googleVariants.locator('s-section[heading="Google variant attribute results"]');
 await variantResult.getByText('1 saved · 0 already present',{exact:true}).waitFor({state:'attached'});
 await variantResult.getByText(firstGoogleVariant+' · Saved',{exact:true}).waitFor({state:'attached'});
 const expectedVariantMetadataWrite={ownerId:'gid://shopify/ProductVariant/939497',namespace:'woocommerce',key:'google_product_attributes',
  type:'json',value:JSON.stringify({mpn:'MODEL-LARGE',gtin:'0012345678905'}),compareDigest:null};
 const metadataWritesWithVariant=[...expectedMetadataWrites,expectedVariantMetadataWrite];
 assert.deepEqual(await page.evaluate(()=>window.__writes),metadataWritesWithVariant);
 await action('Preview Google variant attributes');
 await variantReview.getByText('1 ready · 1 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 await variantReview.getByText(firstGoogleVariant+' · Already present',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await variantSelections.evaluateAll(rows=>rows.map(row=>row.checked)),[false]);
 assert.equal(await saveGoogleVariants.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__variantMetadataIncludes),['39497,39498','39497','39497,39498']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),metadataWritesWithVariant);
 assert.deepEqual(await page.evaluate(()=>window.__targetedLinks.mutations),
  metadataWritesWithVariant.map(field=>({name:'StoreCloneSaveProductMetadata',fields:[field]})));
 const weightTask=page.locator('s-option[value="variant-weights"]');
 assert.equal(await weightTask.innerText(),'Fill missing variant weights');
 await field('Task','variant-weights');
 await heading('Fill missing variant weights');
 const variantWeights=page.locator('s-admin-action[heading="Fill missing variant weights"]');
 const weightReview=variantWeights.locator('s-section[heading="Review variant weights"]');
 const weightConfirmationLabel='I confirm the selected variant weights and Shopify destination';
 const weightConfirmation=weightReview.locator(`s-checkbox[label="${weightConfirmationLabel}"]`);
 const saveVariantWeights=variantWeights.getByText('Save selected variant weights',{exact:true});
 await field(variantInput,'38963:39497');
 await action('Preview variant weights');
 await weightReview.getByText('Weight 0 kg → 12 g',{exact:true}).waitFor({state:'attached'});
 await weightReview.getByText('Destination destination.myshopify.com',{exact:true}).waitFor({state:'attached'});
 assert.equal(await weightReview.locator(`s-checkbox[label="${firstGoogleVariant}"]`).evaluate(el=>el.checked),false);
 assert.equal(await weightConfirmation.count(),0);
 assert.equal(await saveVariantWeights.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),metadataWritesWithVariant);
 await field(firstGoogleVariant,true);
 assert.equal(await weightConfirmation.evaluate(el=>el.checked),false);
 assert.equal(await saveVariantWeights.evaluate(el=>el.disabled),true);
 await field(weightConfirmationLabel,true);
 await action('Save selected variant weights');
 const weightResult=variantWeights.locator('s-section[heading="Variant weight results"]');
 await weightResult.getByText('1 saved · 0 already present',{exact:true}).waitFor({state:'attached'});
 await weightResult.getByText(firstGoogleVariant+' · Saved',{exact:true}).waitFor({state:'attached'});
 const expectedWeightWrite={productId:'gid://shopify/Product/938963',variants:[{
  id:'gid://shopify/ProductVariant/939497',inventoryItem:{measurement:{weight:{value:12,unit:'GRAMS'}}},
 }]};
 const weightMutations=await page.evaluate(start=>window.__targetedLinks.mutations.slice(start),metadataWritesWithVariant.length);
 assert.deepEqual(weightMutations.map(row=>row.name),['WriteAppField','StoreCloneFillVariantWeights','WriteAppField']);
 assert.equal(JSON.parse(weightMutations[0].fields[0].value).pending.entity,'product_updates');
 assert.equal(JSON.parse(weightMutations[2].fields[0].value).pending,null);
 await action('Preview variant weights');
 await weightReview.getByText('0 ready · 1 already present · 0 source empty · 0 need review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[...metadataWritesWithVariant,expectedWeightWrite]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-product-metadata-repair'));
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/catalog-audit');
 await page.locator('s-admin-action[heading="StoreClone catalog audit"]').waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 const catalogContinue=page.locator('s-admin-action s-button').filter({hasText:'Continue to data selection'});
 assert.equal(await catalogContinue.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__catalogReads),[]);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 const auditLocation='gid://shopify/Location/44';
 await page.locator('s-option[value="'+auditLocation+'"]').waitFor({state:'attached'});
 const inventoryLocationSelect=page.locator('s-select[label="Shopify inventory location"]');
 const noInventoryLocation=await inventoryLocationSelect.locator('s-option').filter({hasText:'Skip location quantities'}).getAttribute('value');
 assert.equal(noInventoryLocation,'none');
 assert.equal(await inventoryLocationSelect.evaluate(el=>el.value),noInventoryLocation);
 await field('Shopify inventory location',auditLocation);
 const includeCollections=page.locator('s-checkbox[label="Include collections and their members"]');
 assert.equal(await includeCollections.evaluate(el=>el.checked),false);
 const includeRedirects=page.locator('s-checkbox[label="Include product redirects"]');
 assert.equal(await includeRedirects.evaluate(el=>el.checked),false);
 const catalogDownload=page.locator('s-button[download="storeclone-catalog-audit-1.csv"]').filter({hasText:'Download catalog audit CSV'});
 async function csvRows(download){
  const csv=decodeURIComponent((await download.getAttribute('href')).split(',').slice(1).join(','));
  const [header,...lines]=csv.replace(/^\uFEFF/,'').trimEnd().split('\r\n');
  return lines.map(line=>{
   const values=line.startsWith('"')
    ? [...line.matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(([,value])=>value.replaceAll('""','"'))
    : line.split(',');
   return Object.fromEntries(header.split(',').map((name,index)=>[name,values[index]]));
  });
 }
 await action('Audit all products');
 await page.getByText('2 matched · 0 need review',{exact:true}).waitFor({state:'attached'});
 const baseline=await csvRows(catalogDownload);
 assert.deepEqual(baseline.map(row=>[row.record,row.ownership,row.match]),[['product','matched','matched'],['variant','matched','matched']]);
 assert.deepEqual([baseline[0].shopify_online_store_published,baseline[0].publication_match],['true','matched']);
 assert.equal(baseline[1].available_quantity_match,'matched');
 assert.equal(await page.evaluate(()=>window.__catalogReads.some(read=>/^StoreClone(?:Collection|Redirect)/.test(read.name))),false);
 await page.evaluate(()=>{
  sessionStorage.setItem('mock-catalog-change','yes');
  sessionStorage.setItem('mock-audit-collections','yes');
 });
 await field('Include collections and their members',true);
 await catalogDownload.waitFor({state:'detached'});
 await action('Audit catalog and collections');
 await page.getByText('2 matched · 2 need review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 WooCommerce categories and brands · 1 Shopify collections',{exact:true}).waitFor({state:'attached'});
 await page.getByText('0 collections matched · 1 need review',{exact:true}).waitFor({state:'attached'});
 const [auditedProduct,auditedVariant,...remainingAuditRows]=await csvRows(catalogDownload);
 assert.equal(auditedProduct.options_match,'different');
 assert.equal(auditedProduct.title_match,'matched');
 assert.equal(auditedVariant.shopify_variant_id,'gid://shopify/ProductVariant/87');
 assert.equal(auditedVariant.pairing,'sku');
 for(const key of ['options_match','available_quantity_match'])assert.equal(auditedVariant[key],'different',key);
 for(const key of ['price_match','sku_match','shipping_match','tracking_match'])assert.equal(auditedVariant[key],'matched',key);
 const collectionAudit=remainingAuditRows.find(row=>row.record==='collection');
 for(const [key,expected] of Object.entries({
  source_collection_id:'woo:category:3',shopify_collection_id:'gid://shopify/Collection/3',ownership:'matched',
  source_member_count:'1',shopify_member_count:'1',member_count_match:'matched',membership_match:'different',
  missing_member_count:'1',extra_member_count:'1',unmapped_source_member_count:'0',unmapped_shopify_member_count:'0',
  shopify_online_store_published:'true',publication_match:'unverified'
 }))assert.equal(collectionAudit[key],expected,key);
 assert.deepEqual(remainingAuditRows.filter(row=>row.record==='collection_member').map(row=>[
  row.source_product_id,row.shopify_product_id,row.match,row.shopify_membership
 ]),[['87','gid://shopify/Product/87','missing','absent'],['88','gid://shopify/Product/88','extra','present']]);
 const evidence=await page.evaluate(()=>({reads:window.__catalogReads,stamps:window.__wooStamps,writes:window.__writes}));
 assert.deepEqual(evidence.stamps,[
  ['products','2026-11-29T08:00:00'],['products/87/variations','2026-11-29T08:00:00'],
  ['products','2026-11-29T08:00:00'],['products/87/variations','2026-11-29T08:00:00']
 ]);
 assert.deepEqual(evidence.reads.filter(read=>read.name==='StoreCloneCatalogInventory').map(read=>read.variables),
  [{ids:['gid://shopify/InventoryItem/87'],location:auditLocation},{ids:['gid://shopify/InventoryItem/87','gid://shopify/InventoryItem/88'],location:auditLocation}]);
 assert.deepEqual(evidence.reads.filter(read=>read.name==='StoreCloneCollectionPublication').map(read=>read.variables.filter),
  ['published_status:published','published_status:unpublished']);
 assert.deepEqual(evidence.writes,[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-collection-unavailable','yes'));
 await action('Audit catalog and collections');
 await page.getByText('The collection comparison could not finish. Collection fields and memberships remain unverified.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual((await csvRows(catalogDownload)).map(row=>row.record),['product','variant','product','variant']);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-collection-unavailable');
  sessionStorage.removeItem('mock-catalog-change');
  sessionStorage.removeItem('mock-audit-collections');
 });
 await field('Include collections and their members',false);
 await field('Include product redirects',true);
 await catalogDownload.waitFor({state:'detached'});
 await action('Audit products and redirects');
 await page.getByText('2 Shopify redirects · 1 stored paths and targets matched',{exact:true}).waitFor({state:'attached'});
 const redirects=(await csvRows(catalogDownload)).filter(row=>row.record==='redirect');
 assert.deepEqual(redirects.map(row=>[row.match,row.delivery_match]),[['matched','unverified'],['destination_only','unverified']]);
 assert.equal(redirects[0].source_path,'/product/legacy-cream');
 assert.equal(redirects[0].expected_target,'/products/legacy-cream');
 assert.equal(redirects[1].destination_values_redacted,'true');
 assert.doesNotMatch(JSON.stringify(redirects),/redact-fixture/);
 await page.evaluate(()=>sessionStorage.setItem('mock-legacy-catalog','yes'));
 await field('Include product redirects',false);
 await catalogDownload.waitFor({state:'detached'});
 await action('Audit all products');
 await page.getByText('1 possible existing products have provisional field comparisons in the CSV. Verify their source links before syncing.',{exact:true}).waitFor({state:'attached'});
 const [legacyProduct,legacyVariant]=await csvRows(catalogDownload);
 assert.deepEqual([legacyProduct.ownership,legacyProduct.comparison_authority,legacyProduct.match,legacyProduct.title_match],
  ['unverified','legacy_candidate','provisional','provisional_matched']);
 assert.deepEqual([legacyVariant.match,legacyVariant.pairing,legacyVariant.price_match],['provisional','options_and_sku','provisional_matched']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-legacy-catalog'));
 const readInventoryCalls=()=>page.evaluate(()=>window.__catalogReads.filter(row=>/^StoreCloneCatalog(?:Inventory|Location)$/.test(row.name)).length);
 const inventoryCallsBeforeSkip=await readInventoryCalls();
 await field('Shopify inventory location',noInventoryLocation);
 await catalogDownload.waitFor({state:'detached'});
 await action('Audit all products');
 await catalogDownload.waitFor({state:'attached'});
 assert.equal((await csvRows(catalogDownload))[1].available_quantity_match,'unverified');
 assert.equal(await readInventoryCalls(),inventoryCallsBeforeSkip);
 await field('Audit data','content');
 await catalogDownload.waitFor({state:'detached'});
 await action('Audit WordPress content');
 await page.getByText('2 public WordPress pages · 0 public WordPress posts',{exact:true}).waitFor({state:'attached'});
 const contentDownload=page.locator('s-button[download]').filter({hasText:'Download content audit CSV'});
 const [guide,missingPage]=await csvRows(contentDownload);
 assert.deepEqual([guide.source_id,guide.destination_id,guide.title_match,guide.body_match,guide.inline_media_match,guide.publication_match,guide.match],
  ['8','gid://shopify/Page/12','matched','matched','matched','different','different']);
 assert.deepEqual([missingPage.source_id,missingPage.match],['9','missing']);
 assert.doesNotMatch(JSON.stringify(guide),/<img|guide\.webp/);
 await field('Audit data','media');
 await contentDownload.waitFor({state:'detached'});
 await action('Audit WordPress media');
 await page.getByText('2 metadata matches · 1 missing · 0 need review',{exact:true}).waitFor({state:'attached'});
 const mediaReport=await csvRows(page.locator('s-button[download]').filter({hasText:'Download media audit CSV'}));
 assert.deepEqual(mediaReport.map(row=>[row.source_id,row.association_match,row.match]),
  [['21','matched','metadata_matched'],['22','matched','metadata_matched'],['23','missing','missing']]);
 assert.equal(mediaReport[0].alt_match,'matched');
 assert.equal(mediaReport[1].mime_match,'matched');
 assert.equal(mediaReport[1].playable_match,'rendition_available');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field('WordPress attachment IDs','21, 999');
 await action('Audit WordPress media');
 await page.getByText('2 attachment IDs requested · 1 unavailable from WordPress',{exact:true}).waitFor({state:'attached'});
 const [selectedAttachment,unavailableAttachment]=await csvRows(page.locator('s-button[download]').filter({hasText:'Download media audit CSV'}));
 assert.deepEqual([selectedAttachment.source_id,selectedAttachment.byte_identity_match,selectedAttachment.byte_identity_reason],['21','matched','']);
 assert.deepEqual([unavailableAttachment.source_id,unavailableAttachment.association_match],['999','source_unavailable']);
 await field('Audit data','stock');
 const stockAction=page.locator('s-button[slot="primary-action"]').filter({hasText:'Audit stock and SKU owners'});
 await field('Shopify inventory location',noInventoryLocation);
 assert.equal(await stockAction.evaluate(el=>el.disabled),true);
 await field('Shopify inventory location',auditLocation);
 await action('Audit stock and SKU owners');
 assert.match(await page.locator('s-text-area[label="WooCommerce product IDs"]').getAttribute('error'),/different WooCommerce product IDs/);
 await field('WooCommerce product IDs','87');
 await action('Audit stock and SKU owners');
 await page.getByText('WooCommerce products · 1',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Shopify variants · 2',{exact:true}).waitFor({state:'attached'});
 await page.getByText('SKUs with multiple Shopify owners · 1',{exact:true}).waitFor({state:'attached'});
 const stockRows=await csvRows(page.locator('s-button[download="storeclone-stock-audit-1.csv"]'));
 assert.deepEqual(stockRows.map(row=>[row.woo_variation_id,row.shopify_sku_owners,row.shopify_location_available,row.shopify_aggregate_quantity,row.quantity_match,row.shipping_match]),
  [['880','2','7','12','matched','matched'],['880','2','','0','shopify_untracked','different']]);
 assert.equal(await page.evaluate(()=>window.__catalogReads.filter(row=>row.name==='StoreCloneTargetedStockOwners').length),2);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-zero-stock-preview','yes'));
 await field('Audit data','tracking');
 await action('Preview zero-stock tracking');
 await page.getByText('0 tracking candidates · 1 need SKU or source link review',{exact:true}).waitFor({state:'attached'});
 const trackingPreview=await csvRows(page.locator('s-button[download="storeclone-stock-tracking-preview-1.csv"]'));
 assert.deepEqual(trackingPreview.map(row=>row.tracking_preview),['not_applicable','source_identity_review']);
 assert.ok(trackingPreview[1].shopify_all_inventory_levels.includes('gid://shopify/InventoryLevel/91?inventory_item_id=88'));
 assert.equal(await page.evaluate(()=>window.__catalogReads.filter(row=>row.name==='StoreCloneStockTrackingEvidence').length),2);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-zero-stock-preview'));
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/catalog-audit');
 await page.locator('s-admin-action[heading="StoreClone catalog audit"]').waitFor({state:'attached'});
 await field('Source platform','shopify');
 const storefrontAction=page.locator('s-admin-action s-button').filter({hasText:'Audit Shopify storefront'});
 assert.equal(await storefrontAction.evaluate(el=>el.disabled),true);
 assert.equal(await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').count(),0);
 await field('Source Shopify storefront URL','https://catalog.example.com');
 await field('Source price currency','usd');
 await action('Audit Shopify storefront');
 await page.getByText('1 exact source links · 0 legacy handle candidates · 0 conflicts',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 passed public field checks · 0 source products outside the observed import footprint',{exact:true}).waitFor({state:'attached'});
 const [storefrontRow,...storefrontVariantRows]=await csvRows(page.locator('s-button[download="storeclone-storefront-catalog-audit-1.csv"]'));
 assert.deepEqual([storefrontRow.ownership,storefrontRow.source_product_id,storefrontRow.online_store_publication_match,storefrontRow.match],
  ['source_marker','401','matched','matched']);
 assert.deepEqual(storefrontVariantRows.map(row=>[row.source_variant_id,row.pairing,row.price_match,row.match]),
  [['501','options_and_sku','matched','matched'],['502','options_and_sku','matched','matched']]);
 assert.ok(storefrontVariantRows.every(row=>row.source_stock_quantity_match==='unverified'));
 assert.deepEqual(await page.evaluate(()=>window.__catalogSourceReads),['https://catalog.example.com/products.json?limit=250&page=1']);
 await page.evaluate(()=>{
  sessionStorage.setItem('mock-storefront-terminal-status','400');
  sessionStorage.setItem('mock-audit-collections','yes');
 });
 await field('Include collections and their members',true);
 await action('Audit storefront and collections');
 await page.getByText('Collections compared using observed product links · 1',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Observed memberships · 1 in both · 0 source only · 0 Shopify only',{exact:true}).waitFor({state:'attached'});
 const partialDownload=page.locator('s-button[download="storeclone-storefront-catalog-audit-1.csv"]');
 const partialRows=(await csvRows(partialDownload)).filter(row=>row.record.startsWith('collection'));
 assert.deepEqual(partialRows.map(row=>[row.record,row.membership_match,row.online_store_publication_match,row.observed_membership]),[
  ['collection','unverified','unverified',''],['collection_member','','','present'],
 ]);
 assert.ok(partialRows.every(row=>row.membership_scope==='observed_product_links'));
 assert.deepEqual(await page.evaluate(()=>window.__catalogSourceReads.slice(1)),[
  'https://catalog.example.com/products.json?limit=250&page=1',
  'https://catalog.example.com/products.json?limit=250&page=2',
  'https://catalog.example.com/collections.json?limit=250&page=1',
  'https://catalog.example.com/collections/audit-category/products.json?limit=250&page=1',
 ]);
 await page.evaluate(()=>sessionStorage.setItem('mock-storefront-terminal-status','429'));
 await action('Audit storefront and collections');
 await page.getByText('The public source catalog stopped. Collection membership remains unverified.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__catalogSourceReads.slice(5)),[
  'https://catalog.example.com/products.json?limit=250&page=1',
  'https://catalog.example.com/products.json?limit=250&page=2',
 ]);
 assert.ok((await csvRows(partialDownload)).every(row=>!row.record.startsWith('collection')));
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-storefront-terminal-status');
  sessionStorage.removeItem('mock-audit-collections');
 });
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Close');
 await page.goto(base+'/order-audit');
 await page.locator('s-admin-action[heading="StoreClone order audit"]').waitFor({state:'attached'});
 await field('Orders to audit','shopify-access');
 assert.equal(await page.getByText('Unlock saved connection',{exact:true}).count(),0);
 assert.equal(await page.locator('s-password-field[label="Consumer key"]').count(),0);
 await action('Verify historical order access');
 await page.getByText('Verified an order older than 60 days.',{exact:true}).waitFor({state:'attached'});
 await page.evaluate(()=>sessionStorage.setItem('mock-history-access','empty'));
 await action('Verify historical order access');
 await page.getByText('read_all_orders granted. No orders over 60 days old.',{exact:true}).waitFor({state:'attached'});
 await page.evaluate(()=>sessionStorage.setItem('mock-history-access','missing-scope'));
 await action('Verify historical order access');
 await page.getByText(/Missing Shopify permissions: read_all_orders/).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>({reads:window.__historyAccessReads.length,source:window.__orderSourceReads,writes:window.__writes})),
  {reads:2,source:[],writes:[]});
 await page.evaluate(()=>sessionStorage.removeItem('mock-history-access'));
 assert.equal(await page.locator('s-option[value="references"]').innerText(),'Shopify order product references');
 await field('Orders to audit','references');
 const referencesAction=page.getByText('Audit Shopify order references',{exact:true});
 assert.equal(await referencesAction.evaluate(el=>el.disabled),true);
 assert.equal(await page.getByText('Unlock saved connection',{exact:true}).count(),0);
 await field('Shopify product or variant IDs',orderReferenceTarget.id);
 await action('Audit Shopify order references');
 await page.getByText('1 Shopify orders checked · 3 order lines checked · 1 orders with matching references',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 unlinked lines with matching SKUs · 1 lines with matching SKUs on other variants',{exact:true}).waitFor({state:'attached'});
 const referencesDownload=page.locator('s-button[download]').filter({hasText:'Download order reference CSV'});
 assert.deepEqual(await csvRows(referencesDownload),[{
  shopify_product_id:orderReferenceTarget.product.id,shopify_variant_id:orderReferenceTarget.id,sku:orderReferenceTarget.sku,
  orders_with_reference:'1',linked_line_count:'1',original_units:'3',current_units:'2',unfulfilled_units:'1',
  unlinked_sku_line_count:'1',other_variant_sku_line_count:'1',
 }]);
 const referencesEvidence=await page.evaluate(()=>({reads:window.__orderReads,external:window.__orderExternalReads,writes:window.__writes}));
 for(const name of ['StoreCloneOrderIndexCount','StoreCloneOrderReferenceTargets','StoreCloneOrderReferenceCensus','StoreCloneOrderReferenceLines']){
  assert.ok(referencesEvidence.reads.includes(name),name);
 }
 assert.deepEqual(referencesEvidence.external,[]);
 assert.deepEqual(referencesEvidence.writes,[]);
 await field('Orders to audit','shopify-lines');
 await referencesDownload.waitFor({state:'detached'});
 assert.equal(await page.getByText('Unlock saved connection',{exact:true}).count(),0);
 assert.equal(await page.locator('s-text-area[label="Shopify product or variant IDs"]').count(),0);
 await action('Audit Shopify order lines');
 await page.getByText('1 Shopify orders · 3 order lines · 2 lines with native catalog links',{exact:true}).waitFor({state:'attached'});
 const shopifyLinesDownload=page.locator('s-button[download="storeclone-order-line-references-1.csv"]');
 assert.deepEqual(await csvRows(shopifyLinesDownload),[
  {shopify_order_id:'gid://shopify/Order/73',shopify_line_item_id:'gid://shopify/LineItem/730',historical_sku:orderReferenceTarget.sku,
    original_quantity:'3',current_quantity:'2',unfulfilled_quantity:'1',shopify_product_id:orderReferenceTarget.product.id,shopify_variant_id:orderReferenceTarget.id},
  {shopify_order_id:'gid://shopify/Order/73',shopify_line_item_id:'gid://shopify/LineItem/731',historical_sku:orderReferenceTarget.sku,
    original_quantity:'7',current_quantity:'7',unfulfilled_quantity:'7',shopify_product_id:'',shopify_variant_id:''},
  {shopify_order_id:'gid://shopify/Order/73',shopify_line_item_id:'gid://shopify/LineItem/732',historical_sku:orderReferenceTarget.sku,
    original_quantity:'5',current_quantity:'5',unfulfilled_quantity:'5',shopify_product_id:orderReferenceTarget.product.id,shopify_variant_id:'gid://shopify/ProductVariant/88'},
 ]);
 const shopifyLineEvidence=await page.evaluate(start=>({reads:window.__orderReads.slice(start),external:window.__orderExternalReads,writes:window.__writes}),referencesEvidence.reads.length);
 assert.ok(shopifyLineEvidence.reads.includes('StoreCloneOrderReferenceShop'));
 assert.ok(!shopifyLineEvidence.reads.includes('StoreCloneOrderReferenceTargets'));
 assert.deepEqual(shopifyLineEvidence.external,[]);
 assert.deepEqual(shopifyLineEvidence.writes,[]);
 await field('Orders to audit','all');
 await shopifyLinesDownload.waitFor({state:'detached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 const orderContinue=page.locator('s-admin-action s-button').filter({hasText:'Continue to data selection'});
 assert.equal(await orderContinue.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__orderSourceReads),[]);
 assert.equal(await page.getByText('Audit all historical orders',{exact:true}).count(),0);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Audit all historical orders');
 await page.getByText('2 of 2 starting WooCommerce orders reported',{exact:true}).waitFor({state:'attached'});
 await page.getByText('0 matched · 1 missing · 0 ambiguous · 1 review',{exact:true}).waitFor({state:'attached'});
 const ordersDownload=page.locator('s-button[download="storeclone-order-audit-1.csv"]').filter({hasText:'Download order audit CSV'});
 const ordersCsv=decodeURIComponent((await ordersDownload.getAttribute('href')).split(',').slice(1).join(','));
 const auditedOrders=await csvRows(ordersDownload);
 assert.deepEqual(auditedOrders.map(row=>[row.source_order_id,row.match]),[['73','review'],['74','missing']]);
 const [presentOrder,absentOrder]=auditedOrders;
 assert.equal(presentOrder.source_order_hash,auditHash);
 for(const name of ['catalog_mapping_match','line_amounts_match','line_source_identity_match'])assert.equal(presentOrder[name],'matched',name);
 assert.equal(presentOrder.billing_address_match,'missing');
 assert.equal(presentOrder.line_items_match,'review');
 for(const name of ['catalog_mapping_match','billing_address_match','line_items_match'])assert.equal(absentOrder[name],'');
 assert.doesNotMatch(ordersCsv,/Private fixture|fixture-buyer@example\.com|12025550197|gid:\/\/shopify\//);
 const orderEvidence=await page.evaluate(()=>({reads:window.__orderReads,woo:window.__orderSourceReads,writes:window.__writes}));
 const projected='id,date_modified_gmt,number,date_created_gmt,total,currency,status';
 const boundaryRead={fields:'id',include:null};
 const pinnedOrderReads=[boundaryRead,{fields:projected,include:null},boundaryRead,{fields:null,include:'73'},{fields:projected,include:'73,74'},{fields:null,include:'73'}];
 assert.deepEqual(orderEvidence.woo,pinnedOrderReads);
 assert.deepEqual(orderEvidence.reads.filter(name=>name==='StoreCloneOrderIndexPage'||name==='ImportedOrderMoney'||name==='OrderLineAudit'),
  ['StoreCloneOrderIndexPage','ImportedOrderMoney','OrderLineAudit','StoreCloneOrderIndexPage']);
 assert.deepEqual(orderEvidence.writes,[]);
 for(const fault of ['changed','unrechecked']){
  await page.evaluate(mode=>sessionStorage.setItem('mock-order-recheck',mode),fault);
  await action('Audit all historical orders');
  const changed=fault==='changed';
  const warning=page.locator('s-banner[tone="warning"][heading="Some source orders need another check"]')
   .filter({hasText:changed?'1 verified on recheck · 1 changed · 0 could not be rechecked':'1 verified on recheck · 0 changed · 1 could not be rechecked'});
  await warning.waitFor({state:'attached'});
  const [first,second]=await csvRows(ordersDownload);
  const [affected,verified]=changed?[second,first]:[first,second];
  assert.deepEqual([affected.source_order_id,affected.match,affected.review_reason,affected.line_amounts_match,affected.billing_address_match],
   [changed?'74':'73','review','source_'+fault,'','']);
  assert.deepEqual([verified.match,verified.line_amounts_match,verified.billing_address_match],
   changed?['review','matched','missing']:['missing','','']);
  assert.deepEqual(await page.evaluate(size=>window.__orderSourceReads.slice(-size),pinnedOrderReads.length),pinnedOrderReads);
 }
 await page.evaluate(()=>sessionStorage.removeItem('mock-order-recheck'));
 const lastFullEvidence=await page.evaluate(()=>({reads:window.__orderReads.length,woo:window.__orderSourceReads.length}));
 await field('Orders to audit','imported');
 await ordersDownload.waitFor({state:'detached'});
 await action('Audit previously imported orders');
 await page.getByText('1 tagged Shopify orders · 1 verified source links · 0 source links need review',{exact:true}).waitFor({state:'attached'});
 const importedOrdersDownload=page.locator('s-button[download]').filter({hasText:'Download order audit CSV'});
 const [importedOrder,...additionalImportedOrders]=await csvRows(importedOrdersDownload);
 assert.deepEqual([importedOrder.source_order_id,importedOrder.source_order_hash,importedOrder.billing_address_match,importedOrder.match],
  ['73',auditHash,'missing','review']);
 assert.deepEqual(additionalImportedOrders,[]);
 const targetedOrderEvidence=await page.evaluate(()=>({reads:window.__orderReads,woo:window.__orderSourceReads,writes:window.__writes}));
 const targetedWooReads=targetedOrderEvidence.woo.slice(lastFullEvidence.woo);
 assert.ok(targetedWooReads.length>0&&targetedWooReads.every(read=>read.include==='73'&&read.fields===null));
 const targetedShopifyReads=targetedOrderEvidence.reads.slice(lastFullEvidence.reads);
 for(const name of ['ImportedOrderReferencesCount','ImportedOrderReferencesPage','ImportedOrderMoney','OrderLineAudit'])assert.ok(targetedShopifyReads.includes(name),name);
 assert.ok(targetedShopifyReads.every(name=>!name?.startsWith('StoreCloneOrderIndex')));
 assert.deepEqual(targetedOrderEvidence.writes,[]);
 await field('Orders to audit','lines');
 await importedOrdersDownload.waitFor({state:'detached'});
 await action('Audit imported order lines');
 await page.getByText('1 Shopify line items · 1 WooCommerce line items identified',{exact:true}).waitFor({state:'attached'});
 await page.getByText('0 matching variant links · 1 missing variant links · 0 conflicting variant links',{exact:true}).waitFor({state:'attached'});
 const orderLineDownload=page.locator('s-button[download="storeclone-imported-order-lines-1.csv"]');
 const [orderLine]=await csvRows(orderLineDownload);
 assert.deepEqual([orderLine.source_order_id,orderLine.source_line_id,orderLine.destination_line_id,orderLine.expected_variant_id,orderLine.variant_link,orderLine.subtotal_match],
  ['73','129','gid://shopify/LineItem/733','gid://shopify/ProductVariant/87','missing','matched']);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-order-contact-preview','yes'));
 assert.equal(await page.locator('s-option[value="contacts"]').innerText(),'Order contact recovery preview');
 await field('Orders to audit','contacts');
 await importedOrdersDownload.waitFor({state:'detached'});
 await action('Preview order contact recovery');
 await page.getByText('1 phone candidates · 0 shipping candidates',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 billing addresses unavailable for recovery · 0 held for review',{exact:true}).waitFor({state:'attached'});
 const shippingTaxBanner=page.locator('s-banner[heading="Shipping tax review"]');
 assert.equal(await shippingTaxBanner.innerText(),'1 shipping addresses held for tax review.');
 const contactDownload=page.locator('s-button[download="storeclone-order-contact-audit-1.csv"]');
 const contactCsv=decodeURIComponent((await contactDownload.getAttribute('href')).split(',').slice(1).join(','));
 assert.doesNotMatch(contactCsv,/Private fixture|Private shipping fixture|fixture-buyer@example\.com|12025550197/);
 assert.deepEqual(await csvRows(contactDownload),[{destination_order_id:'gid://shopify/Order/73',source_order_id:'73',source_order_hash:auditHash,
  match:'review',review_reason:'',buyer_phone:'eligible',shipping_address:'tax_review',billing_address:'native_write_unavailable'}]);
 const contactEvidence=await page.evaluate(()=>({ids:window.__orderContactIds,woo:window.__orderSourceReads.slice(-2),writes:window.__writes}));
 assert.deepEqual(contactEvidence,{ids:[['gid://shopify/Order/73']],woo:[{fields:null,include:'73'},{fields:null,include:'73'}],writes:[]});
 const beforeExactCensus=await page.evaluate(()=>{
  sessionStorage.setItem('mock-order-window','4');
  return window.__orderSourceReads.length;
 });
 await field('Orders to audit','census-window');
 await contactDownload.waitFor({state:'detached'});
 await field('Modified from (UTC, inclusive)','2020-01-02T12:00:00Z');
 await field('Modified before (UTC, exclusive)','2020-01-02T12:00:01Z');
 await action('Audit exact order IDs');
 const pausedExactCensus=page.locator('s-banner[heading="WooCommerce order census paused"]');
 const exactWindowDownload=page.locator('s-button[download="storeclone-pinned-order-window.csv"]');
 await pausedExactCensus.waitFor({state:'attached'});
 assert.match(await pausedExactCensus.innerText(),/Pass 1 of 2.*0 of 2 WooCommerce orders read.*page 1/is);
 assert.equal(await exactWindowDownload.count(),0);
 await action('Retry');
 await pausedExactCensus.waitFor({state:'detached'});
 await page.getByText('1 modified order verified · 2 starting orders rechecked',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Highest starting WooCommerce order ID 74',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await csvRows(exactWindowDownload),[{source_order_id:'73',modified_utc:'2020-01-02T12:00:00.000Z'}]);
 const exactCensusReads=await page.evaluate(start=>window.__orderSourceReads.slice(start),beforeExactCensus);
 assert.deepEqual(exactCensusReads,Array(7).fill({fields:'id,date_modified_gmt',include:null}));
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-order-window','drift'));
 await action('Audit exact order IDs');
 const censusMismatchDownload=page.locator('s-button[download="storeclone-order-census-drift.csv"]').filter({hasText:'Download census mismatch CSV'});
 await censusMismatchDownload.waitFor({state:'attached'});
 assert.equal(await exactWindowDownload.count(),0);
 const [{starting_count,observed_count,...censusMismatch},...extraMismatches]=await csvRows(censusMismatchDownload);
 assert.deepEqual(extraMismatches,[]);
 assert.deepEqual(censusMismatch,{
  reason:'in_window_revision_changed',phase:'verify',ordinal:'1',
  reference_order_id:'73',observed_order_id:'73',
  reference_modified_utc:'2020-01-02T12:00:00.000Z',observed_modified_utc:'2020-01-02T12:00:00.500Z',
 });
 assert.match(starting_count,/^\d*$/);
 assert.match(observed_count,/^\d*$/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-order-window');
  sessionStorage.removeItem('mock-order-contact-preview');
  sessionStorage.setItem('mock-order-census-resume','interrupt');
 });
 const resumeSavedCensus=page.locator('s-checkbox[label="Resume the saved census for this window"]');
 assert.equal(await resumeSavedCensus.evaluate(el=>el.checked),false);
 await action('Audit exact order IDs');
 await pausedExactCensus.waitFor({state:'attached'});
 assert.match(await pausedExactCensus.innerText(),/Pass 2 of 2.*100 of 102 WooCommerce orders rechecked.*page 2/);
 assert.equal(await exactWindowDownload.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Close');
 await pausedExactCensus.waitFor({state:'detached'});
 await page.waitForFunction(()=>window.__closed===true);
 await page.evaluate(()=>sessionStorage.setItem('mock-order-census-resume','resume'));
 await page.reload();
 await page.locator('s-admin-action[heading="StoreClone order audit"]').waitFor({state:'attached'});
 await field('Orders to audit','census-window');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Modified from (UTC, inclusive)','2020-01-02T12:00:00Z');
 await field('Modified before (UTC, exclusive)','2020-01-02T12:00:01Z');
 assert.equal(await resumeSavedCensus.evaluate(el=>el.checked),false);
 await field('Resume the saved census for this window',true);
 await action('Audit exact order IDs');
 assert.deepEqual(await csvRows(exactWindowDownload),[{source_order_id:'801',modified_utc:'2020-01-02T12:00:00.000Z'}]);
 await page.getByText('1 modified order verified · 102 starting orders rechecked',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Resumed pass 2 after 100 previously checked orders.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__orderSourceReads),[
  {page:1,perPage:1,order:'desc'},{page:1,perPage:100,order:'asc'},{page:3,perPage:50,order:'asc'},
 ]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-order-census-resume');
  sessionStorage.setItem('mock-order-page-check','yes');
 });
 const beforeOrderPageCheck=await page.evaluate(()=>window.__orderSourceReads.length);
 assert.equal(await page.locator('s-option[value="source-page"]').innerText(),'WooCommerce order page check');
 await field('Orders to audit','source-page');
 await exactWindowDownload.waitFor({state:'detached'});
 await field('Source page (100 records)','2');
 await action('Check source order page');
 const sourcePageDownload=page.locator('s-button[download="storeclone-woo-order-page-check.csv"]');
 const sourcePageRows=await csvRows(sourcePageDownload);
 const pageCheckFields=['requested_page','per_page','result','http_status','elapsed_ms','total_orders',
  'returned_rows','first_order_id','last_order_id','projection_hash'];
 assert.ok(sourcePageRows.every(row=>Object.keys(row).join(',')===pageCheckFields.join(',')));
 assert.deepEqual(sourcePageRows.map(row=>[row.requested_page,row.per_page,row.result,row.http_status,
  row.total_orders,row.returned_rows,row.first_order_id,row.last_order_id]),[
  ['1','100','verified_page','200','152','100','901','1000'],
  ['1','50','verified_page','200','152','50','901','950'],
  ['2','50','verified_page','200','152','50','951','1000'],
  ['2','100','http_error','503','','','',''],
  ['3','50','verified_page','200','152','50','1001','1050'],
  ['4','50','verified_page','200','152','2','1051','1052'],
 ]);
 assert.ok(sourcePageRows.every(row=>/^\d+$/.test(row.elapsed_ms)&&
  (row.result==='verified_page'?/^[a-f0-9]{64}$/.test(row.projection_hash):row.projection_hash==='')));
 assert.doesNotMatch(decodeURIComponent((await sourcePageDownload.getAttribute('href')).split(',').slice(1).join(',')),
  /Private fixture|page-check-private/i);
 assert.deepEqual(await page.evaluate(start=>window.__orderSourceReads.slice(start),beforeOrderPageCheck),
  [[1,100],[1,50],[2,50],[2,100],[3,50],[4,50]].map(([page,perPage])=>({page,perPage,fields:'id,date_modified_gmt'})));
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{
  sessionStorage.removeItem('mock-order-page-check');
  sessionStorage.setItem('mock-order-filter','yes');
 });
 await field('Orders to audit','filtered-window');
 await sourcePageDownload.waitFor({state:'detached'});
 await field('Modified from (UTC, inclusive)','2020-01-02T12:00:00.001Z');
 await field('Modified before (UTC, exclusive)','2020-01-02T12:00:01.500Z');
 await action('Check WooCommerce date filter');
 await page.getByText('1 before · 1 in window · 1 after',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Rechecked 1 order revision that stayed outside the window.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__orderFilterClosingWitnesses),[
  {id:73,date_modified_gmt:'2020-01-02T12:00:01'}, {id:74,date_modified_gmt:'2020-01-02T12:00:00'}, {id:75,date_modified_gmt:'2020-01-02T12:00:03'},
 ]);
 const filteredWindowDownload=page.locator('s-button[download="storeclone-order-filter-diagnostic.csv"]');
 assert.deepEqual(await csvRows(filteredWindowDownload),[{source_order_id:'73',modified_utc:'2020-01-02T12:00:01.000Z'}]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-order-filter'));
 const beforeExactFields=await page.evaluate(()=>window.__orderSourceReads.length);
 await field('Orders to audit','source-ids');
 await filteredWindowDownload.waitFor({state:'detached'});
 await field('WooCommerce order IDs','74, 74');
 await action('Audit selected order fields');
 assert.equal(await page.locator('s-text-area[label="WooCommerce order IDs"]').getAttribute('error'),'Enter 1 to 100 distinct numeric WooCommerce order IDs.');
 assert.equal(await page.evaluate(()=>window.__orderSourceReads.length),beforeExactFields);
 await field('WooCommerce order IDs','74\n73');
 await action('Audit selected order fields');
 await page.getByText('2 of 2 requested WooCommerce orders reported',{exact:true}).waitFor({state:'attached'});
 const exactFieldsDownload=page.locator('s-button[download^="storeclone-exact-source-order-audit-"]');
 const exactOrderFields=await csvRows(exactFieldsDownload);
 assert.deepEqual(exactOrderFields.map(row=>[row.source_order_id,row.match]),[['73','review'],['74','missing']]);
 assert.equal(exactOrderFields[0].catalog_mapping_match,'matched');
 assert.equal(exactOrderFields[1].source_normalization_preflight,'passed');
 assert.equal(exactOrderFields[1].source_normalization_reason,'');
 assert.equal(exactOrderFields[1].source_total_discrepancies,'');
 assert.equal(exactOrderFields[1].customer_link_preflight,'guest');
 assert.equal(exactOrderFields[1].catalog_link_preflight,'not_applicable');
 assert.doesNotMatch(JSON.stringify(exactOrderFields),/Private fixture|fixture-buyer@example\.com|12025550197/);
 const exactSourceReads=await page.evaluate(start=>window.__orderSourceReads.slice(start),beforeExactFields);
 assert.ok(exactSourceReads.every(read=>['73,74','73','74'].includes(read.include)));
 assert.ok(exactSourceReads.some(read=>read.include==='74'&&read.fields===null));
 await page.evaluate(()=>sessionStorage.setItem('mock-order-recheck','totals'));
 await action('Audit selected order fields');
 await exactFieldsDownload.filter({hasText:'Download order audit CSV'}).waitFor({state:'attached'});
 const totalsAudit=await csvRows(exactFieldsDownload);
 assert.equal(totalsAudit[1].source_normalization_reason,'unreconciled_order_totals');
 assert.equal(totalsAudit[1].source_total_discrepancies,'shipping_total_mismatch|discount_total_mismatch|tax_total_mismatch|grand_total_mismatch');
 await page.evaluate(()=>sessionStorage.removeItem('mock-order-recheck'));
 const beforeFeeAudit=await page.evaluate(()=>window.__orderSourceReads.length);
 await field('Orders to audit','fee-ids');
 await field('WooCommerce order IDs','74\n73');
 await action('Audit selected order fees');
 await page.getByText('1 with fees · 1 without fees · 0 unverified',{exact:true}).waitFor({state:'attached'});
 const feeDownload=page.locator('s-button[download="storeclone-order-fee-footprint.csv"]');
 assert.deepEqual(await csvRows(feeDownload),[{source_order_id:'73',fee_state:'absent'},{source_order_id:'74',fee_state:'present'}]);
 const feeReads=await page.evaluate(start=>window.__orderSourceReads.slice(start),beforeFeeAudit);
 assert.deepEqual(feeReads,Array(2).fill({fields:'id,date_modified_gmt,fee_lines',include:'73,74'}));
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 const beforeFullFeeAudit=await page.evaluate(()=>{
  sessionStorage.setItem('mock-fee-census','4');
  return window.__orderSourceReads.length;
 });
 await field('Orders to audit','fee-census');
 await action('Audit all order fees');
 const pausedCensus=page.locator('s-banner[heading="WooCommerce fee census paused"]');
 await pausedCensus.waitFor({state:'attached'});
 assert.match(await pausedCensus.innerText(),/Pass 1 of 2.*0 of 2 WooCommerce orders read.*page 1/is);
 assert.equal(await feeDownload.count(),0);
 await action('Retry');
 await pausedCensus.waitFor({state:'detached'});
 await page.getByText('1 with fees · 1 without fees · 0 unverified',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await csvRows(feeDownload),[{source_order_id:'73',fee_state:'absent'},{source_order_id:'74',fee_state:'present'}]);
 const fullFeeReads=await page.evaluate(start=>{
  sessionStorage.removeItem('mock-fee-census');
  return window.__orderSourceReads.slice(start);
 },beforeFullFeeAudit);
 assert.deepEqual(fullFeeReads,Array(7).fill({fields:'id,date_modified_gmt,fee_lines',include:null}));
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field('Orders to audit','money-ids');
 await field('WooCommerce order IDs','74');
 await action('Audit selected order totals');
 await page.getByText('1 verified · 0 changed · 0 unverified',{exact:true}).waitFor({state:'attached'});
 await page.getByText('0 totals matched · 1 with discrepancies · 0 need review',{exact:true}).waitFor({state:'attached'});
 const [orderMoney]=await csvRows(page.locator('s-button[download="storeclone-exact-order-money-evidence.csv"]'));
 assert.equal(orderMoney.discount_delta,'-1.00');
 assert.equal(orderMoney.grand_delta,'1.00');
 assert.equal(orderMoney.source_total_discrepancies,'discount_total_mismatch|grand_total_mismatch');
 assert.doesNotMatch(JSON.stringify(orderMoney),/Private fixture/);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.setItem('mock-fee-census','4'));
 await field('Orders to audit','fee-census');
 await action('Audit all order fees');
 await pausedCensus.waitFor({state:'attached'});
 await action('Close');
 await pausedCensus.waitFor({state:'detached'});
 assert.equal(await feeDownload.count(),0);
 await page.evaluate(()=>sessionStorage.removeItem('mock-fee-census'));
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/order-audit');
 await page.locator('s-admin-action[heading="StoreClone order audit"]').waitFor({state:'attached'});
 await field('Orders to audit','shopify-identities');
 assert.equal(await page.getByText('Unlock saved connection',{exact:true}).count(),0);
 await action('Audit Shopify order identities');
 await page.getByText('Shopify orders verified · 1. Source markers · 1. Conflicts · 0.',{exact:true}).waitFor({state:'attached'});
 const identityDownload=page.locator('s-button[download]').filter({hasText:'Download Shopify order identities CSV'});
 const identityRows=await csvRows(identityDownload);
 assert.equal(identityRows.filter(row=>row.record_type==='snapshot').length,1);
 assert.deepEqual(identityRows.filter(row=>row.record_type==='marker').map(row=>[row.evidence_key,row.shopify_order_id]),[[auditTag,'gid://shopify/Order/73']]);
 assert.ok(identityRows.every(row=>row.shopify_domain==='destination.myshopify.com'&&/^[a-f0-9]{64}$/.test(row.snapshot_sha256)&&/^[a-f0-9]{64}$/.test(row.evidence_sha256)));
 assert.doesNotMatch(JSON.stringify(identityRows),/fixture-buyer@example\.com|Private fixture|"#73"|"10\.00"/);
 assert.deepEqual(await page.evaluate(()=>({source:window.__orderSourceReads,writes:window.__writes})),{source:[],writes:[]});
 await action('Close');
 await page.goto(base+'/order-contact-recovery');
 const recoveryPanel=page.locator('s-admin-action[heading="Recover WooCommerce order contacts"]');
 await recoveryPanel.waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await recoveryPanel.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Preview order contact recovery');
 await recoveryPanel.getByText('1 eligible phone fields · 0 eligible shipping addresses · 0 orders held for review',{exact:true}).waitFor({state:'attached'});
 const recoveryPhone=recoveryPanel.locator('s-checkbox[label="Phone"]');
 const saveRecovery=recoveryPanel.locator('s-button').filter({hasText:'Save order contact fields'});
 assert.equal(await recoveryPhone.evaluate(el=>el.checked),false);
 assert.equal(await recoveryPanel.locator('s-checkbox[label="Shipping address"]').count(),0);
 assert.equal(await saveRecovery.evaluate(el=>el.disabled),true);
 await field('Phone',true);
 const recoveryConfirm='I confirm saving 1 field on 1 order';
 assert.equal(await recoveryPanel.locator('s-checkbox[label="'+recoveryConfirm+'"]').evaluate(el=>el.checked),false);
 assert.equal(await saveRecovery.evaluate(el=>el.disabled),true);
 await field(recoveryConfirm,true);
 assert.equal(await saveRecovery.evaluate(el=>el.disabled),false);
 assert.doesNotMatch(await recoveryPanel.innerText(),/Private fixture|fixture-buyer@example\.com|12025550197/);
 assert.deepEqual(await page.evaluate(()=>({ids:window.__orderContactIds,woo:window.__orderSourceReads,writes:window.__writes})),contactEvidence);
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/discount-audit');
 await page.locator('s-admin-action[heading="StoreClone discount audit"]').waitFor({state:'attached'});
 await field('Passphrase (16–256 characters)',phrase);await action('Unlock saved connection');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 const discountContinue=page.locator('s-admin-action s-button').filter({hasText:'Continue to data selection'});
 assert.equal(await discountContinue.evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__discountReads),[]);
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Audit all discounts');
 await page.getByText('2 WooCommerce coupons · 3 Shopify discounts',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Starting cohort verified through WooCommerce coupon ID 302. 1 later WooCommerce coupon deferred.',{exact:true}).waitFor({state:'attached'});
 await page.getByText('1 matched · 0 missing · 1 need review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('0 missing coupons pass scheduled-import configuration and scope checks.',{exact:true}).waitFor({state:'attached'});
 const discountsDownload=page.locator('s-button[download="storeclone-discount-audit-1.csv"]').filter({hasText:'Download discount audit CSV'});
 const auditedDiscounts=await csvRows(discountsDownload);
 assert.deepEqual(auditedDiscounts.map(row=>[row.match,row.amount_match]),[['matched','matched'],['review','review']]);
 for(const [i,row] of auditedDiscounts.entries()){
  const ownerHash=createHash('sha256').update(JSON.stringify(['destination.myshopify.com',discountCases[i].hash])).digest('hex');
  assert.equal(row.source_coupon_hash,ownerHash);
  assert.equal(row.source_coupon_id,String(discountCases[i].id));
  assert.equal(row.source_scope_mapping,'mapped');
  for(const key of ['identity_match','scope_match','schedule_match','original_expiry_match','usage_limit_match','recorded_usage_match'])assert.equal(row[key],'matched',key);
  assert.equal(row.native_expiry_match,'metadata_only');
  assert.equal(row.source_expiry_state,'set');
  assert.equal(row.source_original_expiry_utc,'2090-02-01T17:00:00.000Z');
  assert.equal(row.shopify_discount_gid,'gid://shopify/DiscountCodeNode/'+discountCases[i].id);
  assert.equal(row.shopify_starts_at_utc,'2099-01-01T00:00:00.000Z');
  assert.equal(row.shopify_ends_at_state,'none');
  assert.equal(row.shopify_ends_at_utc,'');
 }
 const discountsCsv=decodeURIComponent((await discountsDownload.getAttribute('href')).split(',').slice(1).join(','));
 for(const {code} of discountCases)assert.ok(!discountsCsv.toLowerCase().includes(code));
 assert.doesNotMatch(discountsCsv,/DiscountCodeNode\/303|scwoo-/);
 await page.getByText('Shopify discount ownership records to review · 1',{exact:true}).waitFor({state:'attached'});
 const ownershipDownload=page.locator('s-button[download="storeclone-discount-ownership-1.csv"]').filter({hasText:'Download Shopify ownership CSV'});
 assert.deepEqual(await csvRows(ownershipDownload),[{shopify_discount_gid:'gid://shopify/DiscountCodeNode/303',reason:'source_absent_from_starting_cohort'}]);
 const ownershipCsv=decodeURIComponent((await ownershipDownload.getAttribute('href')).split(',').slice(1).join(','));
 assert.doesNotMatch(ownershipCsv,/synthetic-unlinked-coupon|scwoo-/);
 assert.deepEqual(await page.evaluate(()=>window.__discountReads),['DiscountAuditShop','DiscountAuditDestination','DiscountAuditShop']);
 await field('Coupons to audit','exact');
 await discountsDownload.waitFor({state:'detached'});
 await field('WooCommerce coupon IDs','301, 301');
 await action('Audit selected coupons');
 assert.match(await page.locator('s-text-area[label="WooCommerce coupon IDs"]').getAttribute('error'),/different WooCommerce coupon IDs/);
 const fullCouponReads=[{include:null,perPage:'1',head:true},{include:null,perPage:'100'},{include:null,perPage:'100'}];
 assert.deepEqual(await page.evaluate(()=>window.__couponSourceReads),fullCouponReads);
 await field('WooCommerce coupon IDs','301');
 await action('Audit selected coupons');
 await page.getByText('1 selected WooCommerce coupon · 3 Shopify discounts',{exact:true}).waitFor({state:'attached'});
 const exactDiscountDownload=page.locator('s-button[download="storeclone-discount-audit-exact-1.csv"]');
 assert.deepEqual(await csvRows(exactDiscountDownload),[auditedDiscounts[0]]);
 assert.equal(await ownershipDownload.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__couponSourceReads),[...fullCouponReads,
  {include:'301',perPage:'1'},{include:'301',perPage:'1'}]);
 await field('Coupons to audit','shopify');
 await exactDiscountDownload.waitFor({state:'detached'});
 await field('Shopify discount ID','301');
 await action('Audit Shopify discount');
 await page.getByText('1 selected WooCommerce coupon · 3 Shopify discounts',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await csvRows(exactDiscountDownload),[auditedDiscounts[0]]);
 assert.equal(await ownershipDownload.count(),0);
 assert.deepEqual(await page.evaluate(()=>window.__couponSourceReads.slice(-2)),[{include:null,perPage:'1',byCode:true},{include:'301',perPage:'1'}]);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await action('Close');
 assert.equal(await page.evaluate(()=>window.__closed),true);
 await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Data to migrate','pages');await action('Scan source page');
 await page.getByText('Unsupported content · 111 unresolved inline media references',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.locator('s-checkbox[label="Record 2 · WP fashion — review"]').evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await field('I confirm this destination and selected records',true);
 await action('Import selected records');
 await page.getByText('1 created · 0 skipped · 1 review',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{page:'wp-guide'}]);
 await page.evaluate(()=>{
  sessionStorage.setItem('mock-customer-migration','yes');
  sessionStorage.setItem('mock-customer-migration-pause','yes');
 });
 const connectCustomerMigration=async()=>{
  await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
  await action('Customer migration');await heading('Customer migration');
  await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
  await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
  await action('Continue to data selection');
 };
 const retryCustomerCheck=async()=>{
  await page.getByText('0 of 2 customer IDs checked. Retry to continue from page 1.',{exact:true}).waitFor({state:'attached'});
  const pausedState=await page.evaluate(()=>({writes:window.__writes,stored:sessionStorage.getItem('mock-customer-migration-fields')}));
  assert.deepEqual(pausedState,{writes:[],stored:null});
  await action('Retry customer ID check');
 };
 const confirmCustomerMigration=async(button,{total=2,append,interrupt=false}={})=>{
  if(interrupt)await page.evaluate(()=>sessionStorage.setItem('mock-customer-cohort-failures','4'));
  await action('Review customer migration');
  if(interrupt)await retryCustomerCheck();
  await page.getByText(`Import customers · ${total} source customers`,{exact:true}).waitFor({state:'attached'});
  if(append)await page.evaluate(count=>sessionStorage.setItem('mock-customer-migration-total',String(count)),append);
  await field('I confirm this source and Shopify destination',true);
  if(interrupt)await page.evaluate(()=>sessionStorage.setItem('mock-customer-cohort-failures','4'));
  await action(button);
  if(interrupt)await retryCustomerCheck();
 };
 await page.evaluate(()=>sessionStorage.setItem('mock-customer-review-preview','yes'));
 await connectCustomerMigration();
 await action('Review customer migration');
 await page.getByText('Page 1 review overlap · 1 in both activities · 0 in matching only · 0 in import only',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Source customers sharing an email or phone · 0',{exact:true}).waitFor({state:'attached'});
 assert.equal(await page.getByText('No usable email or phone · 1',{exact:true}).count(),2);
 assert.equal(await page.locator('s-button').filter({hasText:'Start customer migration'}).evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>({writes:window.__writes,stored:sessionStorage.getItem('mock-customer-migration-fields')})),{writes:[],stored:null});
 await page.evaluate(()=>sessionStorage.removeItem('mock-customer-review-preview'));
 await connectCustomerMigration();
 await field('Match existing Shopify customers first',false);
 await field('Preserve WooCommerce address districts',false);
 await confirmCustomerMigration('Start customer migration',{append:3,interrupt:true});
 await page.waitForFunction(()=>typeof window.__continueCustomerMigration==='function');
 await action('Pause migration');
 await page.evaluate(()=>window.__continueCustomerMigration());
 await page.getByText('Customer migration paused',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:'gid://shopify/Customer/810'}]);
 const customerOwnedProfile=await page.evaluate(()=>{
  sessionStorage.setItem('mock-customer-migration-total','4');
  const [owner]=JSON.parse(sessionStorage.getItem('mock-customer-migration-profiles'));
  sessionStorage.setItem('mock-customer-migration-profiles',JSON.stringify([{...owner,id:'gid://shopify/Customer/899'}]));
  return owner;
 });
 await connectCustomerMigration();
 await confirmCustomerMigration('Resume customer migration');
 await page.getByText('The saved customer migration evidence did not match current records.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(owner=>sessionStorage.setItem('mock-customer-migration-profiles',JSON.stringify([owner])),customerOwnedProfile);
 await connectCustomerMigration();
 await confirmCustomerMigration('Resume customer migration');
 await page.getByText('Customer migration complete',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:'gid://shopify/Customer/811'}]);
 await connectCustomerMigration();
 await field('Match existing Shopify customers first',false);
 await field('Preserve WooCommerce address districts',false);
 await confirmCustomerMigration('Start customer migration',{total:4});
 await page.getByText('Import customers · 4 of 4 processed · 2 saved · 2 skipped · 0 for review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Customer migration complete',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{customer:'gid://shopify/Customer/812'},{customer:'gid://shopify/Customer/813'}]);
 await connectCustomerMigration();
 await field('Match existing Shopify customers first',false);
 await field('Preserve WooCommerce address districts',false);
 await confirmCustomerMigration('Start customer migration',{total:4});
 await page.getByText('Import customers · 4 of 4 processed · 0 saved · 4 skipped · 0 for review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Customer migration complete',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>{
  for(const key of ['mock-customer-migration','mock-customer-migration-fields','mock-customer-migration-profiles','mock-customer-migration-total','mock-customer-cohort-failures'])sessionStorage.removeItem(key);
  sessionStorage.setItem('mock-exact-order-pilot','yes');
 });
 await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
 await action('Historical order pilot');await heading('Historical order pilot');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('WooCommerce order IDs','74, 74');
 await action('Preview selected orders');
 assert.equal(await page.locator('s-text-field[label="WooCommerce order IDs"]').getAttribute('error'),'Enter one to five different WooCommerce order IDs.');
 assert.deepEqual(await page.evaluate(()=>window.__orderSourceReads),[]);
 await field('WooCommerce order IDs','75, 74');
 await action('Preview selected orders');
 const pilotPanel=page.locator('s-admin-action[heading="Historical order pilot"]');
 await pilotPanel.locator('s-section[heading="Review exact orders"],s-banner[tone="critical"]').waitFor({state:'attached'});
 assert.match(await pilotPanel.innerText(),/1 ready · 0 already in Shopify · 1 for review/);
 await page.getByText('WooCommerce order 75 · Needs review',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Source payment pending · Source order unfulfilled',{exact:true}).waitFor({state:'attached'});
 await page.getByText('Custom line · Quantity 1 · Original subtotal USD 5.00',{exact:true}).waitFor({state:'attached'});
 const readyPilotRow=pilotPanel.locator('s-stack:has(> s-checkbox[label="Import WooCommerce order 74"])');
 for(const summary of ['Source buyer email present · Buyer phone absent',
  'Source billing address present · Phone absent · Bangladesh district code present','Source shipping address absent']){
  await readyPilotRow.getByText(summary,{exact:true}).waitFor({state:'attached'});
 }
 assert.doesNotMatch(await pilotPanel.innerHTML(),/\.invalid\b|Pilot Fixture Lane 74|\bBD-13\b/);
 assert.equal(await page.locator('s-checkbox[label="Import WooCommerce order 74"]').evaluate(el=>el.checked),true);
 assert.equal(await page.locator('s-button').filter({hasText:'Import one order'}).evaluate(el=>el.disabled),true);
 await field('I confirm these orders and destination and have paused order automations',true);
 await field('Import WooCommerce order 74',false);
 assert.equal(await page.locator('s-button').filter({hasText:'Import one order'}).count(),0);
 await field('Import WooCommerce order 74',true);
 assert.equal(await page.locator('s-button').filter({hasText:'Import one order'}).evaluate(el=>el.disabled),true);
 assert.deepEqual(await page.evaluate(()=>({orders:window.__orderSourceReads,writes:window.__writes})),{orders:[{include:'74,75'}],writes:[]});
 await page.evaluate(()=>sessionStorage.removeItem('mock-exact-order-pilot'));
 await page.goto(base+'/cutover');await heading('Final cutover');
 await page.getByText('Audit all order dates. Back up the source, freeze edits and checkout, and pause automations.',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await field('Modified after (UTC, optional)','2026-09-28T00:00:00Z');
 await field('Modified before (UTC, optional)','2026-09-29T00:00:00Z');
 await field('I froze source and destination changes, paused automations and kept a backup.',true);
 await action('Scan selected data');
 await page.getByText('Select a Shopify stock location.',{exact:true}).waitFor({state:'attached'});
 await page.locator('s-select[label="Inventory destination"] s-option[value="gid://shopify/Location/44"]').waitFor({state:'attached'});
 await field('Inventory destination','gid://shopify/Location/44');
 await action('Scan selected data');
 const review=page.locator('s-section[heading="Review migration"]');
 await review.waitFor({state:'attached'});
 const totalFor=name=>review.locator('s-table-row').filter({hasText:name}).locator('s-table-cell').nth(1).textContent();
 assert.equal(await totalFor('Historical orders'),'1');
 assert.equal(await totalFor('Order financial reconciliation (CSV)'),'3');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.goto(base+'/full-migration');await heading('WooCommerce full-store migration');
 await page.getByText('https://source.example.com',{exact:true}).waitFor({state:'attached'});
 await field('I own or am authorized to migrate this source store and its personal data where applicable',true);
 await action('Continue to data selection');
 await action('Disconnect source');
 await page.locator('s-password-field[label="Passphrase (16–256 characters)"]').waitFor({state:'attached'});
 // The Settings entry leads to the existing Products action and its shared app journal.
 await page.evaluate(()=>sessionStorage.setItem('mock-catalog-recovery-workspace',JSON.stringify({
  version:1,presets:[],history:[],blocked:[['https://source.example.com','product','woo:36']],
  active:{id:'fixture-recoverable-batch',origin:'https://source.example.com',destination:'destination.myshopify.com',
   currency:'USD',settings:{platform:'woocommerce',demo:false},rows:[
   {kind:'product',state:'created',handle:'recoverable-draft',sourceId:'woo:35',
    id:'gid://shopify/Product/35',updatedAt:'2026-11-29T00:00:00Z'},
  ]},
 })));
 await page.goto(base+'/settings');await heading('Settings');
 await page.locator('s-section[heading="Historical order access"] s-link[href="shopify:admin/orders"]').waitFor({state:'attached'});
 await page.locator('s-section[heading="Catalog recovery"] s-link[href="shopify:admin/products"]').waitFor({state:'attached'});
 assert.equal(await page.getByText('Archive draft',{exact:true}).count(),0);
 await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
 await action('Catalog recovery');await heading('Catalog recovery');
 const archive=page.getByText('Archive draft',{exact:true}),clearBlock=page.getByText('Clear block',{exact:true});
 assert.equal(await archive.evaluate(button=>button.disabled),true);
 assert.equal(await clearBlock.evaluate(button=>button.disabled),true);
 await field('I reviewed these drafts and want to archive them.',true);
 await action('Archive draft');
 await page.waitForFunction(()=>window.__saved?.active.rows[0].state==='archived');
 await archive.waitFor({state:'detached'});
 assert.equal(await clearBlock.evaluate(button=>button.disabled),true);
 await field('I reviewed the destination record.',true);
 await action('Clear block');
 await page.waitForFunction(()=>window.__saved?.blocked.length===0);
 await page.getByText('No drafts or blocked identities to review.',{exact:true}).waitFor({state:'attached'});
 assert.deepEqual(await page.evaluate(()=>window.__writes),[{archived:'gid://shopify/Product/35'}]);
 await action('Back');await heading('Additional WooCommerce data');
 await page.evaluate(()=>sessionStorage.removeItem('mock-catalog-recovery-workspace'));
 await page.evaluate(()=>sessionStorage.setItem('mock-migration-history',JSON.stringify({
  version:2,id:'d'.repeat(24),fingerprint:'a'.repeat(64),lease:null,
  report:{origin:'https://source.example.com',destination:'destination.myshopify.com',
   startedAt:'2026-11-30T13:00:00Z',state:'complete',
   modules:[{entity:'orders',total:2,state:'complete',created:2,processed:2,exceptions:[]}]},
  history:[{origin:'https://source.example.com',destination:'destination.myshopify.com',
   startedAt:'2026-11-29T13:00:00Z',state:'complete',
   modules:[{entity:'customers',total:1,state:'complete',created:1,processed:1,exceptions:[]}]}],
 })));
 await page.goto(base+'/migration-history');await heading('Full migration history');
 await page.locator('s-link[href="shopify:admin/products"]').waitFor({state:'attached'});
 assert.match(await page.locator('s-page').innerText(),/StoreClone Additional data → Full migration history/);
 await page.goto(base+'/additional-data-action');await heading('Additional WooCommerce data');
 await action('Full migration history');await heading('Full migration history');
 const historyRuns=page.locator('s-select[label="Migration run"]');
 await historyRuns.waitFor({state:'attached'});
 assert.equal(await historyRuns.locator('s-option').count(),2);
 const historyDownload=page.locator('s-button[download="storeclone-report.csv"]');
 assert.equal((await csvRows(historyDownload))[0].module,'orders');
 await action('Show CSV');
 await field('Migration run','1');
 assert.equal((await csvRows(historyDownload))[0].module,'customers');
 assert.match(await page.locator('s-text-area[readonly]').evaluate(node=>node.value),/customers/);
 await action('Back');await heading('Additional WooCommerce data');
 assert.deepEqual(await page.evaluate(()=>window.__writes),[]);
 await page.evaluate(()=>sessionStorage.removeItem('mock-migration-history'));
 assert.deepEqual(errors,[]);
 console.log('PASS: catalog confirmation, saved connection, native audit CSVs, targeted catalog updates, customer pause and replay, cutover preview, and WordPress draft readback (mocked Shopify host).');
}finally{
 try{await browser?.close()}
 finally{await new Promise(r=>server.close(r))}
}
