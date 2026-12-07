import {build} from 'esbuild';
import {transform} from '@swc/core';
import {minify} from 'terser';
import {tokenizer} from 'acorn';
import {parse,print,stripIgnoredCharacters,visit} from 'graphql';
import {brotliCompressSync,constants} from 'node:zlib';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {compactAppHomeKeys} from './compact-app-home-keys.mjs';
import {extensionLocale} from './extension-locale.mjs';
const base=new URL('../',import.meta.url);
const messages=JSON.parse(await readFile(new URL('locales/en.default.json',base),'utf8'));
const extensions=[
 {handle:'app-home',title:'Hosted App Home',entry:'AppHome.jsx',target:'admin.app.home.render',minimumKeys:101},
 {handle:'customer-audit',title:'Customer audit action',entry:'CustomerAudit.jsx',target:'admin.customer-index.action.render',minimumKeys:0,auditOnly:true},
 {handle:'customer-district-backfill',title:'Customer district backfill action',entry:'CustomerDistrictBackfill.jsx',target:'admin.customer-index.action.render',minimumKeys:0,allowedMutations:['StoreCloneDistrictBackfill']},
 {handle:'targeted-product-links',title:'Targeted product links action',entry:'TargetedProductLinks.jsx',target:'admin.product-index.action.render',minimumKeys:0,allowedMutations:['StoreCloneLinkSource','WriteAppField','StoreCloneEnableDuplicateTracking','StoreCloneActivateLinkedLevel','StoreCloneSetLinkedQuantity','StoreCloneSaveProductMetadata','StoreCloneFillVariantWeights']},
 {handle:'additional-data-action',title:'Additional data action',entry:'AdditionalDataAction.jsx',target:'admin.product-index.action.render',minimumKeys:0},
 {handle:'catalog-audit',title:'Catalog audit action',entry:'CatalogAudit.jsx',target:'admin.product-index.action.render',minimumKeys:0,auditOnly:true},
 {handle:'order-audit',title:'Order audit action',entry:'OrderAudit.jsx',target:'admin.order-index.action.render',minimumKeys:0,auditOnly:true},
 {handle:'order-contact-recovery',title:'Order contact recovery action',entry:'OrderContactRecovery.jsx',target:'admin.order-index.action.render',minimumKeys:0,allowedMutations:['StoreCloneOrderContactRecovery','WriteAppField']},
 {handle:'discount-audit',title:'Discount audit action',entry:'DiscountAudit.jsx',target:'admin.discount-index.action.render',minimumKeys:0,auditOnly:true},
 {handle:'wordpress-image-witness',title:'WordPress image action',entry:'WordPressImageWitnessAction.jsx',target:'admin.product-index.action.render',minimumKeys:0,allowedMutations:['StoreCloneStageVideo','StoreCloneSharedImage','WriteAppField']}
];
const emit=process.argv.includes('--emit');

async function checkLocale(sourceRoot,title,minimumKeys){
 const keys=new Set();
 for(const name of (await readdir(sourceRoot)).filter(f=>/\.(?:js|jsx)$/.test(f))){
  const source=await readFile(new URL(name,sourceRoot),'utf8');
  for(const [,key] of source.matchAll(/\btranslate\(['"]([\w.]+)['"]/g)){
   assert.ok(typeof messages[key]==='string'&&messages[key].trim(),title+' is missing native locale message: '+key);
   keys.add(key);
  }
 }
 assert.ok(keys.size>=minimumKeys,'Expected native locale messages to be loaded separately from the bundle');
 return keys;
}
for(const name of ['shopify.app.toml','shopify.app.gear-and-go.toml']){
 const app=await readFile(new URL(name,base),'utf8');
 assert.match(app,/embedded_app_direct_api_access\s*=\s*true/);
 assert.match(app,/direct_api_mode\s*=\s*"offline"/);
 assert.match(app,/read_files/);
 for(const scope of ["write_customers","write_orders","read_all_orders","write_discounts","write_content","write_online_store_navigation"])assert.ok(app.includes(scope),scope+" missing");
 assert.match(app,/\[product\.metafields\.app\.storeclone_source_identity\]/);
 assert.match(app,/\[collection\.metafields\.app\.storeclone_source_identity\]/);
 assert.match(app,/\[page\.metafields\.app\.storeclone_source_identity\]/);
 assert.match(app,/\[article\.metafields\.app\.storeclone_source_identity\]/);
 assert.match(app,/\[customer\.metafields\.app\.woo_address_districts\]/);
 assert.equal((app.match(/access\.admin\s*=\s*"merchant_read"/g)||[]).length,5);
}
// Use small alphabets for local names and private properties to improve Brotli compression.
const identifierAlphabet='eairontslcudpmhgbfyv';
const propertyAlphabet='eaiourtnslcdpmhgbfyv';
function bundleIdentifier(index,alphabet=identifierAlphabet){
 let name='';
 do{
  name+=alphabet[index%alphabet.length];
  index=Math.floor(index/alphabet.length)-1;
 }while(index>=0);
 return name;
}
// These names stay inside the extension. Shopify payloads, checkpoints and CSV headers keep their names.
const privateProperties=[
 'expectedReceived expectedRefund expectedTax expectedDiscount sourceCustomerId sourceVariationId originalSubtotal reviewReason',
 'expectedTotal orderParent orderVariants couponCodes sourceProductId productMappings collectionMappings legacyTitle previousLastId',
 'mappedProducts sourceTag expectedInput variantBefore wooDuplicates bulkOptions',
 'activePlan activeId headerWarning beginNew inspectDestination setPercentage saveSelection resetCollectionMode saveNamedPreset',
 'selectRows selectionLocked restoring wooConnect runImport choosePlatform loadPreset deletePreset setCurrency setPermission',
 'setDemo setFields setFx setMarkup setStock setSuggestions newBatch onlyCollections locationError scanProgress setVendor',
 'setSource setType excludedCollections wooSession setWooSession setSession onSettled catalogPending renderRow numeric',
 'targeted historyOnly onConnect onExport onPage onProgress',
 'existingId destinationHandle needsReview emptySource mergeMembers missingSourceProducts sourceCurrency',
 'crossCheck sourceConnection sourceFingerprint firstSourceFingerprint lastSourceId resumeKey payload sourceChecks issue',
 'changeCount variantIds patches scalar defaultId identityOnly extraMembers multipleAddresses',
 'warnings inlineFiles pageProcessed pageTotal maxBytes districts roles windowFingerprint',
 'identity amounts savedWindowAfter clearBlock hasPrevious authorized collectTitles onFallback sourceBarcode',
 'issues dependencies scopeKeys orderGuard markerOwner markersComplete lookup verifyAtStart numberCandidate orderVariantIds',
 'imageHash lineNetTotals cancellation linkSkuOwners linkReviewReason sourceHandle sourceSkuOwners',
 'fetcher checkpoint beforeAdditionalMutation latestTarget persistent deduplicate adaptive'
].join(' ').split(' ');
// Each request sends one operation without an operationName. Keep original
// names in the debug map while using anonymous operations in the bundle.
function compactGraphql(source,compactFragments){
 const names={},parts=[];
 let cursor=0;
 const tokens=[...tokenizer(source,{ecmaVersion:'latest'})];
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i];
  const template=token.type.label==='template'&&tokens[i-2]?.type.label==='='&&
   tokens[i-1]?.type.label==='`'&&tokens[i+1]?.type.label==='`';
  if((token.type.label!=='string'&&!template)||!/^(query|mutation)\s+[A-Za-z_]/.test(token.value))continue;
  let document;
  try{document=parse(token.value,{noLocation:true})}catch{continue}
  const operations=document.definitions.filter(definition=>definition.kind==='OperationDefinition');
  const name=operations[0]?.name;
  if(operations.length!==1||!name)continue;
  const fragmentAliases=new Map(compactFragments?document.definitions.filter(item=>item.kind==='FragmentDefinition')
   .map(({name},index)=>[name.value,bundleIdentifier(index)]):[]);
  if(fragmentAliases.size)document=visit(document,{
   FragmentDefinition:aliasFragment,
   FragmentSpread:aliasFragment
  });
  function aliasFragment(item){
   const alias=fragmentAliases.get(item.name.value);
   assert.ok(alias,'Expected a declared GraphQL fragment');
   return {...item,name:{...item.name,value:alias}};
  }
  const original=stripIgnoredCharacters(fragmentAliases.size?print(document):token.value);
  const unnamed=original.replace(/^(query|mutation) [A-Za-z_]\w*/,'$1').replace(/^query(?=\{)/,'');
  const compact=Object.hasOwn(names,unnamed)&&names[unnamed]!==name.value?original:unnamed;
  const start=template?tokens[i-1].start:token.start,end=template?tokens[i+1].end:token.end;
  const literal=JSON.stringify(compact),lines=source.slice(start,end).split(/\r\n|[\r\n\u2028\u2029]/);
  if(lines.length===1&&literal.length>lines[0].length)continue;
  names[compact]=name.value;
  if(compact===unnamed)document.definitions.find(d=>d.kind==='OperationDefinition').name=undefined;
  assert.deepEqual(parse(compact,{noLocation:true}),document);
  // Preserve the following token's line and column for the next compiler pass.
  const padding=lines.length===1?literal.padEnd(lines[0].length):
   literal.slice(0,-1)+('\\'+'\n').repeat(lines.length-1)+'"'.padEnd(lines.at(-1).length);
  parts.push(source.slice(cursor,start),padding);
  cursor=end;
 }
 parts.push(source.slice(cursor));
 return {code:parts.join(''),names};
}
const compress={passes:2,reduce_funcs:false};
const experimentalRepairs=new Set(['RecordImportedPayment','ImportHistoricalFulfillment','ImportOfflineRefund']);

async function compileExtension({handle,title,entry,target,minimumKeys,auditOnly,allowedMutations}){
 const root=new URL('extensions/'+handle+'/',base);
 const sourceRoot=new URL('src/',root);
 const keys=await checkLocale(sourceRoot,title,minimumKeys);
 const config=await readFile(new URL('shopify.extension.toml',root),'utf8');
 assert.equal(config.match(/^\s*handle\s*=\s*"([^"]+)"/m)?.[1],handle,title+' has an unexpected extension handle');
 assert.equal(config.match(/^\s*target\s*=\s*"([^"]+)"/m)?.[1],target,title+' has an unexpected extension target');
 assert.equal(config.match(/^\s*module\s*=\s*"([^"]+)"/m)?.[1],'./src/'+entry,title+' has an unexpected entry module');
 const dist=new URL('dist/',root),filename=handle+'.js';
 const outfile=fileURLToPath(new URL(filename,dist));
 const appHome=handle==='app-home';
 const initializer=appHome?'init':'(...args)=>init(...args)';
 const identifiers=appHome?'eairontscludpmhgbf':identifierAlphabet;
 const properties=appHome?propertyAlphabet.slice(0,-4):propertyAlphabet;
 const mangledProperties=appHome?[...privateProperties,'windowProof']:privateProperties;
 // Register the same Remote DOM target and preserve the Admin runtime syntax.
 const result=await build({
  stdin:{contents:'import init from "./'+entry+'";shopify.extend("'+target+'",'+initializer+');',resolveDir:fileURLToPath(sourceRoot),sourcefile:handle+'-entry.js'},
  define:{STORECLONE_PRODUCTION:'true',STORECLONE_DIRECT_API:'true',STORECLONE_AUDIT_ONLY:String(Boolean(auditOnly||allowedMutations)),
   STORECLONE_APP_HOME:String(appHome),
   STORECLONE_CUSTOMER_OWNERSHIP_AUDIT:String(handle==='customer-audit'),
   STORECLONE_ORDER_AUDIT:String(handle==='order-audit'),
   STORECLONE_TARGETED_PRODUCT_LINKS:String(handle==='targeted-product-links'),
   STORECLONE_SINGLE_PAGE:String(handle==='additional-data-action')},
  outfile,bundle:true,write:false,format:'iife',
  ...(appHome||handle==='additional-data-action'?{alias:{'preact/jsx-runtime':fileURLToPath(new URL('scripts/preact-shared-jsx.mjs',base))}}:{}),
  ...(appHome?{supported:{'logical-assignment':false}}:{}),
  platform:'browser',jsx:'automatic',jsxImportSource:'preact',target:'es2022',minify:true,metafile:true,sourcemap:'external',logLevel:'warning'
 });
 // Chain the source maps through both optimizer passes.
 const documents=compactGraphql(result.outputFiles.find(file=>file.path===outfile).text,appHome);
 const optimized=await transform(documents.code,{
  filename:outfile,swcrc:false,configFile:false,isModule:false,minify:true,sourceMaps:true,
  inputSourceMap:result.outputFiles.find(file=>file.path===outfile+'.map').text,
  jsc:{target:'es2022',minify:{compress,mangle:false}}
 });
 const optimizedBundle=await minify({[filename]:optimized.code},{
  ecma:2022,toplevel:true,compress:{...compress,reduce_funcs:true,...(appHome?{passes:4}:{})},format:{quote_style:2},
  mangle:{
   nth_identifier:{get:index=>bundleIdentifier(index,identifiers)},
   properties:{nth_identifier:{get:index=>bundleIdentifier(index,properties)},regex:new RegExp('^(?:'+mangledProperties.join('|')+')$')}
  },
  sourceMap:{content:optimized.map,filename}
 });
 const output={code:optimizedBundle.code,map:JSON.parse(optimizedBundle.map)};
 const localeMessages=extensionLocale(messages,output.code,config);
 const {code,map}=appHome||handle==='additional-data-action'?compactAppHomeKeys(output.code,output.map,localeMessages):output;
 const locale=JSON.stringify(localeMessages);
 const localeBytes=Buffer.byteLength(JSON.stringify(locale));
 assert.ok(localeBytes<=30*1024,title+' English locale exceeds Shopify’s 30 KB budget ('+localeBytes+' bytes)');
 const mutations=new Set();
 for(const token of tokenizer(code,{ecmaVersion:'latest'})){
  if(token.type.label!=='string'&&token.type.label!=='template')continue;
  const name=documents.names[token.value]??/^mutation\s+(\w+)/.exec(token.value)?.[1];
  assert.ok(!experimentalRepairs.has(name),'Experimental order repair in '+title+' bundle: '+name);
  assert.ok(!/^mutation\b/.test(token.value)||!/\bbulkOperationRun(?:Query|Mutation)\s*\(/.test(token.value),'Direct API bulk operation in '+title+' bundle: '+name);
  if(auditOnly)assert.ok(!/^mutation(?:\s|[{(])/.test(token.value),'Mutation in '+title+' bundle: '+name);
  if(allowedMutations&&/^mutation(?:\s|[{(])/.test(token.value))mutations.add(name);
 }
 if(allowedMutations)assert.deepEqual(mutations,new Set(allowedMutations),'Unexpected mutation set in '+title+' bundle');
 // Match Shopify CLI's bundle compression and quality.
 const js=Buffer.from(code),compressed=brotliCompressSync(js,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}).length;
 console.log(title+' bundle: '+js.length+' bytes minified, '+compressed+' bytes Brotli (64 KiB Shopify limit).');
 console.log(keys.size+' native locale messages validated ('+localeBytes+' bytes); '+(64*1024-compressed)+' bytes of bundle headroom.');
 return {dist,outfile,js,debugMap:{...map,x_storeclone_operations:documents.names},metafile:result.metafile,
  handle,title,compressed,locale,localeDir:new URL('locales/',root)};
}

const bundles=[];
for(const extension of extensions)bundles.push(await compileExtension(extension));
// Validate every extension before replacing any release output.
for(const {title,compressed} of bundles)assert.ok(compressed<=64*1024,title+' bundle exceeds Shopify compressed limit');
if(emit)for(const {dist,outfile,js,debugMap,metafile,handle,locale,localeDir} of bundles){
 await mkdir(dist,{recursive:true});
 if(localeDir){
  await mkdir(localeDir,{recursive:true});
  await writeFile(new URL('en.default.json',localeDir),locale);
 }
 await Promise.all([
  writeFile(outfile,js),
  writeFile(outfile+'.map',JSON.stringify(debugMap)),
  writeFile(new URL(handle+'.metafile.json',dist),JSON.stringify(metafile))
 ]);
}
console.log('PASS: hosted extension compilation and compressed size checks.');
