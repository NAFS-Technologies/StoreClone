/* Shopify Polaris 2 web components; no custom widget library. */
const $=id=>document.getElementById(id);
const panels=['loading-panel','error-panel','home-panel','source-panel','selection-panel','config-panel','preview-panel','wait-panel','result-panel','history-panel','schedule-panel','settings-panel','woo-extra-panel','woo-extra-review'];
const routes={'/':'home-panel','/imports':'source-panel','/history':'history-panel','/schedules':'schedule-panel','/settings':'settings-panel'};
const activeStatuses=new Set(['queued','running','stopping']);
const statusLabels={queued:'Queued',running:'In progress',stopping:'Stopping',complete:'Complete',review_required:'Needs review',failed:'Failed',interrupted:'Interrupted',cancelled:'Cancelled',verified:'Verified',submitted:'Submitted',skipped:'Skipped',enabled:'Enabled',paused:'Paused',create:'Create',update:'Update',skip:'Skip',merge:'Merge'};
const tones={complete:'success',verified:'success',enabled:'success',submitted:'info',running:'info',queued:'info',review_required:'warning',failed:'critical',interrupted:'warning',stopping:'warning',create:'success',update:'info',merge:'info'};
const kindLabels={scan:'Source scan',preview:'Import preview',scheduled_preview:'Scheduled preview',import:'Catalog import',rollback:'Rollback',woo_history_preview:'WooCommerce additional preview',woo_history_import:'WooCommerce additional migration',product:'Product',collection:'Collection',asset:'Storefront image',menu:'Navigation menu'};
const fieldNames={description:'Description',vendor:'Brand / vendor',type:'Product type',tags:'Tags',category:'Shopify category',seo:'SEO title and description',variants:'Variants',images:'Images',inventory:'Exact inventory quantities',cost:'Cost per item',metafields:'Portable metafields'};
const variantNames={price:'Price',compareAtPrice:'Compare-at price',sku:'SKU',barcode:'Barcode',shipping:'Shipping, weight, tax and stock policy'};
const mappingNames={vendorMap:'Brands / vendors',typeMap:'Product types',categoryMap:'Shopify categories',collectionMap:'Collections',locationMap:'Inventory locations'};
const mappingHelp={vendorMap:'Map a source brand to a different vendor. Unmapped brands keep their source value.',typeMap:'Map a source product type to the destination product type.',categoryMap:'Choose the source category or fallback product type, then enter a destination Shopify TaxonomyCategory GID.',collectionMap:'Map a source collection handle to a destination handle. Leave the destination empty to skip that collection.',locationMap:'Map each source inventory location to a destination location. Inventory writes require explicit mapping.'};
let me=null,presets=[],jobs=[],scan=null,scanId=null,preview=null,report=null,selectedAll=true,selected=new Set(),excluded=new Set(),productPage=1,productRequest=0,resourceState={},maps={},historyPage=1,resultPage=1,rollbackIds=new Set(),runToken=0,activeJob=null,notes=[],notesPage=1,mappingKey=null,confirmAction=null,started=false,scanBusy=false,previewBusy=false,jobBusy=false;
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
function value(id){return String($(id).value??'')}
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
  window.scrollTo({top:0,behavior:'instant'});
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
    await loadJobs();
    const list=$('home-activity');list.replaceChildren();
    if(!jobs.length){list.append(stack([element('s-heading','No imports yet'),paragraph('Your scans, previews and imports will appear here.'),button('New import',()=>go('/imports'))],{alignItems:'center',gap:'base'}));return}
    jobs.slice(0,5).forEach((j,i)=>{if(i)list.append(element('s-divider'));list.append(stack([stack([strong(kindLabels[j.kind]||j.kind),sub(date(j.updated))],{gap:'small-200'}),badge(j.status),button('Open',()=>openJob(j.id))],{direction:'inline',alignItems:'center',justifyContent:'space-between',gap:'base'}))});
  }catch(e){$('home-activity').replaceChildren(element('s-banner',errorMessage(e),{tone:'warning'}))}
}
function routeForPanel(id){return id==='home-panel'?'/':id==='history-panel'?'/history':id==='schedule-panel'?'/schedules':id==='settings-panel'?'/settings':'/imports'}
function setRoute(path){if(location.pathname!==path)history.pushState(null,'',contextUrl(path))}
async function go(path){if(!Object.hasOwn(routes,path))return;setRoute(path);await route(path)}
async function route(path){
  runToken++;activeJob=null;
  if(!started)return;
  if(path==='/')return home();
  if(path==='/history'){show('history-panel');historyPage=1;return renderHistory(true)}
  if(path==='/schedules')return renderSchedules();
  if(path==='/settings'){show('settings-panel');await refreshMe();renderConnections();await loadPresets();return}
  show('source-panel');sourceMode();
}
function sourceMode(){
  const connected=value('source-mode')==='connected',woo=value('source-mode')==='woocommerce';
  visible('public-source',!connected&&!woo);visible('connected-source',connected);visible('source-limits',!connected&&!woo);visible('woo-source',woo);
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
  banner('source-notice');const connected=value('source-mode')==='connected',woo=value('source-mode')==='woocommerce';
  const url=value(woo?'woo-url':'source').trim(),sourceShop=value('source-shop');
  if(connected&&!sourceShop){banner('source-notice','Select an authorized source store.','critical');return}
  if(!connected){try{const u=new URL(url);if(u.protocol!=='https:')throw Error('HTTPS required')}catch{banner('source-notice','Enter a valid HTTPS source store URL.','critical');return}}
  scanBusy=true;try{
    const data=await request('scan',woo?{platform:'woocommerce',url,consumerKey:value('woo-key'),consumerSecret:value('woo-secret'),media:checked('media')}:{url,sourceShop:connected?sourceShop:undefined,media:checked('media'),metafields:connected&&checked('scan-metafields')});
    scanId=data.id;await poll(data.id);
  }finally{scanBusy=false;if(woo){$('woo-key').value='';$('woo-secret').value=''}}
}
async function poll(id){
  setRoute('/imports');const current=++runToken;activeJob=id;show('wait-panel');
  while(current===runToken){
    let job;
    try{job=await request('jobs/'+id)}catch(e){if(current===runToken){activeJob=null;await go('/history');throw e}return}
    if(current!==runToken)return;
    if(!activeStatuses.has(job.status)){activeJob=null;await displayJob(job);return}
    text('wait-title',job.kind==='woo_history_preview'?'Scanning WooCommerce additional data':job.kind==='woo_history_import'?'Migrating historical records':job.kind==='scan'?'Scanning the source catalog':job.kind.includes('preview')?'Preparing your import preview':job.kind==='rollback'?'Restoring selected changes':'Importing selected records');
    setBadge('wait-status',job.status);
    text('wait-detail',job.kind.startsWith('woo_history_')?amount(Object.values(job.result?.counts||{}).reduce((a,b)=>a+b,0))+' records tracked.':job.completed!=null?amount(job.completed)+' records checkpointed.':'The job is '+(statusLabels[job.status]||job.status).toLowerCase()+'.');
    $('cancel').disabled=!['queued','running'].includes(job.status);
    await new Promise(r=>setTimeout(r,1500));
  }
}
async function openJob(id){setRoute('/imports');await poll(id)}
async function displayJob(job){
  if(job.kind.startsWith('woo_history_')){renderWooHistory(job);return}
  if(job.status==='complete'&&job.kind==='scan'){await startSelection(job);return}
  if(job.status==='complete'&&job.kind.includes('preview')){renderPreview(job);return}
  if(job.kind==='import'||job.kind==='rollback'||job.status!=='complete'){renderResult(job);return}
}
function filterOptions(data){
  const v=value('vendor-filter'),t=value('type-filter');
  options('vendor-filter',[['All brands',''],...(data.brands||[]).map(x=>[x,x])],v);
  options('type-filter',[['All types',''],...(data.productTypes||[]).map(x=>[x,x])],t);
}
function productSelected(p){return !p.incomplete&&(selectedAll?!excluded.has(p.id):selected.has(p.id))}
function setProduct(p,on){if(p.incomplete)return;if(selectedAll){if(on)excluded.delete(p.id);else excluded.add(p.id)}else if(on)selected.add(p.id);else selected.delete(p.id)}
function selectedProducts(){return selectedAll?Math.max(0,(scan?.eligibleProducts??scan?.counts?.products??0)-excluded.size):selected.size}
function selectionCount(){
  text('selection-count',amount(selectedProducts())+' products selected'+(selectedAll?' across catalog':''));
  text('product-count',amount(scan?.totalFiltered)+' matching');
}
function renderProducts(){
  table('products',(scan?.products||[]).map(p=>{
    const check=checkbox('',productSelected(p),{accessibilityLabel:'Select '+p.title,disabled:!!p.incomplete});
    check.addEventListener('change',()=>{setProduct(p,check.checked);selectionCount()});
    const name=stack([strong(p.title),sub(p.handle),...(p.incomplete?[element('s-badge','Incomplete',{tone:'warning'}),sub(p.incompleteReason||'')]:p.inventoryUnsupported?[sub(p.inventoryUnsupported)]:[])],{gap:'small-200',class:'resource-name'});
    return [stack([check,thumb(p.thumbnail,p.title),name],{direction:'inline',alignItems:'center',gap:'small'}),p.vendor||'—',p.productType||'—',p.variants,p.images];
  }));
  selectionCount();paginate('product-table',productPage,scan?.totalFiltered||0,50);visible('product-empty',!(scan?.products||[]).length);
}
async function renderScan(page=productPage){
  if(!scanId)return;
  const requestId=++productRequest;
  $('product-table').loading=true;
  const params=new URLSearchParams({page:String(page),q:value('search'),vendor:value('vendor-filter'),type:value('type-filter')});
  try{
    const next=await request('jobs/'+scanId+'?'+params);
    if(requestId!==productRequest||next.id!==scanId)return;
    if(next.status!=='complete')throw Error('Source scan is not available.');
    scan=next;productPage=next.page||page;renderProducts();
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
    c.addEventListener('change',()=>{if(c.checked)s.selected.add(x.id);else s.selected.delete(x.id);resourceCount(def.key)});
    const name=stack([strong(def.label(x)),sub(def.key==='assets'?(x.device||'Image'):def.detail(x))],{gap:'small-200',class:'resource-name'});
    const title=stack([c,...(def.key==='assets'?[thumb(x.url,def.label(x))]:[]),name],{direction:'inline',alignItems:'center',gap:'small'});
    return [title,def.key==='assets'?(def.detail(x)||'Homepage image'):def.key==='collections'?x.handle:(x.handle||'Menu'),button('View details',()=>showResource(def,x))];
  }));
  paginate('resource-table-'+def.key,s.page,filtered.length,size);resourceCount(def.key);
  const empty=$('resource-empty-'+def.key);empty.hidden=!!filtered.length;
}
function showResource(def,x){
  const children=[strong(def.label(x)),paragraph(def.detail(x)||'')];
  if(def.key==='assets'){
    children.push(thumb(x.url,def.label(x)),sub(x.url),paragraph('Source link: '+(x.link||'Not specified')));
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
    if(!items.length)continue;
    const section=element('s-section',null,{heading:def.title,padding:'none'});
    const t=element('s-table',null,{id:'resource-table-'+def.key,paginate:true});
    const search=element('s-search-field',null,{label:'Search '+def.title.toLowerCase(),placeholder:'Search '+def.title.toLowerCase()});
    search.addEventListener('input',()=>{const s=resourceState[def.key];s.query=String(search.value||'');s.page=1;renderResource(def)});
    const counter=element('s-text',null,{id:'resource-count-'+def.key,type:'strong'});
    const select=button('Select all',async()=>{const s=resourceState[def.key];s.selected=new Set(s.items.map(x=>x.id));renderResource(def)});
    const clear=button('Clear',async()=>{resourceState[def.key].selected.clear();renderResource(def)});
    const filters=element('s-box',null,{slot:'filters',padding:'base'});
    filters.append(stack([paragraph(def.description),search,stack([counter,stack([select,clear],{direction:'inline'})],{direction:'inline',alignItems:'center',justifyContent:'space-between'})],{gap:'base'}));t.append(filters);
    const header=element('s-table-header-row');header.append(element('s-table-header',def.title,{listSlot:'primary'}),element('s-table-header','Details',{listSlot:'secondary'}),element('s-table-header','Action'));
    t.append(header,element('s-table-body',null,{id:'resource-body-'+def.key}));
    section.append(t,element('s-box',paragraph('No matching records.'),{id:'resource-empty-'+def.key,padding:'base',hidden:true}));root.append(section);
    pagination('resource-table-'+def.key,async()=>{resourceState[def.key].page=Math.max(1,resourceState[def.key].page-1);renderResource(def)},async()=>{resourceState[def.key].page++;renderResource(def)});
    renderResource(def);
  }
}
function resetRules(){
  maps=Object.fromEntries(Object.keys(mappingNames).map(k=>[k,{}]));
  for(const key of Object.keys(fieldNames))$('f-'+key).checked=!['inventory','cost','metafields'].includes(key);
  for(const key of Object.keys(variantNames))$('vf-'+key).checked=key!=='shipping';
  $('woo-demo').checked=false;$('mode').value='skip';$('image-mode').value='preserve';$('price').value='0';$('fx').value='1';$('sku').value='';$('automated-collections').checked=false;$('title-field').checked=false;$('rights').checked=false;$('currency').checked=false;$('presets').value='';$('preset-name').value='';
  updateRuleAvailability();
}
async function startSelection(job){
  scanId=job.id;scan=job;selectedAll=true;selected.clear();excluded.clear();productPage=1;
  $('search').value='';$('vendor-filter').value='';$('type-filter').value='';
  show('selection-panel');filterOptions(job);setupResources(job);resetRules();
  text('scan-source',job.source);
  stats('stats',[['Products',job.counts.products],['Variants',job.counts.variants],['Images',job.counts.images],['Collections',job.counts.collections],['Brands',job.counts.brands],['Product types',job.counts.types],['Storefront images',job.counts.assets],['Menus',job.counts.menus]]);
  visible('scan-warnings',!!job.warnings?.length);text('scan-warning-text',amount(job.warnings?.length)+' scan notes. Review what was discovered and what may be unavailable.');
  await renderScan(1);
}
function updateRuleAvailability(){
  const authorized=!!scan?.sourceShop||scan?.platform==='woocommerce';
  visible('woo-demo',scan?.platform==='woocommerce');
  $('f-inventory').disabled=!authorized||!checked('f-variants');
  $('f-cost').disabled=!authorized||!checked('f-variants');
  $('f-metafields').disabled=!scan?.metadataScanned;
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
  show('config-panel');banner('config-notice');updateRuleAvailability();renderMappings();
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
  row.append(from,to,remove);$('mapping-rows').append(row);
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
  maps[mappingKey]=Object.fromEntries(entries);closeModal('mapping-modal');renderMappings();
}
function rules(){
  const fields=Object.keys(fieldNames).filter(k=>checked('f-'+k)&&!$('f-'+k).disabled);
  const pricePct=Number(value('price')),fxRate=Number(value('fx'));
  if(!Number.isFinite(pricePct)||pricePct< -100||pricePct>10000)throw Error('Price adjustment must be between −100 and 10,000%.');
  if(!Number.isFinite(fxRate)||fxRate<=0||fxRate>1000000)throw Error('Enter a valid positive currency multiplier.');
  return {fields,mode:value('mode'),pricePct,fxRate,variantFields:Object.keys(variantNames).filter(k=>checked('vf-'+k)&&!$('vf-'+k).disabled),automatedCollections:checked('automated-collections'),skuPrefix:value('sku'),title:checked('title-field'),rights:checked('rights'),currencyConfirmed:checked('currency'),products:selectedAll?'all':[...selected],excludedProducts:[...excluded],collections:selectedResources('collections'),assets:selectedResources('assets'),menus:selectedResources('menus'),imageMode:value('image-mode'),...maps};
}
async function buildPreview(){
  if(previewBusy)return;banner('config-notice');
  try{
    const config=rules();
    if(!config.rights)throw Error('Confirm that you have permission to reuse the selected data.');
    if((config.fields.includes('variants')||config.fields.includes('cost'))&&!config.currencyConfirmed)throw Error('Confirm the source and destination currencies before importing prices or costs.');
    previewBusy=true;const data=await request('preview',{scanId,rules:config,demo:scan?.platform==='woocommerce'&&checked('woo-demo')});await poll(data.id);
  }catch(e){banner('config-notice',errorMessage(e),'critical')}finally{previewBusy=false}
}
function loadPreset(){
  const p=presets.find(x=>x.name===value('presets'));if(!p)return;const r=p.rules||{};
  for(const k of Object.keys(fieldNames))$('f-'+k).checked=r.fields?.includes(k)||false;
  for(const k of Object.keys(variantNames))$('vf-'+k).checked=(r.variantFields||['price','compareAtPrice','sku','barcode']).includes(k);
  $('mode').value=r.mode||'skip';$('price').value=String(r.pricePct??0);$('fx').value=String(r.fxRate??1);$('sku').value=r.skuPrefix||'';$('automated-collections').checked=!!r.automatedCollections;$('image-mode').value=r.imageMode||'preserve';$('title-field').checked=!!r.title;
  for(const key of Object.keys(mappingNames))maps[key]=r[key]&&typeof r[key]==='object'?{...r[key]}:{};
  $('rights').checked=false;$('currency').checked=false;updateRuleAvailability();renderMappings();toast('Preset loaded. Review the rules before continuing.');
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
  preview=job;show('preview-panel');text('preview-source',job.source);text('preview-destination',me.shop);
  stats('preview-counts',previewMetrics(job.counts));
  text('preview-summary',(job.demo?'Demo · ':'')+amount(job.totalOperations)+' planned operations · '+amount(job.conflicts?.length)+' conflicts excluded · Destination currency '+(job.destinationCurrency||'unknown')+'. New products remain drafts.');
  visible('preview-warning',!!(job.warnings?.length||job.conflicts?.length));
  text('preview-warning-text',amount(job.conflicts?.length)+' conflicts and '+amount(job.warnings?.length)+' notes. Review these before confirming.');
  visible('schedule-create',!!job.sourceShop);visible('back',!!scanId&&scanId===job.scanId);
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
  if(!preview)return;
  const id=preview.id;
  confirm('Confirm import','Apply '+amount(preview.totalOperations)+' reviewed operations to '+me.shop+'? New products will be drafts. Selected existing fields may change. Rollback is limited to supported existing-product fields.','Start import',async()=>{const r=await request('import',{previewId:id,confirm:true});void poll(r.id).catch(handleError)});
}
function renderResult(job){
  report=job;resultPage=1;rollbackIds.clear();text('rollback','Rollback selected changes');$('result-search').value='';$('result-filter').value='';show('result-panel');
  text('result-heading',kindLabels[job.kind]||'Import results');setBadge('result-status',job.status);
  const records=job.result?.records||[];
  stats('result-counts',[['Verified',records.filter(r=>r.status==='verified').length],['Submitted',records.filter(r=>r.status==='submitted').length],['Needs review',records.filter(r=>r.status==='review_required').length],['Skipped',records.filter(r=>r.status==='skipped').length]]);
  text('result-summary',amount(records.length)+' reported records. Submitted files or automated collections may still be processing in Shopify. Verified indicates supported destination checks passed.');
  visible('resume-import',!!job.resumable);visible('content-pack',records.some(r=>r.kind==='asset'&&r.fileUrl));visible('rollback',job.kind==='import'&&records.some(r=>r.rollback));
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
      stack([strong(s.name),sub(s.source+' · Every '+s.interval_minutes+' minutes')],{gap:'small-200'}),
      badge(s.enabled?'enabled':'paused'),s.enabled?date(s.next_at):'—',
      stack([button(s.enabled?'Pause':'Enable',async()=>{await request('schedules/state',{id:s.id,enabled:!s.enabled});await renderSchedules();toast(s.enabled?'Schedule paused':'Schedule enabled')}),
        button('Run preview',async()=>{await request('schedules/run',{id:s.id});await renderSchedules();toast('Preview requested')},{disabled:!s.enabled}),
        ...(s.last_job?[button('Latest preview',()=>openJob(s.last_job))]:[])],{direction:'inline',gap:'small-200'})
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
  for(const id of ['config-back-bottom','config-back'])$(id).addEventListener('click',e=>{e.preventDefault();show('selection-panel')});
  for(const id of ['selection-source','selection-back'])$(id).addEventListener('click',e=>{e.preventDefault();show('source-panel')});
  $('preview-back-link').addEventListener('click',e=>{e.preventDefault();if(scanId&&scanId===preview?.scanId)showConfig();else go('/history').catch(handleError)});
  action('back',async()=>showConfig());
  action('select-all',async()=>{selectedAll=true;selected.clear();excluded.clear();renderProducts()});
  action('clear',async()=>{selectedAll=false;selected.clear();excluded.clear();renderProducts()});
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
  action('create-schedule',async()=>{const name=value('schedule-name').trim(),intervalMinutes=Number(value('schedule-interval')),id=preview?.id;if(!name||!Number.isInteger(intervalMinutes)||intervalMinutes<60||intervalMinutes>10080)throw Error('Enter a schedule name and interval between 60 and 10,080 minutes.');confirm('Schedule recurring previews','StoreClone will scan the authorized source and prepare recurring previews. Each import still requires explicit confirmation.','Enable schedule',async()=>{await request('schedules/create',{previewId:id,name,intervalMinutes,confirm:true});toast('Schedule enabled');await go('/schedules')})});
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
async function start(){
  // Do not read/write custom element properties before Polaris has defined them.
  const names=['s-page','s-section','s-button','s-select','s-option','s-checkbox','s-text-field','s-table','s-modal','s-number-field','s-search-field','s-url-field','s-badge'];
  let timer;
  try{await Promise.race([Promise.all(names.map(n=>customElements.whenDefined(n))),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Shopify UI components could not load. Reload the app in Shopify Admin.')),15000)})])}
  catch(e){const main=$('app');main.replaceChildren(element('p',errorMessage(e)));return}finally{clearTimeout(timer)}
  attachNav();initActions();await boot();
}
start().catch(e=>{text('startup-error',errorMessage(e));show('error-panel')});
