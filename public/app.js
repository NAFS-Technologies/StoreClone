/* Shopify Polaris 2 web components; no custom widget library. */
const $=id=>document.getElementById(id);
const panels=['loading-panel','error-panel','home-panel','source-panel','selection-panel','config-panel','preview-panel','wait-panel','result-panel','history-panel','schedule-panel','settings-panel','catalogs-panel','media-panel','resource-panel','woo-extra-panel','woo-extra-review'];
const routes={'/':'home-panel','/imports':'source-panel','/history':'history-panel','/schedules':'schedule-panel','/settings':'settings-panel','/catalogs':'catalogs-panel','/media':'media-panel','/connections':'settings-panel','/operations':'wait-panel'};
const activeStatuses=new Set(['queued','running','stopping']);
const statusLabels={queued:'Queued',running:'In progress',stopping:'Stopping',complete:'Complete',review_required:'Needs review',failed:'Failed',interrupted:'Interrupted',cancelled:'Cancelled',verified:'Verified',submitted:'Submitted',skipped:'Skipped',enabled:'Enabled',paused:'Paused',create:'Create',update:'Update',skip:'Skip',merge:'Merge'};
const tones={complete:'success',verified:'success',enabled:'success',submitted:'info',running:'info',queued:'info',review_required:'warning',failed:'critical',interrupted:'warning',stopping:'warning',create:'success',update:'info',merge:'info'};
const kindLabels={scan:'Source scan',preview:'Import preview',scheduled_preview:'Scheduled preview',import:'Catalog import',rollback:'Rollback',woo_history_preview:'WooCommerce additional preview',woo_history_import:'WooCommerce additional migration',product:'Product',collection:'Collection',asset:'Storefront image',menu:'Navigation menu'};
const fieldNames={description:'Description',vendor:'Brand / vendor',type:'Product type',tags:'Tags',category:'Shopify category',seo:'SEO title and description',variants:'Variants',images:'Images',inventory:'Exact inventory quantities',cost:'Cost per item',metafields:'Portable metafields'};
const variantNames={price:'Price',compareAtPrice:'Compare-at price',sku:'SKU',barcode:'Barcode',shipping:'Shipping, weight, tax and stock policy'};
const mappingNames={vendorMap:'Brands / vendors',typeMap:'Product types',categoryMap:'Shopify categories',collectionMap:'Collections',locationMap:'Inventory locations'};
const mappingHelp={vendorMap:'Map a source brand to a different vendor. Unmapped brands keep their source value.',typeMap:'Map a source product type to the destination product type.',categoryMap:'Choose the source category or fallback product type, then enter a destination Shopify TaxonomyCategory GID.',collectionMap:'Map a source collection handle to a destination handle. Leave the destination empty to skip that collection.',locationMap:'Map each source inventory location to a destination location. Inventory writes require explicit mapping.'};
let me=null,presets=[],jobs=[],scan=null,scanId=null,preview=null,report=null,selectedAll=true,selected=new Set(),excluded=new Set(),productPage=1,productRequest=0,resourceState={},maps={},historyPage=1,resultPage=1,rollbackIds=new Set(),runToken=0,activeJob=null,notes=[],notesPage=1,mappingKey=null,confirmAction=null,started=false,scanBusy=false,previewBusy=false,jobBusy=false;
let draftRevision=0,draftBaseline=null,draftDirty=false,restoring=false,recordRules={},assetRules={},bulkRules=[],catalogTab='products',groupPage=1,mediaPage=1,mediaMode='grid',currentResource=null,conflictPage=1,editingOverride=null;
const resourceDefinitions=[{key:'collections',title:'Collections',description:'Create collections or merge memberships into matching collections.',label:x=>x.title,detail:x=>x.members+' products',defaultSelected:true},{key:'assets',title:'Storefront images',description:'Import selected responsive banner and homepage images into Shopify Files. Apply them in a theme separately.',label:x=>x.alt||x.heading||'Storefront image',detail:x=>[x.group,x.device,x.heading,x.cta].filter(Boolean).join(' · '),defaultSelected:false},{key:'menus',title:'Navigation menus',description:'Create new menus using mapped destination links. Existing menus remain unchanged.',label:x=>x.title,detail:x=>(x.items?.length||0)+' top-level links',defaultSelected:false}];
function element(tag,content,attrs={}){
  const e=document.createElement(tag);
  if(content instanceof Node)e.append(content);
  else if(content!==null&&content!==undefined)e.textContent=String(content);
  for(const [k,v] of Object.entries(attrs)){
    if(v===false||v===null||v===undefined)continue;
    if(k==='class')e.className=v;
    else if(v===true)e.setAttribute(k,'');
    else e.setAttribute(k,String(v));
  }
  return e;
}
function stack(children=[],attrs={}){const e=element('s-stack',null,{gap:'small',...attrs});e.append(...children);return e}
const sub=v=>element('s-text',v,{color:'subdued'});
const strong=v=>element('s-text',v,{type:'strong'});
const paragraph=v=>element('s-paragraph',v);
function badge(v){return element('s-badge',statusLabels[v]||String(v||'Unknown').replaceAll('_',' '),{tone:tones[v]||'neutral'})}
function setBadge(id,v){const e=$(id);e.textContent=statusLabels[v]||v;e.setAttribute('tone',tones[v]||'neutral')}
function checkbox(label,checked=false,attrs={}){
  const e=element('s-checkbox',null,{label,...attrs});e.checked=!!checked;return e;
}
function button(label,handler,attrs={}){
  const b=element('s-button',label,attrs);
  b.addEventListener('click',()=>perform(b,handler));
  return b;
}
function option(label,value){return element('s-option',label,{value})}
function options(id,rows,value=''){
  const e=typeof id==='string'?$(id):id;
  e.replaceChildren(...rows.map(([label,value])=>option(label,value)));
  e.value=String(value??'');
}
function value(id){const v=String($(id).value??'');if(['vendor-filter','type-filter'].includes(id)&&v==='__storeclone_all__')return '';if(['result-filter','history-filter'].includes(id)&&v==='all')return '';return v}
function checked(id){return !!$(id).checked}
function text(id,s){$(id).textContent=String(s??'')}
function visible(id,on){$(id).hidden=!on}
function banner(id,message='',tone='info'){
  const b=$(id);b.hidden=!message;if(message){b.setAttribute('tone',tone);b.textContent=message}
}
function toast(message,error=false){
  if(window.shopify?.toast?.show){try{window.shopify.toast.show(String(message),{isError:error});return}catch{}}
  // The persistent banner is used for actionable form errors; toast is supplemental.
  if(error)console.warn('StoreClone action failed');
}
function errorMessage(e){return e instanceof Error?e.message:String(e)}
function show(id){
  for(const p of panels)$(p).hidden=p!==id;
  $(id).querySelector('[data-page-error]')?.remove();
  document.getElementById('app').setAttribute('aria-busy',String(id==='loading-panel'));
  window.scrollTo({top:0,behavior:'instant'});updateSaveBar();
}
function contextUrl(path){
  const u=new URL(path,location.origin);
  for(const [k,v] of new URLSearchParams(location.search))if(!u.searchParams.has(k)&&['shop','host','embedded','locale'].includes(k))u.searchParams.set(k,v);
  return u.pathname+u.search;
}
function attachNav(){
  for(const link of document.querySelectorAll('s-app-nav s-link')){
    const route=link.getAttribute('href');link.dataset.route=route;
    // Context is kept for direct/reload navigation; Shopify syncs the path with Admin.
    link.setAttribute('href',contextUrl(route));
  }
  document.addEventListener('click',e=>{
    const target=e.composedPath().find(n=>n instanceof HTMLElement&&n.dataset?.route);
    if(!target)return;
    e.preventDefault();go(target.dataset.route).catch(handleError);
  });
  window.addEventListener('popstate',()=>route(location.pathname).catch(handleError));
  // App Bridge may issue a same-origin navigation directly instead of a DOM click.
  if(window.navigation?.addEventListener)window.navigation.addEventListener('navigate',e=>{
    const u=new URL(e.destination.url);
    if(e.canIntercept&&!e.destination.sameDocument&&e.navigationType!=='traverse'&&u.origin===location.origin&&Object.hasOwn(routes,u.pathname)&&!e.hashChange){
      e.intercept({handler:()=>route(u.pathname)});
    }
  });
}
function handleError(e){
  const message=errorMessage(e);
  if(!$('source-panel').hidden)banner('source-notice',message,'critical');
  else if(!$('config-panel').hidden)banner('config-notice',message,'critical');
  else if(!$('result-panel').hidden)banner('result-error',message,'critical');
  else {toast(message,true);const panel=panels.find(p=>!$(p).hidden);if(panel){const old=$(panel).querySelector('[data-page-error]');if(old)old.remove();const b=element('s-banner',message,{tone:'critical',dismissible:true,'data-page-error':true,slot:'supplemental-start'});$(panel).append(b)}}
}
async function perform(b,fn){
  if(b.disabled||b.loading)return;
  b.loading=true;
  try{await fn()}catch(e){handleError(e)}finally{b.loading=false}
}
function action(id,fn){const b=$(id);b.addEventListener('click',()=>perform(b,fn))}
async function request(path,data,signal){
  if(!window.shopify?.idToken)throw Error('Open StoreClone inside Shopify Admin.');
  const token=await window.shopify.idToken();
  const response=await fetch('/api/'+path,{method:data===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),signal});
  let result;try{result=await response.json()}catch{throw Error('Unexpected response from StoreClone')}
  if(!response.ok)throw Error(result.error||'Request failed');
  return result;
}
function date(v){try{return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(v))}catch{return '—'}}
function amount(n){return Number(n||0).toLocaleString()}
function titleCase(s){return String(s).replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^\w/,x=>x.toUpperCase())}
function stats(target,counts){
  $(target).replaceChildren(...counts.map(([name,num])=>{
    const box=element('s-box',null,{padding:'base',borderWidth:'small',borderRadius:'base'});
    box.append(stack([sub(name),element('s-heading',amount(num))],{gap:'small-200'}));return box
  }));
}
function table(target,rows){
  $(target).replaceChildren(...rows.map(row=>{
    const tr=element('s-table-row');
    for(const content of row){const td=element('s-table-cell');if(content instanceof Node)td.append(content);else td.textContent=String(content??'—');tr.append(td)}
    return tr;
  }));
}
function paginate(id,page,total,size){
  const t=$(id);t.hasPreviousPage=page>1;t.hasNextPage=page*size<total;
}
function pagination(id,previous,next){
  $(id).addEventListener('previouspage',()=>previous().catch(handleError));
  $(id).addEventListener('nextpage',()=>next().catch(handleError));
}
function thumb(url,alt){
  let safe=null;try{const u=new URL(url);if(u.protocol==='https:'&&(u.hostname==='cdn.shopify.com'||u.hostname==='cdn.shopifycdn.net'||(u.hostname.endsWith('.myshopify.com')&&u.pathname.startsWith('/cdn/shop/'))))safe=u.href}catch{}
  return safe?element('s-thumbnail',null,{src:safe,alt:alt||'',size:'small',loading:'lazy'}):element('s-thumbnail',null,{alt:'No preview',size:'small'});
}
function recordLink(id,kind){
  const m=String(id||'').match(/^gid:\/\/shopify\/(Product|Collection)\/(\d+)$/);
  if(!m||!['product','collection'].includes(kind))return null;
  return element('s-link','Open in Shopify',{href:'shopify://admin/'+(m[1]==='Product'?'products/':'collections/')+m[2],target:'_top'});
}
async function refreshMe(){
  me=await request('me');
  for(const id of ['home-shop','destination','config-destination','settings-shop'])text(id,me.shop);
  const current=value('source-shop');
  options('source-shop',[['Select a source store',''],...me.sources.map(s=>[s,s])],me.sources.includes(current)?current:'');
  visible('no-connected',!me.sources.length);
  visible('destination-switch',!!me.destinations?.length);
  options('destination-select',[[me.shop+' (current)',me.shop],...(me.destinations||[]).map(s=>[s,s])],me.shop);
}
async function loadPresets(){
  presets=(await request('presets')).presets||[];
  options('presets',[['Select a preset',''],...presets.map(p=>[p.name,p.name])],value('presets'));
  const target=$('settings-presets');
  target.replaceChildren(...(presets.length?presets.map(p=>stack([strong(p.name),sub((p.rules?.fields||[]).length+' product fields · '+titleCase(p.rules?.mode||'skip'))])):[sub('No saved presets yet.')]));
}
async function loadJobs(){jobs=(await request('jobs')).jobs||[]}
function jobRow(j){
  return [stack([strong(kindLabels[j.kind]||j.kind),sub(j.id.slice(0,8))],{gap:'small-200'}),badge(j.status),date(j.updated),button('Open',()=>openJob(j.id))];
}
async function home(){
  show('home-panel');$('home-activity').replaceChildren(element('s-spinner',null,{accessibilityLabel:'Loading recent activity'}));
  try{
    await loadJobs();renderSetup();void renderDashboard().catch(e=>{$('dashboard-metrics').replaceChildren(element('s-banner',errorMessage(e),{tone:'warning'}));$('dashboard-attention').replaceChildren(sub('Activity could not be loaded.'))});
    const list=$('home-activity');list.replaceChildren();
    if(!jobs.length){list.append(stack([element('s-heading','No imports yet'),paragraph('Your scans, previews and imports will appear here.'),button('New import',()=>go('/imports'))],{alignItems:'center',gap:'base'}));return}
    jobs.slice(0,5).forEach((j,i)=>{if(i)list.append(element('s-divider'));list.append(stack([stack([strong(kindLabels[j.kind]||j.kind),sub(date(j.updated))],{gap:'small-200'}),badge(j.status),button('Open',()=>openJob(j.id))],{direction:'inline',alignItems:'center',justifyContent:'space-between',gap:'base'}))});
  }catch(e){$('home-activity').replaceChildren(element('s-banner',errorMessage(e),{tone:'warning'}))}
}
function routeForPanel(id){return id==='home-panel'?'/':id==='history-panel'?'/history':id==='schedule-panel'?'/schedules':id==='settings-panel'?'/settings':'/imports'}
function setRoute(path){const href=contextUrl(path);if(location.pathname+location.search!==href)history.pushState(null,'',href)}
async function go(path){const routePath=new URL(path,location.origin).pathname;if(!Object.hasOwn(routes,routePath))return;if(!await allowLeave())return;setRoute(path);await route(routePath)}
async function route(path){
  runToken++;activeJob=null;
  if(!started)return;
  if(path==='/')return home();
  if(path==='/history'){show('history-panel');historyPage=1;return renderHistory(true)}
  if(path==='/schedules')return renderSchedules();
  if(path==='/settings'||path==='/connections'){show('settings-panel');$('settings-panel').setAttribute('heading',path==='/connections'?'Connected stores':'Settings');await refreshMe();renderConnections();await loadPresets();void renderAccount().catch(handleError);return}
  const q=new URLSearchParams(location.search);
  if(path==='/catalogs'||path==='/media'){const id=q.get('scan');if(id){await openCatalog(id,path==='/media'?'assets':q.get('tab')||'products',q);return}return renderCatalogs(path==='/media')}
  if(path==='/operations'){if(q.get('job'))return poll(q.get('job'));show('history-panel');return renderHistory(true)}
  show('source-panel');sourceMode();
}
function sourceMode(){
  const mode=value('source-mode'),connected=mode==='connected',woo=mode==='woocommerce',file=['csv','backup'].includes(mode);
  visible('public-source',!connected&&!woo&&!file);visible('connected-source',connected);visible('source-limits',!connected&&!woo&&!file);visible('woo-source',woo);visible('file-source',file);visible('csv-label-box',mode==='csv');visible('csv-template',mode==='csv');$('catalog-file').setAttribute('accept',mode==='backup'?'.json':'.csv');
  if(!woo){$('woo-key').value='';$('woo-secret').value=''}
  $('scan-metafields').disabled=!connected;if(!connected)$('scan-metafields').checked=false;
}
function openModal(id){$(id).showOverlay()}
function closeModal(id){$(id).hideOverlay()}
function confirm(title,message,label,handler,critical=false){
  if(jobBusy)return;confirmAction=handler;$('confirm-dialog').setAttribute('heading',title);text('confirm-text',message);text('execute',label);
  $('execute').setAttribute('tone',critical?'critical':'auto');openModal('confirm-dialog');
}
async function scanSource(){
  if(scanBusy)return;
  banner('source-notice');const mode=value('source-mode'),connected=mode==='connected',woo=mode==='woocommerce';
  if(['csv','backup'].includes(mode)){scanBusy=true;try{await scanUploaded(mode)}catch(e){banner('source-notice',errorMessage(e),'critical')}finally{scanBusy=false}return}
  const url=value(woo?'woo-url':'source').trim(),sourceShop=value('source-shop');
  if(connected&&!sourceShop){banner('source-notice','Select an authorized source store.','critical');return}
  if(!connected){try{const u=new URL(url);if(u.protocol!=='https:')throw Error('HTTPS required')}catch{banner('source-notice','Enter a valid HTTPS source store URL.','critical');return}}
  scanBusy=true;try{
    const data=await request('scan',woo?{platform:'woocommerce',url,consumerKey:value('woo-key'),consumerSecret:value('woo-secret'),media:checked('media')}:{url,sourceShop:connected?sourceShop:undefined,media:checked('media'),metafields:connected&&checked('scan-metafields')});
    scanId=data.id;await poll(data.id);
  }finally{scanBusy=false;if(woo){$('woo-key').value='';$('woo-secret').value=''}}
}
async function poll(id){
  setRoute('/operations?job='+encodeURIComponent(id));const current=++runToken;activeJob=id;show('wait-panel');visible('progress-box',false);
  while(current===runToken){
    let job;
    try{job=await request('jobs/'+id)}catch(e){if(current===runToken){activeJob=null;await go('/history');throw e}return}
    if(current!==runToken)return;
    if(!activeStatuses.has(job.status)){activeJob=null;await displayJob(job);return}
    text('wait-title',job.kind==='woo_history_preview'?'Scanning WooCommerce additional data':job.kind==='woo_history_import'?'Migrating historical records':job.kind==='scan'?'Scanning the source catalog':job.kind.includes('preview')?'Preparing your import preview':job.kind==='rollback'?'Restoring selected changes':'Importing selected records');
    setBadge('wait-status',job.status);
    text('wait-detail',job.kind.startsWith('woo_history_')?amount(Object.values(job.result?.counts||{}).reduce((a,b)=>a+b,0))+' records tracked.':job.completed!=null?amount(job.completed)+' records checkpointed.':'The job is '+(statusLabels[job.status]||job.status).toLowerCase()+'.');
    $('cancel').disabled=!['queued','running'].includes(job.status);renderJobProgress(job.progress);
    await new Promise(r=>setTimeout(r,1500));
  }
}
async function openJob(id){if(await allowLeave())await poll(id)}
async function displayJob(job){
  if(job.kind.startsWith('woo_history_')){renderWooHistory(job);return}
  if(job.status==='complete'&&job.kind==='scan'){await startSelection(job);return}
  if(job.status==='complete'&&job.kind.includes('preview')){renderPreview(job);return}
  if(job.kind==='import'||job.kind==='rollback'||job.status!=='complete'){renderResult(job);return}
}
function filterOptions(data){
  const v=value('vendor-filter'),t=value('type-filter');
  options('vendor-filter',[['All brands','__storeclone_all__'],...(data.brands||[]).map(x=>[x,x])],v||'__storeclone_all__');
  options('type-filter',[['All types','__storeclone_all__'],...(data.productTypes||[]).map(x=>[x,x])],t||'__storeclone_all__');
}
function productSelected(p){return !p.incomplete&&(selectedAll?!excluded.has(p.id):selected.has(p.id))}
function setProduct(p,on){if(p.incomplete)return;if(selectedAll){if(on)excluded.delete(p.id);else excluded.add(p.id)}else if(on)selected.add(p.id);else selected.delete(p.id);markDraftDirty()}
function selectedProducts(){return selectedAll?Math.max(0,(scan?.eligibleProducts??scan?.counts?.products??0)-excluded.size):selected.size}
function selectionCount(){
  text('selection-count',amount(selectedProducts())+' products selected'+(selectedAll?' across catalog':''));
  text('product-count',amount(scan?.totalFiltered)+' matching');
}
function renderProducts(){
  table('products',(scan?.products||[]).map(p=>{
    const check=checkbox('',productSelected(p),{accessibilityLabel:'Select '+p.title,disabled:!!p.incomplete});
    check.addEventListener('change',()=>{setProduct(p,check.checked);selectionCount()});
    const name=stack([button(p.title,()=>openResource('product',p.id),{variant:'tertiary',accessibilityLabel:'View product '+p.title}),sub(p.handle),...(p.incomplete?[element('s-badge','Incomplete',{tone:'warning'}),sub(p.incompleteReason||'')]:p.inventoryUnsupported?[sub(p.inventoryUnsupported)]:[])],{gap:'small-200',class:'resource-name'});
    return [stack([check,thumb(p.thumbnail,p.title),name],{direction:'inline',alignItems:'center',gap:'small'}),p.vendor||'—',p.productType||'—',p.variants,p.images];
  }));
  selectionCount();paginate('product-table',productPage,scan?.totalFiltered||0,50);visible('product-empty',!(scan?.products||[]).length);
}
async function renderScan(page=productPage){
  if(!scanId)return;
  const requestId=++productRequest;
  $('product-table').loading=true;
  const params=new URLSearchParams({page:String(page),q:value('search'),vendor:value('vendor-filter'),type:value('type-filter'),compact:'1'});saveCatalogView(page);
  try{
    const next=await request('jobs/'+scanId+'?'+params);
    if(requestId!==productRequest||next.id!==scanId)return;
    if(next.status!=='complete')throw Error('Source scan is not available.');
    const maxPage=Math.max(1,Math.ceil((next.totalFiltered||0)/50));if(page>maxPage)return renderScan(maxPage);
    scan={...scan,...next};productPage=next.page||page;renderProducts();
  }finally{if(requestId===productRequest)$('product-table').loading=false}
}
function selectedResources(key){return [...(resourceState[key]?.selected||[])]}
function resourceCount(key){const s=resourceState[key];if(s)text('resource-count-'+key,amount(s.selected.size)+' selected')}
function renderResource(def){
  const s=resourceState[def.key];if(!s)return;
  const query=s.query.toLowerCase(),filtered=s.items.filter(x=>[def.label(x),def.detail(x)].join(' ').toLowerCase().includes(query));
  const size=25;s.page=Math.min(s.page,Math.max(1,Math.ceil(filtered.length/size)));
  table('resource-body-'+def.key,filtered.slice((s.page-1)*size,s.page*size).map(x=>{
    const c=checkbox('',s.selected.has(x.id),{accessibilityLabel:'Select '+def.label(x)});
    c.addEventListener('change',()=>{if(c.checked)s.selected.add(x.id);else s.selected.delete(x.id);resourceCount(def.key);markDraftDirty()});
    const name=stack([strong(def.label(x)),sub(def.key==='assets'?(x.device||'Image'):def.detail(x))],{gap:'small-200',class:'resource-name'});
    const title=stack([c,...(def.key==='assets'?[thumb(x.url,def.label(x))]:[]),name],{direction:'inline',alignItems:'center',gap:'small'});
    return [title,def.key==='assets'?(def.detail(x)||'Homepage image'):def.key==='collections'?x.handle:(x.handle||'Menu'),button('View details',()=>showResource(def,x))];
  }));
  paginate('resource-table-'+def.key,s.page,filtered.length,size);resourceCount(def.key);
  const empty=$('resource-empty-'+def.key);empty.hidden=!!filtered.length;
}
async function showResource(def,x){
  if(def.key==='collections')return openResource('collection',x.id);
  const children=[strong(def.label(x)),paragraph(def.detail(x)||'')];
  if(def.key==='assets'){
    const m={...x,...(assetRules[x.id]||{})};children.push(thumb(x.url,def.label(x)),sub(x.url),paragraph('Source link: '+(m.link||'Not specified')),button('Edit banner metadata',async()=>{closeModal('detail-modal');editAsset(m)}));
  }else if(def.key==='menus'){
    const flatten=(items,depth=0)=>(items||[]).flatMap(i=>['· '.repeat(depth)+i.title+' — '+(i.url||'Resource link'),...flatten(i.items,depth+1)]);
    children.push(...flatten(x.items).slice(0,100).map(paragraph));
  }else children.push(paragraph('Collection handle: '+x.handle));
  details(def.title,children);
}
function setupResources(data){
  const root=$('resource-sections');root.replaceChildren();resourceState={};
  for(const def of resourceDefinitions){
    const items=data[def.key]||[];
    resourceState[def.key]={items,selected:new Set(def.defaultSelected?items.map(x=>x.id):[]),page:1,query:''};
    const section=element('s-section',null,{id:'resource-section-'+def.key,heading:def.title,padding:'none'});
    const t=element('s-table',null,{id:'resource-table-'+def.key,paginate:true});
    const search=element('s-search-field',null,{label:'Search '+def.title.toLowerCase(),placeholder:'Search '+def.title.toLowerCase()});
    search.addEventListener('input',()=>{const s=resourceState[def.key];s.query=String(search.value||'');s.page=1;renderResource(def)});
    const counter=element('s-text',null,{id:'resource-count-'+def.key,type:'strong'});
    const select=button('Select all',async()=>{const s=resourceState[def.key];s.selected=new Set(s.items.map(x=>x.id));renderResource(def);markDraftDirty()});
    const clear=button('Clear',async()=>{resourceState[def.key].selected.clear();renderResource(def);markDraftDirty()});
    const filters=element('s-box',null,{padding:'base'});
    filters.append(stack([paragraph(def.description),search,stack([counter,stack([select,clear,...(def.key==='assets'?[button('Grid view',async()=>{mediaMode='grid';showCatalogTab('assets')})]:[])],{direction:'inline'})],{direction:'inline',alignItems:'center',justifyContent:'space-between'})],{gap:'base'}));
    const header=element('s-table-header-row');header.append(element('s-table-header',def.title,{listSlot:'primary'}),element('s-table-header','Details',{listSlot:'secondary'}),element('s-table-header','Action'));
    t.append(header,element('s-table-body',null,{id:'resource-body-'+def.key}));
    section.append(filters,t,element('s-box',paragraph('No matching records.'),{id:'resource-empty-'+def.key,padding:'base',hidden:true}));root.append(section);
    pagination('resource-table-'+def.key,async()=>{resourceState[def.key].page=Math.max(1,resourceState[def.key].page-1);renderResource(def)},async()=>{resourceState[def.key].page++;renderResource(def)});
    renderResource(def);
  }
}
function resetRules(){
  recordRules={};assetRules={};bulkRules=[];maps=Object.fromEntries(Object.keys(mappingNames).map(k=>[k,{}]));
  for(const key of Object.keys(fieldNames))$('f-'+key).checked=!['inventory','cost','metafields'].includes(key);
  for(const key of Object.keys(variantNames))$('vf-'+key).checked=key!=='shipping';
  $('woo-demo').checked=false;$('mode').value='skip';$('image-mode').value='preserve';$('price').value='0';$('fx').value='1';$('sku').value='';$('automated-collections').checked=false;$('title-field').checked=false;$('rights').checked=false;$('currency').checked=false;$('presets').value='';$('preset-name').value='';
  updateRuleAvailability();
}
async function startSelection(job,{restore=true,tab='products',writeRoute=true}={}){
  restoring=true;draftDirty=false;draftRevision=0;draftBaseline=null;recordRules={};assetRules={};
  scanId=job.id;scan=job;selectedAll=true;selected.clear();excluded.clear();productPage=1;groupPage=1;mediaPage=1;mediaMode='grid';catalogTab='products';
  $('search').value='';$('vendor-filter').value='__storeclone_all__';$('type-filter').value='__storeclone_all__';
  show('selection-panel');filterOptions(job);setupResources(job);resetRules();restoreCatalogView(job);
  text('scan-source',job.sourceLabel||job.source);
  stats('stats',[['Products',job.counts.products],['Variants',job.counts.variants],['Images',job.counts.images],['Collections',job.counts.collections],['Brands',job.counts.brands],['Product types',job.counts.types],['Storefront images',job.counts.assets],['Menus',job.counts.menus]]);
  visible('scan-warnings',!!job.warnings?.length);text('scan-warning-text',amount(job.warnings?.length)+' scan notes. Review what was discovered and what may be unavailable.');
  try{await renderScan(productPage);if(restore){const {draft}=await request('drafts?scanId='+encodeURIComponent(scanId));if(draft){draftRevision=draft.revision;applyDraftRules(draft.rules);banner('draft-notice','Saved draft restored. Reconfirm permission and currency before reviewing.','info')}else banner('draft-notice');}draftBaseline=cloneRules();showCatalogTab(tab,writeRoute);renderProducts();refreshResources();}finally{restoring=false;draftDirty=false;updateSaveBar()}
}
function updateRuleAvailability(){
  const fileSource=['csv','backup'].includes(scan?.platform);const authorized=!fileSource&&(!!scan?.sourceShop||scan?.platform==='woocommerce');
  visible('woo-demo',scan?.platform==='woocommerce');
  $('f-inventory').disabled=!authorized||!checked('f-variants');
  $('f-cost').disabled=!authorized||!checked('f-variants');
  $('f-metafields').disabled=fileSource||!scan?.metadataScanned;
  for(const k of ['inventory','cost','metafields'])if($('f-'+k).disabled)$('f-'+k).checked=false;
  visible('metadata-warning',!scan?.metadataScanned);
  const variants=checked('f-variants');for(const k of Object.keys(variantNames))$('vf-'+k).disabled=!variants;
  for(const id of ['price','fx','sku'])$(id).disabled=!variants;
  $('image-mode').disabled=!checked('f-images');
  visible('overwrite-warning',value('mode')==='overwrite');
  $('title-field').disabled=!['merge','overwrite'].includes(value('mode'));
  if($('title-field').disabled)$('title-field').checked=false;
}
function showConfig(){
  if(!scanId){show('source-panel');return}
  if(!selectedProducts()&&!resourceDefinitions.some(d=>selectedResources(d.key).length)){toast('Select at least one product, collection, image or menu.',true);return}
  show('config-panel');setRoute(catalogPath('config'));banner('config-notice');updateRuleAvailability();renderMappings();renderBulkRules();$('readiness-summary').replaceChildren();
  const summary=$('selection-summary');summary.replaceChildren(...[['Products',selectedProducts()],...resourceDefinitions.map(d=>[d.title,selectedResources(d.key).length])].map(([k,v])=>stack([sub(k),strong(amount(v))],{direction:'inline',justifyContent:'space-between'})),element('s-divider'),sub('Source currency: '+(scan?.currency||'Not exposed')),sub('Destination currency: '+(me?.currency||'Unknown')));
}
function sourcesFor(key){
  if(key==='vendorMap')return (scan?.brands||[]).map(s=>[s,s]);
  if(key==='typeMap')return (scan?.productTypes||[]).map(s=>[s,s]);
  if(key==='categoryMap')return (scan?.categories||[]).map(c=>[c.name===c.id?c.name:c.name+' ('+c.id+')',c.id]);
  if(key==='collectionMap')return (scan?.collections||[]).map(c=>[c.title+' ('+c.handle+')',c.handle]);
  return (scan?.locations||[]).map(l=>[l.name+' ('+l.id+')',l.id]);
}
function renderMappings(){
  const root=$('mapping-list');root.replaceChildren(...Object.entries(mappingNames).map(([key,label])=>{
    const box=element('s-box',null,{padding:'base',borderWidth:'small',borderRadius:'base'});
    box.append(stack([stack([strong(label),sub(Object.keys(maps[key]||{}).length+' mapped · '+sourcesFor(key).length+' source values')],{gap:'small-200'}),button('Edit',()=>editMapping(key),{accessibilityLabel:'Edit '+label+' mapping'})],{direction:'inline',justifyContent:'space-between',alignItems:'center'}));
    return box;
  }));
}
function mappingRow(source='',destination=''){
  const key=mappingKey,row=element('div',null,{class:'mapping-row'});
  const choices=sourcesFor(key),optionsList=[['Select source value',''],...choices];
  if(source&&!choices.some(([,v])=>v===source))optionsList.push([source,source]);
  let from;
  if(choices.length||key==='locationMap'||key==='collectionMap'){from=element('s-select',null,{label:'Source',class:'map-source'});options(from,optionsList,source)}
  else{from=element('s-text-field',null,{label:'Source value',class:'map-source'});from.value=source}
  let to;
  if(key==='locationMap'){
    to=element('s-select',null,{label:'Destination location',class:'map-destination'});
    const locations=(me?.locations||[]).map(l=>[l.name+' ('+l.id+')',l.id]);
    if(destination&&!locations.some(([,v])=>v===destination))locations.push([destination+' (not in available locations)',destination]);
    options(to,[['Select destination',''],...locations],destination);
  }else{
    to=element('s-text-field',null,{label:key==='categoryMap'?'Destination taxonomy GID':key==='collectionMap'?'Destination handle (blank to skip)':'Destination value',class:'map-destination'});
    to.value=destination;
  }
  const remove=button('Remove',async()=>row.remove(),{tone:'critical',accessibilityLabel:'Remove mapping row'});
  row.append(from,to,remove);if(key==='collectionMap'&&window.shopify?.resourcePicker){row.append(button('Choose in Shopify',async()=>{const picked=await window.shopify.resourcePicker({type:'collection',action:'select',multiple:false});if(picked?.[0]?.handle)to.value=picked[0].handle}))}$('mapping-rows').append(row);
}
function editMapping(key){
  mappingKey=key;$('mapping-modal').setAttribute('heading','Map '+mappingNames[key].toLowerCase());text('mapping-help',mappingHelp[key]);banner('mapping-error');
  $('mapping-rows').replaceChildren();
  const entries=Object.entries(maps[key]||{});for(const [a,b] of entries)mappingRow(a,b);
  if(!entries.length)mappingRow();
  openModal('mapping-modal');
}
function saveMapping(){
  const entries=[],seen=new Set();
  for(const row of $('mapping-rows').querySelectorAll('.mapping-row')){
    const source=String(row.querySelector('.map-source').value||'').trim(),destination=String(row.querySelector('.map-destination').value||'').trim();
    if(!source){if(!destination)continue;throw Error('Choose a source value for each mapping.')}
    if(seen.has(source))throw Error('A source value can only be mapped once.');
    if(mappingKey!=='collectionMap'&&!destination)throw Error('Choose a destination value.');
    if(mappingKey==='locationMap'&&!me.locations.some(x=>x.id===destination))throw Error('Choose an available destination location.');
    if(mappingKey==='categoryMap'&&!/^gid:\/\/shopify\/TaxonomyCategory\/[a-z0-9-]+$/i.test(destination))throw Error('Enter a valid Shopify TaxonomyCategory GID.');
    if(mappingKey==='collectionMap'&&destination&&!/^[a-z0-9][a-z0-9-]{0,254}$/.test(destination))throw Error('Use a valid lowercase collection handle.');
    seen.add(source);entries.push([source,destination]);
  }
  maps[mappingKey]=Object.fromEntries(entries);closeModal('mapping-modal');renderMappings();markDraftDirty();
}
function rules(){
  const fields=Object.keys(fieldNames).filter(k=>checked('f-'+k)&&!$('f-'+k).disabled);
  const pricePct=Number(value('price')),fxRate=Number(value('fx'));
  if(!Number.isFinite(pricePct)||pricePct< -100||pricePct>10000)throw Error('Price adjustment must be between −100 and 10,000%.');
  if(!Number.isFinite(fxRate)||fxRate<=0||fxRate>1000000)throw Error('Enter a valid positive currency multiplier.');
  const variantFields=Object.keys(variantNames).filter(k=>checked('vf-'+k)&&!$('vf-'+k).disabled);
  const individual=Object.fromEntries(Object.entries(recordRules).map(([id,r])=>[id,{...r,...(r.fields?{fields:r.fields.filter(f=>fields.includes(f))}:{}),...(r.variantFields?{variantFields:r.variantFields.filter(f=>variantFields.includes(f))}:{})}]));
  return {fields,mode:value('mode'),pricePct,fxRate,recordRules:individual,assetRules,bulkRules,variantFields,automatedCollections:checked('automated-collections'),skuPrefix:value('sku'),title:checked('title-field'),rights:checked('rights'),currencyConfirmed:checked('currency'),products:selectedAll?'all':[...selected],excludedProducts:[...excluded],collections:selectedResources('collections'),assets:selectedResources('assets'),menus:selectedResources('menus'),imageMode:value('image-mode'),...maps};
}
async function buildPreview(){
  if(previewBusy)return;banner('config-notice');
  try{
    const config=rules();
    if(!config.rights)throw Error('Confirm that you have permission to reuse the selected data.');
    if((config.fields.includes('variants')||config.fields.includes('cost'))&&!config.currencyConfirmed)throw Error('Confirm the source and destination currencies before importing prices or costs.');
    previewBusy=true;if(draftDirty||!draftRevision)await saveCurrentDraft(true);const data=await request('preview',{scanId,rules:config,demo:scan?.platform==='woocommerce'&&checked('woo-demo')});await poll(data.id);
  }catch(e){banner('config-notice',errorMessage(e),'critical')}finally{previewBusy=false}
}
function loadPreset(){
  const p=presets.find(x=>x.name===value('presets'));if(!p)return;const r=p.rules||{};
  for(const k of Object.keys(fieldNames))$('f-'+k).checked=r.fields?.includes(k)||false;
  for(const k of Object.keys(variantNames))$('vf-'+k).checked=(r.variantFields||['price','compareAtPrice','sku','barcode']).includes(k);
  $('mode').value=r.mode||'skip';$('price').value=String(r.pricePct??0);$('fx').value=String(r.fxRate??1);$('sku').value=r.skuPrefix||'';$('automated-collections').checked=!!r.automatedCollections;$('image-mode').value=r.imageMode||'preserve';$('title-field').checked=!!r.title;
  for(const key of Object.keys(mappingNames))maps[key]=r[key]&&typeof r[key]==='object'?{...r[key]}:{};bulkRules=structuredClone(r.bulkRules||[]);renderBulkRules();
  $('rights').checked=false;$('currency').checked=false;updateRuleAvailability();renderMappings();markDraftDirty();toast('Preset loaded. Review the rules before continuing.');
}
function previewMetrics(counts){
  const grouped={Create:0,Update:0,Merge:0,Skip:0};
  for(const [key,n] of Object.entries(counts||{})){const action=titleCase(key.split(':').at(-1));grouped[action]=(grouped[action]||0)+n}
  return Object.entries(grouped);
}
function changeSummary(o){
  return [...(o.fields||[]).map(titleCase),...(o.variantUpdates?[o.variantUpdates+' variant updates']:[]),...(o.members?[o.members+' memberships']:[]),...(o.metafields?[o.metafields+' metafields']:[]),...(o.appendImages?[o.appendImages+' appended images']:[])].join(', ')||'No selected field changes';
}
function renderPreview(job){
  preview=job;conflictPage=1;show('preview-panel');renderAutomaticNote(job);renderReadiness('preview-health',job.health);visible('preview-health-section',!!job.health);renderSuggestions(job);setRoute('/operations?job='+encodeURIComponent(job.id));renderConflicts();$('review-confirm').disabled=!job.totalOperations||!!job.health?.blocking||!!job.automaticSync;$('review-confirm-bottom').disabled=!job.totalOperations||!!job.health?.blocking||!!job.automaticSync;text('preview-source',job.source);text('preview-destination',me.shop);
  stats('preview-counts',previewMetrics(job.counts));
  text('preview-summary',(job.demo?'Demo · ':'')+amount(job.totalOperations)+' planned operations · '+amount(job.conflicts?.length)+' conflicts excluded · Destination currency '+(job.destinationCurrency||'unknown')+'. New products remain drafts.');
  visible('preview-warning',!!(job.warnings?.length||job.conflicts?.length));
  text('preview-warning-text',amount(job.conflicts?.length)+' conflicts and '+amount(job.warnings?.length)+' notes. Review these before confirming.');
  visible('schedule-create',!!job.sourceShop&&!!job.totalOperations&&!job.automaticSync);visible('automatic-sync',!!me?.autoSyncEnabled&&job.rules?.mode==='merge'&&!job.conflicts?.length&&!job.health?.blocking);$('automatic-sync').checked=false;visible('back',!!job.scanId);
  table('operations',job.operations.map(o=>[stack([strong(o.title),sub((kindLabels[o.kind]||o.kind)+(o.handle?' · '+o.handle:''))],{gap:'small-200'}),badge(o.action),changeSummary(o),button('View changes',()=>showChanges(o))]));
  paginate('preview-table',job.page||1,job.totalOperations||0,100);
}
async function previewPage(page){
  if(!preview)return;const id=preview.id;$('preview-table').loading=true;
  try{const next=await request('jobs/'+id+'?page='+Math.max(1,page));if(preview?.id===id&&next.status==='complete')renderPreview(next)}
  finally{$('preview-table').loading=false}
}
function displayValue(value){
  if(value===null||value===undefined)return '—';
  if(Array.isArray(value))return value.map(displayValue).join(', ')||'—';
  if(typeof value==='object')return Object.entries(value).map(([k,v])=>titleCase(k)+': '+displayValue(v)).join(' · ');
  return String(value);
}
function details(title,children){
  $('detail-modal').setAttribute('heading',title);$('detail-content').replaceChildren(...children);openModal('detail-modal');
}
function detailTable(rows,headings=['Field','Before','After']){
  const t=element('s-table'),header=element('s-table-header-row'),body=element('s-table-body');
  headings.forEach((h,i)=>header.append(element('s-table-header',h,i===0?{listSlot:'primary'}:{})));
  for(const row of rows){const tr=element('s-table-row');row.forEach(v=>tr.append(element('s-table-cell',element('div',displayValue(v),{class:'detail-value'}))));body.append(tr)}
  t.append(header,body);return t;
}
function showChanges(o){
  const children=[stack([strong(o.title),badge(o.action)],{direction:'inline',alignItems:'center',justifyContent:'space-between'}),paragraph(changeSummary(o))];
  if(o.changes){
    const before=o.changes.before||{},after=o.changes.after||{};
    const rows=Object.keys(after).map(k=>[titleCase(k),before[k],after[k]]);
    const previous=new Map((o.changes.beforeVariants||[]).map(v=>[v.id,v]));
    for(const v of o.changes.variants||[])for(const k of Object.keys(v).filter(x=>x!=='id'))rows.push(['Variant '+String(v.id).split('/').at(-1)+' · '+titleCase(k),previous.get(v.id)?.[k],v[k]]);
    for(const q of o.changes.stock||[])rows.push(['Inventory · '+String(q.locationId).split('/').at(-1),q.changeFromQuantity,q.quantity]);
    if(rows.length)children.push(detailTable(rows));
  }
  if(o.targetId){const link=recordLink(o.targetId,o.kind);if(link)children.push(link)}
  if(o.kind==='product'&&o.sourceId&&preview?.scanId&&preview?.rules)children.push(button('Edit product import rules',async()=>{closeModal('detail-modal');editOverride(o)},{variant:'primary'}));
  details('Proposed changes',children);
}
function showNotes(items,title){
  notes=items;notesPage=1;$('notes-modal').setAttribute('heading',title);renderNotes();openModal('notes-modal');
}
function renderNotes(){
  const size=15;const pages=Math.max(1,Math.ceil(notes.length/size));notesPage=Math.min(pages,Math.max(1,notesPage));
  $('notes-content').replaceChildren(...notes.slice((notesPage-1)*size,notesPage*size).map(n=>element('s-box',stack([...(n.title?[strong(n.title)]:[]),paragraph(n.message)],{gap:'small-200'}),{padding:'small',borderWidth:'small',borderRadius:'base'})));
  text('notes-page','Page '+notesPage+' of '+pages);$('notes-prev').disabled=notesPage<=1;$('notes-next').disabled=notesPage>=pages;
}
function confirmImport(){
  if(!preview||!preview.totalOperations||preview.health?.blocking||preview.automaticSync)return;
  const id=preview.id;
  confirm('Confirm import','Apply '+amount(preview.totalOperations)+' reviewed operations to '+me.shop+'? New products will be drafts. Selected existing fields may change. Rollback is limited to supported existing-product fields.','Start import',async()=>{const r=await request('import',{previewId:id,confirm:true});void poll(r.id).catch(handleError)});
}
function renderResult(job){
  report=job;setRoute('/operations?job='+encodeURIComponent(job.id));resultPage=1;rollbackIds.clear();text('rollback','Rollback selected changes');$('result-search').value='';$('result-filter').value='all';show('result-panel');
  text('result-heading',kindLabels[job.kind]||'Import results');setBadge('result-status',job.status);
  const records=job.result?.records||[];
  stats('result-counts',[['Verified',records.filter(r=>r.status==='verified').length],['Submitted',records.filter(r=>r.status==='submitted').length],['Needs review',records.filter(r=>r.status==='review_required').length],['Skipped',records.filter(r=>r.status==='skipped').length]]);
  text('result-summary',amount(records.length)+' reported records. Submitted files or automated collections may still be processing in Shopify. Verified indicates supported destination checks passed.');
  visible('resume-import',!!job.resumable);visible('content-pack',records.some(r=>r.kind==='asset'&&r.fileUrl));visible('theme-editor',records.some(r=>r.kind==='asset'&&r.fileUrl));visible('rollback',job.kind==='import'&&records.some(r=>r.rollback));
  banner('result-error',job.result?.error||'','warning');renderResultRows();
}
function renderResultRows(){
  const records=report?.result?.records||[],q=value('result-search').toLowerCase(),status=value('result-filter');
  const filtered=records.filter(r=>(!status||r.status===status)&&[r.title,r.id,r.sourceId,r.error].some(v=>String(v||'').toLowerCase().includes(q)));
  resultPage=Math.min(resultPage,Math.max(1,Math.ceil(filtered.length/50)));
  table('results',filtered.slice((resultPage-1)*50,resultPage*50).map(r=>{
    const title=stack([strong(r.title||'Unnamed record'),sub(String(r.id||r.sourceId||'—'))],{gap:'small-200',class:'resource-name'});
    const check=checkbox('',rollbackIds.has(r.id),{accessibilityLabel:'Select '+r.title+' for rollback',disabled:!r.rollback});
    check.addEventListener('change',()=>{if(check.checked)rollbackIds.add(r.id);else rollbackIds.delete(r.id);text('rollback','Rollback '+amount(rollbackIds.size)+' selected');});
    return [stack([...(r.rollback?[check]:[]),title],{direction:'inline',gap:'small',alignItems:'center'}),badge(r.status),kindLabels[r.kind]||r.kind,button('View details',()=>showResultRecord(r))];
  }));
  paginate('result-table',resultPage,filtered.length,50);visible('result-empty',!filtered.length);
}
function showResultRecord(r){
  const children=[stack([strong(r.title),badge(r.status)],{direction:'inline',justifyContent:'space-between',alignItems:'center'})];
  if(r.error)children.push(element('s-banner',r.error,{tone:'warning'}));
  children.push(detailTable([['Record type',kindLabels[r.kind]||r.kind],['Action',r.action],['Destination ID',r.id],['Verification',r.verification],['Media',r.media||r.fileStatus],['Metafields',r.metafields],['Rollback',r.rollback?'Available for supported fields':'Not available'],['Skipped links',r.skippedLinks]],['Field','Value']));
  const link=recordLink(r.id,r.kind);if(link)children.push(link);details('Import record',children);
}
function download(name,data){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=element('a',null,{href:url,download:name});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function renderHistory(refresh=false){
  if(refresh){$('history-table').loading=true;try{await loadJobs()}finally{$('history-table').loading=false}}
  const q=value('history-search').toLowerCase(),status=value('history-filter');
  const filtered=jobs.filter(j=>(!status||j.status===status)&&[j.id,j.kind,kindLabels[j.kind]].some(v=>String(v||'').toLowerCase().includes(q)));
  historyPage=Math.min(historyPage,Math.max(1,Math.ceil(filtered.length/25)));
  table('history-rows',filtered.slice((historyPage-1)*25,historyPage*25).map(jobRow));
  paginate('history-table',historyPage,filtered.length,25);visible('history-empty',!filtered.length);
}
async function renderSchedules(){
  show('schedule-panel');$('schedule-table').loading=true;
  try{
    const {schedules}=await request('schedules');
    table('schedule-list',schedules.map(s=>[
      stack([strong(s.name),sub(s.source+' · Every '+s.interval_minutes+' minutes'),sub(s.automatic?'Automatic matched-product updates':'Preview only')],{gap:'small-200'}),
      badge(s.enabled?'enabled':'paused'),s.enabled?date(s.next_at):'—',
      stack([button(s.enabled?'Pause':'Enable',async()=>{const change=async()=>{await request('schedules/state',{id:s.id,enabled:!s.enabled,confirmAutomatic:!!s.automatic&&!s.enabled});await renderSchedules();toast(s.enabled?'Schedule paused':'Schedule enabled')};if(s.automatic&&!s.enabled){confirm('Enable automatic synchronization','Resume recurring updates to reviewed matching products. Conflicts pause the schedule.','Enable synchronization',change)}else await change()}),
        button(s.automatic?'Run synchronization':'Run preview',async()=>{const run=async()=>{await request('schedules/run',{id:s.id,confirmAutomatic:!!s.automatic});await renderSchedules();toast('Run requested')};if(s.automatic)confirm('Run automatic synchronization','Prepare a fresh preview and apply only safe, reviewed matching product updates.','Run synchronization',run);else await run()},{disabled:!s.enabled}),
        ...(s.last_job?[button('Latest run',()=>openJob(s.last_job))]:[])],{direction:'inline',gap:'small-200'})
    ]));visible('schedule-empty',!schedules.length);
  }finally{$('schedule-table').loading=false}
}
function renderConnections(){
  const rows=[...new Set([...(me.sources||[]),...(me.destinations||[])])];
  const root=$('connected-stores');root.replaceChildren();
  if(!rows.length){root.append(sub('No connected stores yet.'));return}
  for(const shop of rows){
    const isSource=me.sources.includes(shop),isDest=me.destinations?.includes(shop);
    const box=element('s-box',null,{padding:'base',borderWidth:'small',borderRadius:'base'});
    box.append(stack([stack([strong(shop),sub([isSource?'Source':null,isDest?'Destination':null].filter(Boolean).join(' and '))],{gap:'small-200'}),button('Revoke',async()=>confirm('Revoke store connection','Remove authorization between '+me.shop+' and '+shop+'? Associated schedules will be paused.','Revoke connection',async()=>{await request('link/revoke',{shop});await refreshMe();renderConnections();toast('Connection revoked')},true),{tone:'critical'})],{direction:'inline',justifyContent:'space-between',alignItems:'center'}));root.append(box);
  }
}
function initActions(){
  for(const [k,label] of Object.entries(fieldNames))$('fields').append(checkbox(label,!['inventory','cost','metafields'].includes(k),{id:'f-'+k}));
  for(const [k,label] of Object.entries(variantNames))$('variant-fields').append(checkbox(label,k!=='shipping',{id:'vf-'+k}));
  for(const k of Object.keys(fieldNames))$('f-'+k).addEventListener('change',updateRuleAvailability);
  $('mode').addEventListener('change',updateRuleAvailability);$('source-mode').addEventListener('change',sourceMode);$('presets').addEventListener('change',loadPreset);
  action('reload-app',()=>boot());
  for(const id of ['scan-submit','scan-submit-bottom'])action(id,scanSource);
  action('woo-extra-open',async()=>openWooExtra());
  for(const id of ['woo-extra-preview','woo-extra-preview-bottom'])action(id,previewWooExtra);
  action('woo-extra-confirm',async()=>{if(!checked('woo-extra-notifications'))throw Error('Confirm external automations are disabled.');const previewId=wooHistoryJob.id;confirm('Confirm additional migration','Create approved records. This action is not covered by catalog rollback.','Start migration',async()=>{const r=await request('woo-history/import',{previewId,confirm:true,notificationsDisabled:true});void poll(r.id).catch(handleError)})});
  action('woo-extra-resume',async()=>{const id=wooHistoryJob.id;confirm('Resume migration','Continue remaining records without retrying uncertain writes.','Resume',async()=>{const r=await request('resume',{id,confirm:true});void poll(r.id).catch(handleError)})});
  $('source').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();scanSource().catch(handleError)}});
  for(const id of ['selection-next','selection-next-bottom'])action(id,async()=>showConfig());
  for(const id of ['config-back-bottom','config-back'])$(id).addEventListener('click',e=>{e.preventDefault();show('selection-panel');setRoute(catalogPath());showCatalogTab(catalogTab,false)});
  for(const id of ['selection-source','selection-back'])$(id).addEventListener('click',e=>{e.preventDefault();go('/catalogs').catch(handleError)});
  $('preview-back-link').addEventListener('click',e=>{e.preventDefault();if(preview?.scanId)editPreviewConfiguration().catch(handleError);else go('/history').catch(handleError)});
  action('back',editPreviewConfiguration);
  action('select-all',async()=>{selectedAll=true;selected.clear();excluded.clear();renderProducts();markDraftDirty()});
  action('clear',async()=>{selectedAll=false;selected.clear();excluded.clear();renderProducts();markDraftDirty()});
  action('select-page',async()=>{for(const p of scan?.products||[])setProduct(p,true);renderProducts()});
  let searchTimer;
  $('search').addEventListener('input',()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>renderScan(1).catch(handleError),250)});
  for(const id of ['vendor-filter','type-filter'])$(id).addEventListener('change',()=>renderScan(1).catch(handleError));
  pagination('product-table',()=>renderScan(Math.max(1,productPage-1)),()=>renderScan(productPage+1));
  pagination('preview-table',()=>previewPage((preview?.page||1)-1),()=>previewPage((preview?.page||1)+1));
  pagination('result-table',async()=>{resultPage=Math.max(1,resultPage-1);renderResultRows()},async()=>{resultPage++;renderResultRows()});
  pagination('history-table',async()=>{historyPage=Math.max(1,historyPage-1);await renderHistory()},async()=>{historyPage++;await renderHistory()});
  for(const id of ['history-search','history-filter'])$(id).addEventListener(id.endsWith('search')?'input':'change',()=>{historyPage=1;renderHistory().catch(handleError)});
  for(const id of ['result-search','result-filter'])$(id).addEventListener(id.endsWith('search')?'input':'change',()=>{resultPage=1;renderResultRows()});
  for(const id of ['build-preview','build-preview-bottom'])action(id,buildPreview);
  action('save-preset',async()=>{const name=value('preset-name').trim();if(!name)throw Error('Enter a preset name.');await request('presets',{name,rules:rules()});await loadPresets();toast('Preset saved')});
  action('add-mapping',async()=>mappingRow());$('save-mapping').addEventListener('click',()=>{try{saveMapping()}catch(e){banner('mapping-error',errorMessage(e),'critical')}});
  for(const id of ['review-confirm','review-confirm-bottom'])action(id,async()=>confirmImport());
  action('execute',async()=>{if(!confirmAction||jobBusy)return;const fn=confirmAction;confirmAction=null;closeModal('confirm-dialog');jobBusy=true;try{await fn()}finally{jobBusy=false}});
  $('confirm-dialog').addEventListener('hide',()=>{confirmAction=null});
  action('cancel',async()=>{if(!activeJob)return;const id=activeJob;confirm('Stop job safely','The current record may finish. The remaining operations will stop at a safe checkpoint.','Stop job',async()=>{const r=await request('cancel',{id});toast(r.cancelled?'Stop requested':'Job is no longer stoppable')},true)});
  action('refresh-history',()=>renderHistory(true));action('restart',()=>go('/imports'));
  action('scan-warning-open',async()=>showNotes((scan?.warnings||[]).map(message=>({message})),'Source scan notes'));
  action('preview-warning-open',async()=>showNotes([...(preview?.conflicts||[]).map(c=>({title:c.title,message:c.reason})),...(preview?.warnings||[]).map(message=>({message}))],'Conflicts and import notes'));
  action('notes-prev',async()=>{notesPage--;renderNotes()});action('notes-next',async()=>{notesPage++;renderNotes()});
  action('download',async()=>{if(report)download('storeclone-'+report.id+'.json',report)});
  action('content-pack',async()=>{if(!report)return;const records=report.result?.records||[];download('storeclone-content-'+report.id+'.json',{version:1,destination:me.shop,instructions:'Use the StoreClone slider app block in an unpublished theme. Select the imported files and verify destination links before publishing.',assets:records.filter(r=>r.kind==='asset'&&r.fileUrl).map(r=>({fileId:r.id,url:r.fileUrl,...r.assetMetadata})),menus:records.filter(r=>r.kind==='menu')})});
  action('rollback',async()=>{const ids=[...rollbackIds];if(!ids.length)throw Error('Select supported records to roll back.');const importId=report.id;confirm('Rollback selected changes','Restore previous supported values for '+amount(ids.length)+' products? Changes made after import will be protected.','Rollback changes',async()=>{const r=await request('rollback',{importId,recordIds:ids,confirm:true});void poll(r.id).catch(handleError)},true)});
  action('resume-import',async()=>{const id=report.id;confirm('Continue interrupted import','Continue remaining operations. Uncertain records will be excluded and marked for review.','Continue import',async()=>{const r=await request('resume',{id,confirm:true});void poll(r.id).catch(handleError)})});
  action('create-schedule',async()=>{const name=value('schedule-name').trim(),intervalMinutes=Number(value('schedule-interval')),id=preview?.id,automatic=!!me?.autoSyncEnabled&&checked('automatic-sync');if(!name||!Number.isInteger(intervalMinutes)||intervalMinutes<60||intervalMinutes>10080)throw Error('Enter a schedule name and interval between 60 and 10,080 minutes.');confirm(automatic?'Enable automatic synchronization':'Schedule recurring previews',automatic?'StoreClone will automatically update selected price, compare-at price, cost and stock fields for previously reviewed matching products. New products and changed matches require manual review. Pause this schedule to stop future writes.':'StoreClone will scan the authorized source and prepare recurring previews. Each import still requires explicit confirmation.','Enable schedule',async()=>{await request('schedules/create',{previewId:id,name,intervalMinutes,confirm:true,automatic,automaticConfirm:automatic});toast('Schedule enabled');await go('/schedules')})});
  action('switch-store',async()=>{const s=value('destination-select');if(s===me.shop)return;if(!me.destinations?.includes(s))throw Error('Destination is not authorized.');window.open('https://'+s+'/admin/apps/'+encodeURIComponent(me.appKey),'_blank','noopener,noreferrer')});
  action('connect-open',async()=>{banner('connect-error');$('link-code').value='';openModal('connect-modal')});
  $('claim').addEventListener('click',async()=>{const b=$('claim');if(b.loading)return;b.loading=true;try{const code=value('link-code').trim();if(!code)throw Error('Enter a pairing code.');await request('link/claim',{code});closeModal('connect-modal');await refreshMe();renderConnections();toast('Source store connected')}catch(e){banner('connect-error',errorMessage(e),'critical')}finally{b.loading=false}});
  action('generate',async()=>{const destination=value('link-destination').trim();if(!destination)throw Error('Enter a destination Shopify domain.');const r=await request('link/create',{destination});text('pair-code',r.code);visible('pair-code-box',true);toast('Pairing code generated')});
  action('copy-code',async()=>{await navigator.clipboard.writeText($('pair-code').textContent);toast('Pairing code copied')});
}
let wooHistoryJob;
const wooEntityNames=['customers','orders','coupons','pages','posts','redirects','reviews','refund_archive'];
function wooEntityControl(k){return 'woo-extra-'+k.replace('_','-')}
function openWooExtra(){
  $('woo-extra-url').value=value('woo-url');visible('woo-protected-options',!!me.wooHistoryEnabled);visible('woo-protected-note',!me.wooHistoryEnabled);
  for(const k of wooEntityNames)$(wooEntityControl(k)).checked=false;
  $('woo-extra-consent').checked=false;$('woo-extra-rights').checked=false;$('woo-extra-demo').checked=true;banner('woo-extra-error');
  show('woo-extra-panel');
}
async function previewWooExtra(){
  banner('woo-extra-error');
  const entities=wooEntityNames.filter(k=>checked(wooEntityControl(k)));
  if(!entities.length)throw Error('Select at least one entity.');
  if(!checked('woo-extra-rights'))throw Error('Confirm source authorization.');
  if(entities.some(k=>['customers','orders','reviews','refund_archive'].includes(k))&&!checked('woo-extra-consent'))throw Error('Confirm protected data authorization.');
  const scopes=[...new Set(entities.flatMap(k=>k==='orders'?['read_orders','write_orders','read_all_orders','read_customers','write_customers']:k==='customers'?['read_customers','write_customers']:k==='coupons'?['read_discounts','write_discounts']:['pages','posts'].includes(k)?['read_content','write_content']:[]))];
  try{
    if(scopes.length){if(!window.shopify?.scopes?.request)throw Error('Optional Shopify scopes are unavailable');await window.shopify.scopes.request(scopes)}
    const response=await request('woo-history/preview',{entities,url:value('woo-extra-url'),consumerKey:value('woo-extra-key'),consumerSecret:value('woo-extra-secret'),demo:checked('woo-extra-demo'),rights:checked('woo-extra-rights'),personalDataConsent:checked('woo-extra-consent'),blogHandle:value('woo-extra-blog'),modifiedAfter:value('woo-extra-modified')||undefined});
    await poll(response.id);
  }catch(e){banner('woo-extra-error',errorMessage(e),'critical');throw e}
  finally{$('woo-extra-key').value='';$('woo-extra-secret').value=''}
}
function renderWooHistory(job){
  wooHistoryJob=job;show('woo-extra-review');
  text('woo-extra-title',job.kind==='woo_history_preview'?'Review additional data':'Additional migration results');
  stats('woo-extra-counts',Object.entries(job.result?.counts||{}).map(([k,v])=>[k.split(':').map(titleCase).join(' · '),v]));
  const reasons=job.result?.reasons||[];$('woo-extra-reasons').replaceChildren(...(reasons.length?reasons.map(r=>element('s-banner',titleCase(r.entity)+' · '+amount(r.n)+' · '+r.reason,{tone:'warning'})):[sub('No reconciliation notes recorded.')]));
  const exports=(job.entities||[]).filter(k=>['reviews','refund_archive'].includes(k));
  visible('woo-extra-approve',job.kind==='woo_history_preview'&&job.status==='complete'&&!exports.length);
  visible('woo-export-actions',job.kind==='woo_history_preview'&&job.status==='complete'&&exports.length>0);
  $('woo-extra-notifications').checked=false;visible('woo-extra-resume',!!job.resumable);banner('woo-extra-result-error',job.result?.error||'','critical');
  $('woo-export-buttons').replaceChildren(...exports.map(entity=>{
    let cursor=-1,part=1;let b;
    b=button('Download '+titleCase(entity)+' · part 1',async()=>{
      const r=await request('woo-history/export',{previewId:job.id,entity,after:cursor,confirm:true});
      const url=URL.createObjectURL(new Blob([r.csv],{type:'text/csv;charset=utf-8'}));const a=element('a');a.href=url;a.download='storeclone-'+entity+'-'+part+'.csv';a.click();URL.revokeObjectURL(url);
      if(r.next===null){b.textContent='Export complete';b.disabled=true;return}
      cursor=r.next;part++;b.textContent='Download '+titleCase(entity)+' · part '+part;
    });
    return b;
  }));
}

async function boot(){
  started=false;show('loading-panel');
  try{await Promise.all([refreshMe(),loadPresets()]);started=true;await route(Object.hasOwn(routes,location.pathname)?location.pathname:'/')}
  catch(e){text('startup-error',errorMessage(e));show('error-panel')}
}

/* Catalog workspace, draft and operation routes. */
const catalogViews=[['products','Products'],['collections','Collections'],['brands','Brands'],['categories','Categories'],['assets','Media'],['menus','Menus']];
const draftPanelIds=new Set(['selection-panel','config-panel','resource-panel']);
function catalogPath(view='',params={}){
  const q=new URLSearchParams({scan:scanId,tab:catalogTab,...(view?{view}:{}),...params});
  return '/catalogs?'+q;
}
function cloneRules(){const r=rules();return structuredClone({...r,rights:false,currencyConfirmed:false})}
function updateSaveBar(){
  const inWorkspace=[...draftPanelIds].some(id=>!$(id)?.hidden);
  const showBar=!!(scanId&&draftDirty&&inWorkspace);
  const saveBar=window.shopify?.saveBar;
  if(saveBar)Promise.resolve(showBar?saveBar.show('draft-save-bar'):saveBar.hide('draft-save-bar')).catch(()=>{});
  if($('save-draft-selection'))$('save-draft-selection').disabled=!draftDirty&&!!draftRevision;
  if($('save-draft-config'))$('save-draft-config').disabled=!draftDirty&&!!draftRevision;
  if($('discard-draft-config'))$('discard-draft-config').disabled=!draftDirty;
}
function markDraftDirty(){if(!scanId||restoring)return;draftDirty=true;updateSaveBar()}
async function allowLeave(){
  if(!draftDirty)return true;
  if(window.shopify?.saveBar?.leaveConfirmation){
    try{await window.shopify.saveBar.leaveConfirmation();draftDirty=false;updateSaveBar();return true}catch{return false}
  }
  toast('Save or discard your current draft before leaving.',true);banner('draft-notice','You have unsaved changes. Save or discard them before leaving this catalog.','warning');return false;
}
function applyDraftRules(r){
  if(!r)return;
  const old=restoring;restoring=true;
  try{
    selectedAll=r.products==='all';selected=new Set(Array.isArray(r.products)?r.products:[]);excluded=new Set(r.excludedProducts||[]);
    for(const d of resourceDefinitions){const state=resourceState[d.key];if(state){const choice=r[d.key];state.selected=new Set(choice==='all'?state.items.map(x=>x.id):Array.isArray(choice)?choice.filter(id=>state.items.some(x=>x.id===id)):[])}}
    for(const k of Object.keys(fieldNames))$('f-'+k).checked=r.fields?.includes(k)||false;
    for(const k of Object.keys(variantNames))$('vf-'+k).checked=(r.variantFields||['price','compareAtPrice','sku','barcode']).includes(k);
    $('mode').value=r.mode||'skip';$('price').value=String(r.pricePct??0);$('fx').value=String(r.fxRate??1);$('sku').value=r.skuPrefix||'';$('title-field').checked=!!r.title;$('automated-collections').checked=!!r.automatedCollections;$('image-mode').value=r.imageMode||'preserve';$('rights').checked=false;$('currency').checked=false;
    maps=Object.fromEntries(Object.keys(mappingNames).map(key=>[key,r[key]||{}]));recordRules=structuredClone(r.recordRules||{});assetRules=structuredClone(r.assetRules||{});bulkRules=structuredClone(r.bulkRules||[]);renderBulkRules();
    updateRuleAvailability();renderMappings();
  }finally{restoring=old}
}
function refreshResources(){
  for(const d of resourceDefinitions)if($('resource-table-'+d.key))renderResource(d);
  if(catalogTab==='assets'&&mediaMode==='grid')renderMediaGrid();
}
async function saveCurrentDraft(silent=false){
  if(!scanId)throw Error('Scan a catalog first');
  const config=cloneRules(),id=scanId;
  const {draft}=await request('drafts/save',{scanId:id,rules:config,revision:draftRevision});
  if(id!==scanId)return;
  draftRevision=draft.revision;draftBaseline=structuredClone(draft.rules);
  draftDirty=JSON.stringify(cloneRules())!==JSON.stringify(config);
  updateSaveBar();if(!silent){banner('draft-notice','Import draft saved. No Shopify records have been changed.','success');toast('Import draft saved')}
}
async function discardDraft(){
  if(!draftBaseline)return;
  applyDraftRules(draftBaseline);draftDirty=false;updateSaveBar();renderProducts();refreshResources();
  if(currentResource&&!$('resource-panel').hidden)await renderResourceDetail(currentResource.kind,currentResource.id,currentResource.page);
  toast('Unsaved changes discarded');
}
async function renderCatalogs(media=false){
  show(media?'media-panel':'catalogs-panel');
  const {catalogs}=await request('catalogs');
  if(media){
    $('media-catalogs').replaceChildren(...(catalogs.length?catalogs.map(c=>element('s-box',stack([stack([strong(c.source),sub('Scanned '+date(c.updated))],{gap:'small-200'}),button('Browse media',()=>openCatalog(c.id,'assets'))],{direction:'inline',alignItems:'center',justifyContent:'space-between'}),{padding:'base',borderWidth:'small',borderRadius:'base'})):[paragraph('No scanned catalogs. Enable storefront discovery when scanning your source.')]));
  }else{
    table('catalog-rows',catalogs.map(c=>[stack([strong(c.source),sub(c.id.slice(0,8))],{gap:'small-200'}),c.revision?element('s-badge','Saved draft',{tone:'success'}):element('s-badge','Not saved'),date(c.updated),stack([button(c.revision?'Resume draft':'Open catalog',()=>openCatalog(c.id)),button('Backup',()=>downloadCatalog(c.id)),button('Compare',()=>openCompare(catalogs,c.id)),...(c.revision?[button('Delete draft',async()=>confirm('Delete saved draft','Remove this saved configuration? The source scan remains available.','Delete draft',async()=>{await request('drafts/delete',{scanId:c.id,revision:c.revision});await renderCatalogs(false);toast('Draft deleted')},true),{tone:'critical'})]:[])],{direction:'inline',gap:'small'})]));
    visible('catalog-empty',!catalogs.length);
  }
}
async function openCatalog(id,tab='products',q=null){
  const job=await request('jobs/'+encodeURIComponent(id));if(job.kind!=='scan'||job.status!=='complete')throw Error('Source catalog is no longer available.');
  await startSelection(job,{restore:true,tab,writeRoute:!q});
  if(q?.get('view')==='config')showConfig();
  if(q?.get('view')==='detail'&&q.get('kind')&&q.get('record'))await renderResourceDetail(q.get('kind'),q.get('record'),Math.max(1,Number(q.get('page'))||1),false);
}
function showCatalogTab(key,writeRoute=true){
  if(!catalogViews.some(([id])=>id===key))key='products';
  catalogTab=key;
  const counts={products:scan?.counts?.products,collections:scan?.counts?.collections,brands:scan?.groups?.brands?.length,categories:scan?.groups?.categories?.length,assets:scan?.counts?.assets,menus:scan?.counts?.menus};
  $('catalog-tabs').replaceChildren(...catalogViews.map(([id,label])=>button(label+' ('+amount(counts[id])+')',async()=>{groupPage=1;mediaPage=1;showCatalogTab(id)}, {variant:id===key?'primary':'tertiary','aria-pressed':String(id===key)})));
  visible('products-section',key==='products');
  for(const def of resourceDefinitions){const section=$('resource-section-'+def.key);if(section)section.hidden=key!==def.key||(key==='assets'&&mediaMode==='grid')}
  visible('group-section',key==='brands'||key==='categories');
  visible('media-grid-section',key==='assets'&&mediaMode==='grid');
  if(key==='brands'||key==='categories')renderGroups();
  if(key==='assets'&&mediaMode==='grid')renderMediaGrid();
  if(key==='collections'||key==='menus'||key==='assets'&&mediaMode==='list'){
    const def=resourceDefinitions.find(d=>d.key===key);if(def&&$('resource-table-'+key))renderResource(def);
    else if(key!=='assets')toast('No '+key+' were discovered.');
  }
  if(writeRoute)setRoute(catalogPath());
}
async function changeGroup(group,on){
  const {ids}=await request('catalog/group?'+new URLSearchParams({scanId,kind:catalogTab,id:group.id}));
  // Bulk selection spans every page without inferring collection or vendor membership.
  for(const id of ids){if(selectedAll){if(on)excluded.delete(id);else excluded.add(id)}else if(on)selected.add(id);else selected.delete(id)}
  markDraftDirty();selectionCount();toast(amount(ids.length)+' products '+(on?'included':'excluded'));
}
function renderGroups(){
  const key=catalogTab,items=scan?.groups?.[key]||[];
  $('group-section').setAttribute('heading',key==='brands'?'Brands / vendors':'Categories');
  const query=value('group-search').toLowerCase(),filtered=items.filter(x=>x.title.toLowerCase().includes(query));groupPage=Math.min(groupPage,Math.max(1,Math.ceil(filtered.length/25)));
  table('group-rows',filtered.slice((groupPage-1)*25,groupPage*25).map(g=>[strong(g.title),amount(g.products),stack([button('Include products',()=>changeGroup(g,true)),button('Exclude products',()=>changeGroup(g,false))],{direction:'inline'})]));
  visible('group-empty',!filtered.length);paginate('group-table',groupPage,filtered.length,25);
}
function mediaImage(url,alt){
  const t=thumb(url,alt);
  // The existing safe CDN allowlist controls all browser-side image requests.
  const safe=t.getAttribute('src');
  return safe?element('img',null,{src:safe,alt:alt||'',loading:'lazy',class:'media-image'}):element('s-box',stack([element('s-icon',null,{type:'image',size:'large'}),sub('Preview unavailable')],{alignItems:'center',gap:'base'}),{padding:'large',background:'subdued'});
}
function renderMediaGrid(){
  const state=resourceState.assets,all=state?.items||[],q=value('media-search').toLowerCase(),items=all.map((asset,i)=>({...asset,...(assetRules[asset.id]||{}),order:assetRules[asset.id]?.order??i+1})).filter(a=>[a.alt,a.group,a.heading,a.device,a.cta].some(v=>String(v||'').toLowerCase().includes(q))).sort((a,b)=>a.order-b.order);
  mediaPage=Math.min(Math.max(1,mediaPage),Math.max(1,Math.ceil(items.length/24)));
  text('media-grid-count',amount(state?.selected.size)+' of '+amount(all.length)+' selected');
  text('media-page','Page '+mediaPage+' of '+Math.max(1,Math.ceil(items.length/24)));
  $('media-prev').disabled=mediaPage===1;$('media-next').disabled=mediaPage*24>=items.length;
  const root=$('media-grid');
  root.replaceChildren(...(items.length?items.slice((mediaPage-1)*24,mediaPage*24).map(x=>{
    const c=checkbox(x.alt||x.heading||'Storefront image',state.selected.has(x.id));
    c.addEventListener('change',()=>{if(c.checked)state.selected.add(x.id);else state.selected.delete(x.id);text('media-grid-count',amount(state.selected.size)+' of '+amount(all.length)+' selected');markDraftDirty()});
    const box=element('s-box',null,{borderWidth:'small',borderRadius:'base',padding:'small'});
    box.append(stack([mediaImage(x.url,x.alt),c,sub([x.group,x.device].filter(Boolean).join(' · ')||'Homepage image'),button('Edit banner',()=>editAsset(x),{variant:'secondary'})]));return box
  }):[paragraph('No storefront images discovered. Scan the source with storefront content enabled.')]));
}
let editingAssetId=null;
function editAsset(a){
  editingAssetId=a.id;const m={...a,...(assetRules[a.id]||{})};$('asset-modal').setAttribute('heading','Edit banner · '+(m.alt||m.heading||'Image'));
  for(const key of ['group','heading','cta','link','device','order'])$('asset-'+key).value=String(m[key]??(key==='device'?'desktop':key==='order'?1:''));
  banner('asset-error');openModal('asset-modal');
}
function saveAsset(){
  const order=Number(value('asset-order'));if(!Number.isInteger(order)||order<1||order>10000)throw Error('Enter a slide order from 1 to 10000.');
  const link=value('asset-link').trim();if(link){const source=new URL(scan.publicOrigin||scan.source),target=new URL(link,source);if(target.protocol!=='https:'||target.origin!==source.origin||target.username||target.password)throw Error('Use a source-store link or relative path. Unsupported links will not be mapped.');}
  assetRules={...assetRules,[editingAssetId]:{group:value('asset-group').slice(0,100),heading:value('asset-heading').slice(0,200),cta:value('asset-cta').slice(0,100),link,device:value('asset-device'),order}};markDraftDirty();closeModal('asset-modal');refreshResources();
}
function resourceSection(heading,children){const section=element('s-section',null,{heading});section.append(...children);return section}
function refreshResourceButton(){
  const d=currentResource?.detail;if(!d)return;
  const selected=d.kind==='product'?productSelected(d):resourceState.collections?.selected.has(d.id);
  text('resource-select',selected?'Exclude from import':'Include in import');$('resource-select').disabled=!!d.incomplete;
}
async function openResource(kind,id){return renderResourceDetail(kind,id,1)}
async function renderResourceDetail(kind,id,page=1,writeRoute=true){
  if(!['product','collection'].includes(kind))throw Error('Unknown source resource');
  const expectedScan=scanId,d=await request('catalog/detail?'+new URLSearchParams({scanId,kind,id,page:String(page)}));if(expectedScan!==scanId)return;
  currentResource={kind,id,page:d.page||page,detail:d};show('resource-panel');$('resource-panel').setAttribute('heading',d.title);refreshResourceButton();
  const sections=[];
  const fields=kind==='product'?[['Handle',d.handle],['Vendor',d.vendor],['Product type',d.productType],['Category',d.category],['Status',d.status||'Public / unknown'],['Tags',d.tags],['Collections',d.collections?.map(c=>c.title)]]:[['Handle',d.handle],['Collection type',d.automated?'Automated':'Manual'],['Products',d.memberCount]];
  sections.push(resourceSection('Overview',[detailTable(fields,['Field','Source value'])]));
  if(d.description)sections.push(resourceSection('Description',[element('div',d.description,{class:'resource-description'})]));
  const images=kind==='product'?d.images:d.image?[{url:d.image,alt:d.title}]:[];
  if(images?.length){const gallery=element('div',null,{class:'resource-detail-gallery'});gallery.append(...images.map(x=>mediaImage(x.url,x.alt)));sections.push(resourceSection('Media',[gallery]))}
  if(kind==='product'){
    const rows=d.variants.map(v=>[v.options?.map(x=>x.name).join(' / ')||'Default',v.sku,v.price==null?'—':v.price+' '+(d.currency||''),v.compareAtPrice,v.barcode,v.inventory?.map(l=>l.name+': '+l.quantity).join(' · ')||(v.available===true?'Available':v.available===false?'Unavailable':'Not exposed'),v.cost]);
    sections.push(resourceSection('Variants and inventory',[detailTable(rows,['Variant','SKU','Price','Compare at','Barcode','Inventory','Cost'])]));
    if(d.metafields?.length)sections.push(resourceSection('Metafields',[detailTable(d.metafields.map(m=>[m.namespace+'.'+m.key,m.type,m.value]),['Field','Type','Value'])]));
  }else sections.push(resourceSection('Collection products',[detailTable(d.members.map(p=>[p.title,p.handle]),['Product','Handle'])]));
  if(d.seo)sections.push(resourceSection('Search engine listing',[detailTable([['Title',d.seo.title],['Description',d.seo.description]],['Field','Value'])]));
  if(d.incomplete)sections.unshift(element('s-banner','This product has incomplete source data and cannot be safely imported.',{tone:'warning'}));
  $('resource-details').replaceChildren(...sections);const count=kind==='product'?d.variantCount:d.memberCount, pages=Math.max(1,Math.ceil(count/25));text('resource-page','Page '+currentResource.page+' of '+pages);$('resource-prev').disabled=currentResource.page<=1;$('resource-next').disabled=currentResource.page>=pages;
  if(writeRoute)setRoute(catalogPath('detail',{kind,record:id,page:String(currentResource.page)}));
}
async function editPreviewConfiguration(){
  const p=preview;if(!p?.scanId)return go('/history');
  if(scanId!==p.scanId)await openCatalog(p.scanId);
  if(p.rules){applyDraftRules(p.rules);markDraftDirty();renderProducts();refreshResources()}
  showConfig();
}
function renderConflicts(){
  const items=preview?.conflicts||[];
  visible('conflict-section',!!items.length);text('conflict-count',amount(items.length)+' excluded from this preview');
  $('exclude-conflicts').disabled=!preview?.scanId||!preview?.rules||!items.some(x=>x.kind==='product'&&x.sourceId);
  conflictPage=Math.min(conflictPage,Math.max(1,Math.ceil(items.length/25)));
  table('conflict-rows',items.slice((conflictPage-1)*25,conflictPage*25).map(c=>[strong(c.title),c.reason,!preview?.demo&&c.kind==='product'&&c.sourceId&&preview?.scanId&&preview.rules?button('Resolve',()=>editOverride(c)):sub('Review configuration')]));
  paginate('conflict-table',conflictPage,items.length,25);
}
function editOverride(o){
  if(!preview?.rules||!preview.scanId||!o.sourceId)throw Error('Open the original source preview first');
  editingOverride=o;const global=preview.rules,existing=global.recordRules?.[o.sourceId]||{};
  $('override-modal').setAttribute('heading','Import rules · '+o.title);
  text('override-description',o.reason||'Change the selected fields or destination for this product.');
  $('override-mode').value=existing.mode||'inherit';const candidates=[...(o.candidates||[])];
  if(o.targetId&&!candidates.some(c=>c.id===o.targetId))candidates.push({id:o.targetId,title:o.title+' (matched product)'});
  if(existing.targetId&&!candidates.some(c=>c.id===existing.targetId))candidates.push({id:existing.targetId,title:existing.targetId});
  options('override-target',[['Automatic matching',''],...candidates.map(c=>[c.title+(c.handle?' · '+c.handle:''),c.id])],existing.targetId||'');
  $('pick-product').disabled=!window.shopify?.resourcePicker;
  const fieldRows=(global.fields||[]).map(k=>{const c=checkbox(fieldNames[k]||titleCase(k),(existing.fields||global.fields).includes(k),{'data-field':k});return c});
  if(global.title)fieldRows.unshift(checkbox('Update existing title',existing.title!==false,{'data-field':'title'}));
  $('override-fields').replaceChildren(...fieldRows);
  $('override-variants').replaceChildren(...(global.variantFields||[]).map(k=>checkbox(variantNames[k]||k,(existing.variantFields||global.variantFields).includes(k),{'data-field':k})));
  banner('override-error');openModal('override-modal');
}
async function repreview(overrides){
  const original=preview;if(!original?.scanId||!original.rules)throw Error('This preview cannot be edited; create a new source scan.');
  const config={...original.rules,recordRules:overrides};
  const r=await request('preview',{scanId:original.scanId,rules:config,demo:original.demo===true});await poll(r.id);
}
async function saveOverride(){
  try{
    if(!editingOverride)return;
    const mode=value('override-mode'),targetId=value('override-target'),nodes=[...$('override-fields').querySelectorAll('s-checkbox')],fields=nodes.filter(c=>c.checked&&c.dataset.field!=='title').map(c=>c.dataset.field);
    const variants=[...$('override-variants').querySelectorAll('s-checkbox')].filter(c=>c.checked).map(c=>c.dataset.field);
    if(targetId&&!['merge','overwrite','skip'].includes(mode))throw Error('Choose Merge, Replace, or Keep matching product when selecting a destination.');
    if(fields.some(k=>['inventory','cost'].includes(k))&&!fields.includes('variants'))throw Error('Inventory and cost require variant import.');
    const r={mode,fields,variantFields:variants,...(nodes.some(c=>c.dataset.field==='title'&&!c.checked)?{title:false}:{}),...(targetId?{targetId}:{})};
    const overrides={...(preview.rules.recordRules||{}),[editingOverride.sourceId]:r};
    closeModal('override-modal');await repreview(overrides);
  }catch(e){banner('override-error',errorMessage(e),'critical');if($('preview-panel').hidden===false)handleError(e)}
}
async function pickDestination(){
  if(!window.shopify?.resourcePicker)throw Error('Shopify resource picker is unavailable outside Admin.');
  const selected=await window.shopify.resourcePicker({type:'product',action:'select',multiple:false,filter:{variants:false}});
  const item=selected?.[0];if(!item?.id)return;
  const e=$('override-target');if(![...e.querySelectorAll('s-option')].some(x=>x.getAttribute('value')===item.id))e.append(option(item.title||item.id,item.id));e.value=item.id;
  if(!['merge','overwrite','skip'].includes(value('override-mode')))$('override-mode').value='merge';
}
function renderJobProgress(p){
  visible('progress-box',!!p);if(!p)return;
  const pct=p.total?Math.min(100,Math.round(p.processed*100/p.total)):0;$('job-progress').setAttribute('value',String(pct));
  text('wait-detail',amount(p.processed)+' / '+amount(p.total)+' records checkpointed · '+pct+'%');
  stats('job-metrics',Object.entries(p.totals||{}).map(([kind,n])=>[(kindLabels[kind]||kind)+' processed / '+amount(n),p.processedByKind?.[kind]||0]));
  $('job-recent').replaceChildren(...(p.recent||[]).map(r=>stack([strong(r.title),badge(r.status),...(r.error?[sub(r.error)]:[])],{direction:'inline',gap:'small',justifyContent:'space-between',alignItems:'center'})));
}
function renderSetup(){
  const steps=[['Connect an authorized store',!!me?.sources?.length,'/connections'],['Scan a source catalog',jobs.some(j=>j.kind==='scan'&&j.status==='complete'),'/imports'],['Review proposed changes',jobs.some(j=>j.kind.includes('preview')&&j.status==='complete'),'/catalogs'],['Complete an import',jobs.some(j=>j.kind==='import'&&j.status==='complete'),'/history']];
  const count=steps.filter(x=>x[1]).length;$('setup-progress').setAttribute('value',String(count*25));$('setup-progress').setAttribute('max','100');text('setup-caption',count+' of 4 steps completed');
  $('setup-steps').replaceChildren(...steps.map(([label,done,path])=>stack([element('s-icon',null,{type:done?'check-circle':'circle',tone:done?'success':'auto'}),strong(label),...(done?[element('s-badge','Complete',{tone:'success'})]:[button('Open',()=>go(path))])],{direction:'inline',alignItems:'center',justifyContent:'space-between'})));
}
function initWorkspaceActions(){
  for(const id of ['save-draft-selection','save-draft-config','native-save'])action(id,()=>saveCurrentDraft());
  for(const id of ['discard-draft-config','native-discard'])action(id,discardDraft);
  // Programmatic Save Bar reflects the actual draft state, including custom component changes.
  for(const id of ['config-panel','selection-panel'])$(id).addEventListener('change',e=>{const target=e.composedPath()[0];if(!['rights','currency','search','vendor-filter','type-filter','group-search'].includes(target?.id))markDraftDirty()});
  $('config-panel').addEventListener('input',e=>{if(!['rights','currency'].includes(e.composedPath()[0]?.id))markDraftDirty()});
  $('group-search').addEventListener('input',()=>{groupPage=1;renderGroups()});
  pagination('group-table',async()=>{groupPage--;renderGroups()},async()=>{groupPage++;renderGroups()});
  $('media-search').addEventListener('input',()=>{mediaPage=1;renderMediaGrid()});
  action('media-select-all',async()=>{const s=resourceState.assets;s.selected=new Set(s.items.map(x=>x.id));markDraftDirty();renderMediaGrid()});
  action('media-clear',async()=>{resourceState.assets.selected.clear();markDraftDirty();renderMediaGrid()});
  $('save-asset').addEventListener('click',()=>{try{saveAsset()}catch(e){banner('asset-error',errorMessage(e),'critical')}});
  action('theme-editor',async()=>confirm('Open Shopify theme editor','Use the theme editor to add or manage the StoreClone slider block. Select an unpublished theme where possible, and review before saving. StoreClone will not publish a theme.','Open theme editor',async()=>{const q=new URLSearchParams({template:'index',addAppBlockId:me.appKey+'/imported-slider',target:'newAppsSection'});window.open('https://'+me.shop+'/admin/themes/current/editor?'+q,'_blank','noopener,noreferrer')}));
  action('media-list-view',async()=>{mediaMode='list';showCatalogTab('assets')});
  action('media-prev',async()=>{mediaPage--;renderMediaGrid()});action('media-next',async()=>{mediaPage++;renderMediaGrid()});
  $('resource-back').addEventListener('click',e=>{e.preventDefault();show('selection-panel');showCatalogTab(catalogTab)});
  action('resource-select',async()=>{const d=currentResource?.detail;if(!d)return;if(d.kind==='product')setProduct(d,!productSelected(d));else{const state=resourceState.collections;if(state.selected.has(d.id))state.selected.delete(d.id);else state.selected.add(d.id);markDraftDirty()}refreshResourceButton();renderProducts();refreshResources()});
  action('resource-prev',()=>renderResourceDetail(currentResource.kind,currentResource.id,currentResource.page-1));action('resource-next',()=>renderResourceDetail(currentResource.kind,currentResource.id,currentResource.page+1));
  pagination('conflict-table',async()=>{conflictPage--;renderConflicts()},async()=>{conflictPage++;renderConflicts()});
  action('pick-product',pickDestination);action('save-override',saveOverride);
  action('exclude-conflicts',async()=>{const p=preview;if(!p?.scanId||!p.rules)return;const products=(p.conflicts||[]).filter(c=>c.kind==='product'&&c.sourceId);if(!products.length)return;confirm('Exclude unresolved products','Exclude '+amount(products.length)+' product conflicts and regenerate the preview? Existing records will not be changed.','Exclude products',async()=>{const overrides={...(p.rules.recordRules||{})};for(const c of products)overrides[c.sourceId]={mode:'exclude'};await repreview(overrides)},true)});
  window.addEventListener('beforeunload',e=>{if(draftDirty){e.preventDefault();e.returnValue=''}});
}


/* Migration control center: actual tenant metrics, uploaded catalogs and preflight diagnostics. */
let uploadFile=null,bulkIndex=-1;
async function renderDashboard(){
  const d=await request('dashboard');if($('home-panel').hidden)return;
  stats('dashboard-metrics',[['Verified product operations',d.totals.verifiedProducts],['Completed imports',d.imports.complete||0],['Records requiring review',d.totals.needsReview],['Authorized sources',d.connections]]);
  const active=d.active||[],attention=d.attention||[],rows=[...active,...attention.filter(x=>!active.some(a=>a.id===x.id))];
  const list=$('dashboard-attention');list.replaceChildren(...rows.map(j=>stack([stack([strong(kindLabels[j.kind]||j.kind),sub(date(j.updated))],{gap:'small-200'}),badge(j.status),button('Open',()=>openJob(j.id))],{direction:'inline',alignItems:'center',justifyContent:'space-between'})),stack([sub('Enabled schedules'),strong(amount(d.schedules)),button('Manage',()=>go('/schedules'))],{direction:'inline',alignItems:'center',justifyContent:'space-between'}));
  if(!rows.length)list.prepend(sub('No running jobs or recent issues requiring attention.'));
  const data=d.activity||[],max=Math.max(1,...data.map(x=>x.n));
  $('dashboard-activity').replaceChildren(...(data.length?data.slice(-14).map(x=>{const line=element('div',null,{class:'activity-row'}),track=element('div',null,{class:'activity-track'}),bar=element('div',null,{class:'activity-bar'});bar.style.width=(100*x.n/max)+'%';track.append(bar);line.append(sub(x.day),track,strong(amount(x.n)));return line}):[sub('No verified product operations yet.')]));
  visible('welcome-section',!d.imports.complete);visible('setup-section',!d.imports.complete);
}
function csvTemplate(){
  const csv='Handle,Title,Body (HTML),Vendor,Type,Tags,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Compare At Price,Image Src,Collection\r\nsample-product,Sample product,Example description,Example brand,Clothing,"new, summer",Size,M,EX-M,20.00,25.00,,New arrivals\r\nsample-product,,,,,,Size,L,EX-L,22.00,25.00,,New arrivals\r\n';
  const u=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=element('a',null,{href:u,download:'storeclone-catalog-template.csv'});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);
}
async function scanUploaded(mode){
  if(!uploadFile)throw Error('Choose a catalog file first.');
  if(!checked('file-rights'))throw Error('Confirm permission to import the file.');
  const limit=mode==='backup'?1401024:800000;
  if(uploadFile.size>limit)throw Error('The uploaded file exceeds the supported size limit.');
  if(mode==='csv'&&!/\.csv$/i.test(uploadFile.name)||mode==='backup'&&!/\.json$/i.test(uploadFile.name))throw Error('Choose the correct file type.');
  const label=value('csv-label').trim();if(mode==='csv'&&!label)throw Error('Enter a stable catalog name.');
  const result=await request('scan',{platform:mode,file:await uploadFile.text(),label,rights:true});
  uploadFile=null;$('catalog-file').value='';text('file-info','No file selected.');$('file-rights').checked=false;
  await poll(result.id);
}
async function downloadCatalog(id){const data=await request('catalog/export?scanId='+encodeURIComponent(id));download('storeclone-catalog-'+id+'.json',data)}
function openCompare(catalogs,id){
  const opts=catalogs.map(c=>[(c.source||'Catalog')+' · '+date(c.updated),c.id]);
  options('compare-before',[['Choose earlier snapshot',''],...opts],opts.find(x=>x[1]!==id)?.[1]||'');
  options('compare-after',[['Choose later snapshot',''],...opts],id);
  $('compare-results').replaceChildren();openModal('compare-modal');
}
async function compareCatalogs(){
  const before=value('compare-before'),after=value('compare-after');
  if(!before||!after||before===after)throw Error('Select two different snapshots of the same source.');
  try{
    const result=await request('catalog/compare?'+new URLSearchParams({before,after}));
    $('compare-results').replaceChildren(detailTable(Object.entries(result.counts).map(([k,v])=>[titleCase(k),amount(v)]),['Product change','Count']),detailTable(result.changes.map(x=>[x.title,titleCase(x.action),x.fields.join(', ')||'—']),['Product','Change','Fields']),sub(result.truncated?'Showing first 100 changes. Removed records are reported only; no destination products are deleted.':'Removed records are reported only; no destination products are deleted.'));
  }catch(e){$('compare-results').replaceChildren(element('s-banner',errorMessage(e),{tone:'critical'}))}
}
function bulkChoices(scope){
  if(scope==='vendor')return (scan?.brands||[]).map(v=>[v,v]);
  if(scope==='type')return (scan?.productTypes||[]).map(v=>[v,v]);
  if(scope==='category')return (scan?.categories||[]).map(v=>[v.name,v.id]);
  return [];
}
function setBulkScope(scope,match=''){
  visible('bulk-match',scope!=='all');
  options('bulk-match',[['Choose source group',''],...bulkChoices(scope)],match);
}
function editBulk(index=-1){
  bulkIndex=index;const rule=bulkRules[index]||{scope:'all'};
  $('bulk-scope').value=rule.scope;setBulkScope(rule.scope,rule.match||'');
  $('bulk-exclude').checked=!!rule.exclude;
  $('bulk-vendor').value=rule.vendor||'';$('bulk-type').value=rule.productType||'';
  $('bulk-add-tags').value=(rule.addTags||[]).join(', ');$('bulk-remove-tags').value=(rule.removeTags||[]).join(', ');
  $('bulk-price-enable').checked=rule.pricePct!==undefined;$('bulk-price').value=String(rule.pricePct??0);$('bulk-price').disabled=rule.pricePct===undefined;
  visible('bulk-transform',!rule.exclude);banner('bulk-error');openModal('bulk-modal');
}
function renderBulkRules(){
  const root=$('bulk-rule-list');if(!root)return;
  root.replaceChildren(...(bulkRules.length?bulkRules.map((rule,i)=>{
    const label=rule.scope==='all'?'All selected products':titleCase(rule.scope)+': '+rule.match;
    const desc=rule.exclude?'Exclude matching records':[rule.vendor?'Vendor: '+rule.vendor:'',rule.productType?'Type: '+rule.productType:'',rule.addTags?.length?'Add '+rule.addTags.join(', '):'',rule.removeTags?.length?'Remove source tags '+rule.removeTags.join(', '):'',rule.pricePct!==undefined?'Price adjustment '+rule.pricePct+'%':''].filter(Boolean).join(' · ');
    return element('s-box',stack([stack([strong(label),sub(desc||'No transformation')],{gap:'small-200'}),stack([button('Edit',async()=>editBulk(i)),button('Remove',async()=>{bulkRules.splice(i,1);renderBulkRules();markDraftDirty()},{tone:'critical'})],{direction:'inline',gap:'small'})],{direction:'inline',justifyContent:'space-between',alignItems:'center'}),{padding:'base',borderWidth:'small',borderRadius:'base'})
  }):[sub('No bulk rules. Use global pricing and field mapping as usual.')]));
}
function saveBulk(){
  try{
    const scope=value('bulk-scope'),match=value('bulk-match'),exclude=checked('bulk-exclude');
    if(scope!=='all'&&(!match||match==='__storeclone_all__'))throw Error('Choose the source group.');
    if(bulkIndex<0&&bulkRules.length>=20)throw Error('Maximum 20 bulk rules.');
    const r={scope,match:scope==='all'?'':match,exclude};
    if(!exclude){
      const vendor=value('bulk-vendor').trim(),productType=value('bulk-type').trim();
      if(vendor)r.vendor=vendor;if(productType)r.productType=productType;
      r.addTags=value('bulk-add-tags').split(',').map(x=>x.trim()).filter(Boolean);r.removeTags=value('bulk-remove-tags').split(',').map(x=>x.trim()).filter(Boolean);
      if(checked('bulk-price-enable')){const n=Number(value('bulk-price'));if(!Number.isFinite(n)||n< -100||n>10000)throw Error('Enter a valid price adjustment.');r.pricePct=n}
    }
    if(bulkIndex<0)bulkRules.push(r);else bulkRules[bulkIndex]=r;
    closeModal('bulk-modal');renderBulkRules();markDraftDirty();
  }catch(e){banner('bulk-error',errorMessage(e),'critical')}
}
function renderReadiness(id,result){
  const root=$(id);root.replaceChildren();if(!result)return;
  const status=result.blocking?'Resolve '+result.blocking+' blocking checks':result.warnings?'Ready to review with '+result.warnings+' warning groups':'No blocking checks detected';
  root.append(element('s-banner',status+' · '+amount(result.selectedProducts)+' selected products',{tone:result.blocking?'critical':result.warnings?'warning':'success'}));
  for(const check of result.checks||[]){
    const line=stack([strong(check.label),element('s-badge',check.severity==='pass'?'Passed':amount(check.count)+' '+(check.severity==='blocking'?'blocking':'warning'),{tone:check.severity==='pass'?'success':check.severity==='blocking'?'critical':'warning'})],{direction:'inline',alignItems:'center',justifyContent:'space-between'});
    root.append(line);if(check.examples?.length)root.append(sub(check.examples.join(' · ')));
  }
  root.append(sub('Checks use the scanned snapshot; image reachability and destination write permissions are not certified here.'));
}
function renderSuggestions(job){
  const suggestions=job.suggestions||[];visible('mapping-suggestions',!!suggestions.length&&!!job.scanId);
  $('suggestion-list').replaceChildren(...suggestions.map((s,i)=>{const c=checkbox((mappingNames[s.kind]||s.kind)+': '+s.sourceLabel+' → '+s.destination,false,{'data-suggestion':String(i)});return c}));
}
async function applySuggestions(){
  const p=preview,choices=[...$('suggestion-list').querySelectorAll('s-checkbox')].filter(x=>x.checked).map(x=>p.suggestions[Number(x.dataset.suggestion)]).filter(Boolean);
  if(!choices.length)throw Error('Select at least one suggestion.');
  await editPreviewConfiguration();
  for(const c of choices)if(!Object.hasOwn(maps[c.kind]||{},c.source))maps[c.kind]={...(maps[c.kind]||{}),[c.source]:c.destination};
  renderMappings();markDraftDirty();toast('Suggestions applied to the draft. Review again before importing.');
}
function initControlCenter(){
  const drop=$('catalog-file');
  drop.addEventListener('change',e=>{uploadFile=e.currentTarget.files?.[0]||null;text('file-info',uploadFile?uploadFile.name+' · '+Math.ceil(uploadFile.size/1024)+' KB':'No file selected.')});
  drop.addEventListener('droprejected',()=>banner('source-notice','Choose a CSV or signed StoreClone JSON backup.','critical'));
  action('csv-template',async()=>csvTemplate());action('compare-run',compareCatalogs);
  action('bulk-add',async()=>editBulk());$('bulk-scope').addEventListener('change',()=>setBulkScope(value('bulk-scope')));$('bulk-exclude').addEventListener('change',()=>visible('bulk-transform',!checked('bulk-exclude')));$('bulk-price-enable').addEventListener('change',()=>{$('bulk-price').disabled=!checked('bulk-price-enable')});
  action('bulk-save',async()=>saveBulk());
  action('run-readiness',async()=>{const r=await request('catalog/check',{scanId,rules:rules()});renderReadiness('readiness-summary',r)});
  action('apply-suggestions',applySuggestions);action('refresh-account',renderAccount);
}


function viewKey(){return 'storeclone-catalog-view:'+me?.shop+':'+scanId}
function saveCatalogView(page){
  if(!scanId||!me?.shop)return;
  try{sessionStorage.setItem(viewKey(),JSON.stringify({q:value('search').slice(0,200),vendor:value('vendor-filter'),type:value('type-filter'),page}))}catch{}
}
function restoreCatalogView(job){
  try{
    const cached=JSON.parse(sessionStorage.getItem(viewKey())||'null');if(!cached)return;
    $('search').value=String(cached.q||'').slice(0,200);
    if(job.brands?.includes(cached.vendor))$('vendor-filter').value=cached.vendor;
    if(job.productTypes?.includes(cached.type))$('type-filter').value=cached.type;
    productPage=Math.max(1,Math.min(Math.ceil((job.counts?.products||1)/50),Math.floor(Number(cached.page)||1)));
  }catch{}
}
function renderAutomaticNote(job){
  const a=job.automaticSync;
  if(!a){banner('automatic-sync-note');return}
  const text=a.state==='queued'?'A guarded automatic import has been queued. Open its result from Schedules or Import history.':a.state==='no_changes'?'No changes detected for the reviewed products.':'Automatic synchronization paused. '+(a.reason||'Review a fresh preview before enabling again.');
  banner('automatic-sync-note',text,a.state==='blocked'?'warning':'info');
}
async function renderAccount(){
  const root=$('account-subscription');
  root.replaceChildren(element('s-spinner',null,{accessibilityLabel:'Loading Shopify pricing'}));
  try{
    const a=await request('account');const u=a.usage,s=a.subscription;
    $('account-usage').replaceChildren(...[['Active jobs',u.active],['Jobs updated in 24h',u.daily],['Schedules',u.schedules],['Saved drafts',u.drafts]].map(([name,v])=>element('s-box',stack([sub(name),element('s-heading',amount(v.used)+' / '+amount(v.limit))],{gap:'small-200'}),{padding:'base',borderWidth:'small',borderRadius:'base'})));
    const label={not_configured:'Shopify App Pricing has not been configured',none:'No active Shopify App Pricing contract',active:'Active Shopify App Pricing contract',unavailable:'Subscription status is temporarily unavailable'}[s.status]||'Subscription status unknown';
    root.replaceChildren(element('s-banner',label,{tone:s.status==='active'?'success':s.status==='unavailable'?'warning':'info'}));
    if(s.status==='active'){
      root.append(sub('Billing period: '+titleCase(s.billingPeriod||'unknown')),sub(s.trialEndsAt?'Trial ends '+date(s.trialEndsAt):s.cycle?.endTime?'Current cycle ends '+date(s.cycle.endTime):'Billing cycle not available'));
      if(s.cancelAtEndOfCycle)root.append(element('s-banner','This subscription is scheduled to end after the current cycle.',{tone:'warning'}));
      if(s.items?.length)root.append(detailTable(s.items.map(i=>[i.description||i.handle,i.price?.amount!=null?i.price.amount+' '+i.price.currency:'Usage based',i.usage?.quantity??'—',i.usage?.cost?i.usage.cost.amount+' '+i.usage.cost.currencyCode:'—']),['Subscription item','Price','Usage','Usage cost']));
    }
    if(s.url)root.append(element('s-link','View plans in Shopify Admin',{href:s.url,target:'_top'}));
  }catch(e){$('account-usage').replaceChildren();root.replaceChildren(element('s-banner','Unable to load account usage: '+errorMessage(e),{tone:'warning'}))}
}
let notificationTimer,trackedJobs=new Map(),notificationsReady=false,notificationBusy=false;
async function checkNotifications(){
  if(!started||document.hidden||notificationBusy)return;notificationBusy=true;
  try{
    const {jobs:list}=await request('jobs');
    const next=new Map(list.map(j=>[j.id,j.status]));
    if(notificationsReady){
      for(const j of list){const previous=trackedJobs.get(j.id);if(activeStatuses.has(previous)&&!activeStatuses.has(j.status)&&j.id!==activeJob){
        toast((kindLabels[j.kind]||j.kind)+' · '+(statusLabels[j.status]||j.status),['failed','review_required','interrupted'].includes(j.status));
      }}
    }
    trackedJobs=next;notificationsReady=true;
  }catch{}finally{notificationBusy=false}
}
function startNotifications(){
  if(notificationTimer)return;
  void checkNotifications();notificationTimer=setInterval(checkNotifications,20000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkNotifications()});
}

async function start(){
  // Do not read/write custom element properties before Polaris has defined them.
  const names=['s-page','s-section','s-button','s-select','s-option','s-checkbox','s-text-field','s-table','s-modal','s-number-field','s-search-field','s-url-field','s-badge'];
  let timer;
  try{await Promise.race([Promise.all(names.map(n=>customElements.whenDefined(n))),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Shopify UI components could not load. Reload the app in Shopify Admin.')),15000)})])}
  catch(e){const main=$('app');main.replaceChildren(element('p',errorMessage(e)));return}finally{clearTimeout(timer)}
  attachNav();initActions();initWorkspaceActions();initControlCenter();await boot();startNotifications();
}
start().catch(e=>{text('startup-error',errorMessage(e));show('error-panel')});
