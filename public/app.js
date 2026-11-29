const $=id=>document.getElementById(id);
let me,scanId,previewId,scan,report,selectedAll=true,selected=new Set(),excluded=new Set(),page=1,previewPage=1,activeJob=null,runToken=0,presets=[];
const fieldNames={description:'Description',vendor:'Brand / vendor',type:'Product type',tags:'Tags',category:'Shopify taxonomy (when known or mapped)',seo:'SEO (when known)',variants:'Variants, prices, SKU and barcode',images:'Product and collection images',inventory:'Exact stock (authorized source; compare-and-swap on existing)',cost:'Cost (authorized source)',metafields:'Portable metafields (authorized metadata scan)'};
const variantNames={price:'Price',compareAtPrice:'Compare-at price',sku:'SKU',barcode:'Barcode',shipping:'Shipping, weight, tax and stock policy (when available)'};
const maps=['vendorMap','typeMap','categoryMap','collectionMap','locationMap'];
const panels=['source-panel','selection-panel','preview-panel','result-panel','wait-panel','history-panel','schedule-panel','woo-extra-panel','woo-extra-review'];
function element(tag,text,cls){const e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e}
function show(id,step){for(const p of panels)$(p).hidden=p!==id;for(let i=1;i<=4;i++)$('step'+i).classList.toggle('current',i===step);window.scrollTo({top:0,behavior:'instant'})}
function notice(text,error=false){$('notice').textContent=text;$('notice').classList.toggle('error',error)}
async function request(path,data){
  if(!window.shopify?.idToken)throw Error('Open StoreClone inside Shopify Admin.');
  const token=await window.shopify.idToken();
  const res=await fetch('/api/'+path,{method:data===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
  const result=await res.json();if(!res.ok)throw Error(result.error||'Request failed');return result;
}
function action(id,fn){$(id).addEventListener('click',async e=>{e.preventDefault();try{notice('');$(id).disabled=true;await fn()}catch(err){notice(err.message,true)}finally{$(id).disabled=false}})}
function form(id,fn){$(id).addEventListener('submit',async e=>{e.preventDefault();const btn=$(id).querySelector('button[type=submit]');try{btn.disabled=true;notice('');await fn()}catch(err){notice(err.message,true)}finally{btn.disabled=false}})}
function checkbox(id,label,checked=false){const l=element('label',null,'check'),i=element('input');i.type='checkbox';i.id=id;i.checked=checked;l.append(i,document.createTextNode(label));return l}
function stats(target,counts){$(target).replaceChildren(...Object.entries(counts).map(([k,v])=>{const d=element('div',null,'stat');d.append(element('strong',v.toLocaleString()),element('span',k.replace(':',' · ')));return d}))}
function table(target,rows){$(target).replaceChildren(...rows.map(row=>{const tr=element('tr');for(const val of row){const td=element('td');if(val instanceof Node)td.append(val);else td.textContent=String(val??'');tr.append(td)}return tr}))}
async function refreshMe(){me=await request('me');$('shop').textContent=me.shop;$('destination').textContent=me.shop;$('source-shop').replaceChildren(new Option('Public URL mode',''),...me.sources.map(s=>new Option(s,s)));$('locations').textContent=JSON.stringify(me.locations,null,2);$('destination-switch').hidden=!me.destinations?.length;$('destination-select').replaceChildren(new Option(me.shop+' (current)',me.shop),...(me.destinations||[]).map(s=>new Option(s,s)))}
async function loadPresets(){presets=(await request('presets')).presets;$('presets').replaceChildren(new Option('Load preset',''),...presets.map(p=>new Option(p.name,p.name)))}
async function poll(id,step,onDone){
  const current=++runToken;activeJob=id;show('wait-panel',step);
  while(current===runToken){
    const job=await request('jobs/'+id);$('wait-title').textContent=job.kind==='woo_history_preview'?'Scanning additional WooCommerce data':job.kind==='woo_history_import'?'Migrating approved historical records':job.kind==='scan'?'Discovering source catalog':job.kind==='preview'?'Preparing conflict-safe preview':'Submitting approved changes';
    $('wait-detail').textContent=job.status+(job.kind.startsWith('woo_history_')?' · '+Object.values(job.result?.counts||{}).reduce((a,b)=>a+b,0)+' records tracked':job.completed!=null?' · '+job.completed+' checkpointed':job.result?.records?' · '+job.result.records.length+' processed':'');
    $('cancel').disabled=!['queued','running'].includes(job.status);
    if(!['queued','running','stopping'].includes(job.status)){activeJob=null;await onDone(job);return}
    await new Promise(r=>setTimeout(r,1500));
  }
}
function requireComplete(j){if(j.status!=='complete'){show('source-panel',1);throw Error(j.result?.error||'Job ended: '+j.status)}}
function chooseList(target,items,allId,asset=false){
  const all=$(allId);$(target).replaceChildren(...items.map((x,i)=>{const l=checkbox(target+'-'+i,x.title||x.alt||x.url,all.checked);const input=l.querySelector('input');input.dataset.record=x.id;
    if(asset){l.classList.add('asset');let host='';try{host=new URL(x.url).hostname}catch{}if(host==='cdn.shopify.com'||host.endsWith('.myshopify.com')){const img=element('img');img.src=x.url;img.alt='';img.loading='lazy';l.insertBefore(img,l.lastChild)}l.append(element('small',[x.group,x.device,x.heading,x.cta,x.link].filter(Boolean).join(' · ')));}else l.append(element('small',x.members!=null?' · '+x.members+' products':' · '+(x.items?.length||0)+' top-level links'));
    return l}));
  all.onchange=()=>$(target).querySelectorAll('input').forEach(c=>c.checked=all.checked);
}
async function renderScan(){
  scan=await request('jobs/'+scanId+'?page='+page+'&q='+encodeURIComponent($('search').value));
  stats('stats',scan.counts);$('page').textContent='Page '+scan.page+' of '+Math.max(1,Math.ceil(scan.totalFiltered/50));
  $('prev').disabled=page===1;$('next').disabled=page*50>=scan.totalFiltered;
  table('products',scan.products.map(p=>{const input=element('input');input.type='checkbox';input.checked=!p.incomplete&&(selectedAll?!excluded.has(p.id):selected.has(p.id));input.disabled=!!p.incomplete;input.setAttribute('aria-label','Select '+p.title);
    input.onchange=()=>{if(selectedAll){if(input.checked)excluded.delete(p.id);else excluded.add(p.id)}else{if(input.checked)selected.add(p.id);else selected.delete(p.id)};selectionCount()};
    const title=element('div',p.title);title.append(element('small',p.handle+(p.incomplete?' · '+(p.incompleteReason||'incomplete'):p.inventoryUnsupported?' · '+p.inventoryUnsupported:'')));return [input,title,p.vendor,p.productType,p.variants,p.images]}));
  selectionCount();
}
function selectionCount(){$('selection-count').textContent=selectedAll?(scan.counts.products-excluded.size)+' selected (all minus exclusions)':selected.size+' selected'}
async function startSelection(job){
  requireComplete(job);scanId=job.id;selectedAll=true;selected.clear();excluded.clear();page=1;$('search').value='';show('selection-panel',2);
  await renderScan();chooseList('collections',scan.collections,'all-collections');chooseList('assets',scan.assets,'all-assets',true);chooseList('menus',scan.menus||[],'all-menus');
  $('source-locations').textContent=JSON.stringify(scan.locations,null,2);
  const woo=scan.platform==='woocommerce';
  $('source-currency').textContent='Source: '+scan.source+' · Currency: '+(scan.currency||'Not available');
  $('woo-stock').hidden=!woo;$('woo-demo-option').hidden=!woo;$('woo-demo').checked=false;
  $('woo-location').replaceChildren(new Option('Select a location',''),...me.locations.map(l=>new Option(l.name,l.id)));
  for(const k of ['cost','metafields']){$('f-'+k).disabled=false;if(woo)$('f-'+k).checked=false}
  $('rights').checked=false;$('currency').checked=false;
  notice(scan.warnings.slice(0,4).join(' '));
}
function selectedList(target){return [...$(target).querySelectorAll('input:checked')].map(c=>c.dataset.record)}
function rules(){
  const output={fields:Object.keys(fieldNames).filter(k=>$('f-'+k).checked&&!$('f-'+k).disabled),mode:$('mode').value,pricePct:Number($('price').value),fxRate:Number($('fx').value),variantFields:Object.keys(variantNames).filter(k=>$('vf-'+k).checked),automatedCollections:$('automated-collections').checked,skuPrefix:$('sku').value,title:$('title-field').checked,rights:$('rights').checked,currencyConfirmed:$('currency').checked,products:selectedAll?'all':[...selected],excludedProducts:[...excluded],collections:selectedList('collections'),assets:selectedList('assets'),menus:selectedList('menus'),imageMode:$('image-mode').value};
  for(const k of maps)output[k]=JSON.parse($('map-'+k).value||'{}');
  if(scan?.platform==='woocommerce'&&output.fields.includes('inventory')&&scan.locations.length){if(!$('woo-location').value)throw Error('Select a destination location for WooCommerce inventory');output.locationMap={'woo:stock':$('woo-location').value}}
  return output;
}
async function renderPreview(job){requireComplete(job);previewId=job.id;$('preview-heading').textContent=job.demo?'Review demo migration':'Review the proposed changes';previewPage=job.page||1;$('preview-page').textContent='Page '+previewPage+' of '+Math.max(1,Math.ceil((job.totalOperations||0)/100));$('preview-prev').disabled=previewPage<=1;$('preview-next').disabled=previewPage*100>=job.totalOperations;$('schedule-create').hidden=!job.sourceShop;show('preview-panel',3);stats('preview-counts',job.counts);
  $('warnings').replaceChildren(...[...job.conflicts.map(x=>x.title+': '+x.reason),...job.warnings].slice(0,100).map(x=>element('p',x,'warning')));
  table('operations',job.operations.map(o=>[o.kind+' · '+o.action,o.title,[...o.fields,o.variantUpdates?o.variantUpdates+' variant updates':'',o.members?o.members+' memberships':'',o.metafields?o.metafields+' metafields':'',o.appendImages?o.appendImages+' images to append':'',o.changes?'Before / after: '+JSON.stringify(o.changes):''].filter(Boolean).join(', ')]));
  notice('Destination: '+me.shop+' · Currency: '+job.destinationCurrency+' · '+job.conflicts.length+' conflicts excluded. Review the fields and counts before confirming.');
}
function renderResult(job){
  if(job.kind.startsWith('woo_history_'))return renderWooHistory(job);
  report=job;show('result-panel',4);$('resume-import').hidden=!job.resumable;const records=job.result?.records||[];
  $('result-summary').textContent=job.status+' · '+records.filter(r=>r.status==='verified').length+' verified · '+records.filter(r=>r.status==='submitted').length+' submitted · '+records.filter(r=>r.status==='review_required').length+' require review. Submitted media may still be processing in Shopify.';
  $('content-pack').hidden=!records.some(r=>r.kind==='asset'&&r.fileUrl);
  $('rollback').hidden=job.kind!=='import'||!records.some(r=>r.rollback);
  table('results',records.map(r=>{const input=element('input');input.type='checkbox';input.disabled=!r.rollback;input.dataset.rollbackId=r.id||'';input.setAttribute('aria-label','Roll back '+r.title);return [input,r.status,r.title,r.error||r.id||'']}));
  if(job.result?.error)notice(job.result.error,true);
}
for(const [k,v] of Object.entries(fieldNames))$('fields').append(checkbox('f-'+k,v,!['inventory','cost','metafields'].includes(k)));
for(const [k,v] of Object.entries(variantNames))$('variant-fields').append(checkbox('vf-'+k,v,k!=='shipping'));
for(const k of maps){const l=element('label',k.replace('Map',' mapping'));l.htmlFor='map-'+k;const t=element('textarea');t.id='map-'+k;t.value='{}';$('mappings').append(l,t)}
function updateSourcePlatform(){
  const woo=$('source-platform').value==='woocommerce';
  $('woo-connection').hidden=!woo;$('shopify-source-options').hidden=woo;$('shopify-pairing').hidden=woo;
  $('source-label').textContent=woo?'WooCommerce store URL':'Public Shopify URL';
  $('source').placeholder=woo?'https://yourstore.com':'https://example.myshopify.com';
  $('woo-key').required=woo;$('woo-secret').required=woo;$('source').required=woo;
  $('scan-submit').textContent=woo?'Connect and scan':'Scan store';
  if(!woo){$('woo-key').value='';$('woo-secret').value=''}
}
$('source-platform').addEventListener('change',updateSourcePlatform);
updateSourcePlatform();
form('scan-form',async()=>{
  const woo=$('source-platform').value==='woocommerce';
  let r;
  try{
    r=await request('scan',woo?{platform:'woocommerce',url:$('source').value,consumerKey:$('woo-key').value,consumerSecret:$('woo-secret').value,media:$('media').checked}:{url:$('source').value,sourceShop:$('source-shop').value||undefined,media:$('media').checked,metafields:$('scan-metafields').checked});
  }finally{if(woo){$('woo-key').value='';$('woo-secret').value=''}}
  await poll(r.id,1,startSelection);
});
form('rules-form',async()=>{
  const config=rules();
  const r=await request('preview',{scanId,rules:config,demo:scan?.platform==='woocommerce'&&$('woo-demo').checked});await poll(r.id,3,renderPreview);
});
action('select-all',async()=>{selectedAll=true;excluded.clear();selected.clear();await renderScan()});
action('clear',async()=>{selectedAll=false;selected.clear();excluded.clear();await renderScan()});
action('prev',async()=>{page=Math.max(1,page-1);await renderScan()});action('next',async()=>{page++;await renderScan()});
let timer;$('search').addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>{page=1;renderScan().catch(e=>notice(e.message,true))},300)});
action('generate',async()=>{const r=await request('link/create',{destination:$('link-destination').value.trim()});$('pair-code').textContent=r.code+' (valid for 10 minutes)'});
action('claim',async()=>{const r=await request('link/claim',{code:$('link-code').value.trim()});await refreshMe();notice('Connected '+r.source)});
action('revoke',async()=>{await request('link/revoke',{shop:$('revoke-shop').value.trim()});await refreshMe();notice('Connection revoked')});
action('save-preset',async()=>{await request('presets',{name:$('preset-name').value,rules:rules()});await loadPresets();notice('Preset saved')});
$('presets').addEventListener('change',()=>{const p=presets.find(p=>p.name===$('presets').value);if(!p)return;const r=p.rules;for(const k of Object.keys(fieldNames))$('f-'+k).checked=r.fields?.includes(k);$('mode').value=r.mode;$('price').value=r.pricePct;$('fx').value=r.fxRate??1;for(const k of Object.keys(variantNames))$('vf-'+k).checked=(r.variantFields||['price','compareAtPrice','sku','barcode']).includes(k);$('automated-collections').checked=!!r.automatedCollections;$('image-mode').value=r.imageMode||'preserve';$('sku').value=r.skuPrefix||'';$('title-field').checked=!!r.title;for(const k of maps)$('map-'+k).value=JSON.stringify(r[k]||{},null,2);$('rights').checked=false;$('currency').checked=false;notice('Rules loaded; current record selection preserved.')});
action('back',async()=>show('selection-panel',2));action('review-confirm',async()=>$('confirm-dialog').showModal());
action('dismiss',async()=>$('confirm-dialog').close());
action('execute',async()=>{$('confirm-dialog').close();const r=await request('import',{previewId,confirm:true});await poll(r.id,4,renderResult)});
action('cancel',async()=>{if(activeJob){const r=await request('cancel',{id:activeJob});notice(r.cancelled?'Stop requested; any in-flight record will finish or be marked for review.':'Job is no longer stoppable')}});
action('download',async()=>{if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=element('a');a.href=url;a.download='storeclone-'+report.id+'.json';a.click();URL.revokeObjectURL(url)});
action('content-pack',async()=>{const records=report?.result?.records||[];const assets=records.filter(r=>r.kind==='asset'&&r.fileUrl).map(r=>({fileId:r.id,url:r.fileUrl,...r.assetMetadata}));const packageData={version:1,destination:me.shop,instructions:'Use the StoreClone slider app block in an unpublished theme. Select the imported files by ID/URL, group desktop/mobile images, and verify destination CTA links before publishing.',assets,menus:records.filter(r=>r.kind==='menu')};const url=URL.createObjectURL(new Blob([JSON.stringify(packageData,null,2)],{type:'application/json'}));const a=element('a');a.href=url;a.download='storeclone-content-'+report.id+'.json';a.click();URL.revokeObjectURL(url)});
action('rollback',async()=>{const ids=[...$('results').querySelectorAll('input:checked:not(:disabled)')].map(i=>i.dataset.rollbackId);if(!ids.length)throw Error('Select at least one supported record');if(!window.confirm('Restore selected previous product values? Changes made after import will be protected.'))return;const r=await request('rollback',{importId:report.id,recordIds:ids,confirm:true});await poll(r.id,4,renderResult)});
action('restart',async()=>{runToken++;show('source-panel',1)});
action('history',async()=>{runToken++;show('history-panel',4);const r=await request('jobs');table('history-rows',r.jobs.map(j=>{const b=element('button','Open','secondary');b.onclick=async()=>{try{await poll(j.id,j.kind==='scan'?2:['preview','scheduled_preview'].includes(j.kind)?3:4,j.kind==='scan'?startSelection:['preview','scheduled_preview'].includes(j.kind)?renderPreview:renderResult)}catch(e){notice(e.message,true)}};return [j.kind,j.status,new Date(j.updated).toLocaleString(),b]}))});
action('close-history',async()=>show('source-panel',1));
action('preview-prev',async()=>renderPreview(await request('jobs/'+previewId+'?page='+Math.max(1,previewPage-1))));
action('preview-next',async()=>renderPreview(await request('jobs/'+previewId+'?page='+(previewPage+1))));
action('resume-import',async()=>{if(!window.confirm('Continue remaining operations? Uncertain operations will be excluded and marked for review.'))return;const r=await request('resume',{id:report.id,confirm:true});await poll(r.id,4,renderResult)});
action('switch-store',async()=>{const s=$('destination-select').value;if(s===me.shop)return;if(!(me.destinations||[]).includes(s))throw Error('Store not authorized');window.open('https://'+s+'/admin/apps/'+encodeURIComponent(me.appKey),'_blank','noopener,noreferrer')});
async function renderSchedules(){
  show('schedule-panel',1);const {schedules}=await request('schedules');
  $('schedule-list').replaceChildren(...schedules.map(s=>{const d=element('div',null,'warning');d.append(element('strong',s.name),element('p',s.source+' · '+s.interval_minutes+' minutes · '+(s.enabled?'Enabled':'Paused')+' · next '+new Date(s.next_at).toLocaleString()));const toggle=element('button',s.enabled?'Pause':'Enable','secondary');toggle.onclick=async()=>{try{await request('schedules/state',{id:s.id,enabled:!s.enabled});await renderSchedules()}catch(e){notice(e.message,true)}};d.append(toggle);const run=element('button','Run preview now','secondary');run.disabled=!s.enabled;run.onclick=async()=>{try{await request('schedules/run',{id:s.id});await renderSchedules();notice('Preview queued; open it from this page or import history.')}catch(e){notice(e.message,true)}};d.append(run);if(s.last_job){const open=element('button','Open latest preview','secondary');open.onclick=async()=>{try{await poll(s.last_job,3,renderPreview)}catch(e){notice(e.message,true)}};d.append(open)}return d}));
}
action('schedules',async()=>{runToken++;await renderSchedules()});
action('schedule-back',async()=>show('source-panel',1));
action('create-schedule',async()=>{if(!window.confirm('Schedule repeated source scans and change previews? Each import still requires confirmation.'))return;await request('schedules/create',{previewId,name:$('schedule-name').value,intervalMinutes:Number($('schedule-interval').value),confirm:true});await renderSchedules();notice('Schedule enabled.')});
let wooHistoryJob;
function renderWooHistory(job){
  wooHistoryJob=job;show('woo-extra-review',job.kind==='woo_history_preview'?3:4);
  $('woo-extra-title').textContent=job.kind==='woo_history_preview'?'Review additional data':'Additional migration results';
  stats('woo-extra-counts',job.result?.counts||{});
  $('woo-extra-reasons').replaceChildren(...(job.result?.reasons||[]).map(r=>element('p',r.entity+' · '+r.n+' · '+r.reason,'warning')));
  const exports=(job.entities||[]).filter(k=>['reviews','refund_archive'].includes(k));
  $('woo-extra-approve').hidden=job.kind!=='woo_history_preview'||job.status!=='complete'||exports.length>0;
  $('woo-export-actions').hidden=job.kind!=='woo_history_preview'||job.status!=='complete'||!exports.length;
  $('woo-export-buttons').replaceChildren(...exports.map(entity=>{let cursor=-1,part=1;const b=element('button','Download '+entity.replace('_',' ')+' · part 1','secondary');b.onclick=async()=>{try{b.disabled=true;const r=await request('woo-history/export',{previewId:job.id,entity,after:cursor,confirm:true});const url=URL.createObjectURL(new Blob([r.csv],{type:'text/csv;charset=utf-8'}));const a=element('a');a.href=url;a.download='storeclone-'+entity+'-'+part+'.csv';a.click();URL.revokeObjectURL(url);if(r.next===null){b.textContent='Export complete';return}cursor=r.next;part++;b.textContent='Download '+entity.replace('_',' ')+' · part '+part;b.disabled=false}catch(e){notice(e.message,true);b.disabled=false}};return b}));
  $('woo-extra-notifications').checked=false;
  $('woo-extra-resume').hidden=!job.resumable;
  if(job.result?.error)notice(job.result.error,true);
}
action('woo-extra-open',async()=>{
  if(!me)await refreshMe();
  $('woo-extra-url').value=$('source').value;
  $('woo-protected-options').hidden=!me.wooHistoryEnabled;$('woo-protected-note').hidden=!!me.wooHistoryEnabled;
  if(!me.wooHistoryEnabled){for(const k of ['customers','orders','reviews','refund_archive'])$('woo-extra-'+k).checked=false}
  show('woo-extra-panel',1);
});
action('woo-extra-back',async()=>show('source-panel',1));
action('woo-extra-close',async()=>show('source-panel',1));
form('woo-extra-form',async()=>{
  const entities=['customers','orders','coupons','pages','posts','redirects','reviews','refund_archive'].filter(k=>$('woo-extra-'+k).checked);
  if(!entities.length)throw Error('Select data to migrate');
  const scopes=[...new Set(entities.flatMap(k=>k==='orders'?['read_orders','write_orders','read_all_orders','read_customers','write_customers']:k==='customers'?['read_customers','write_customers']:k==='coupons'?['read_discounts','write_discounts']:['pages','posts'].includes(k)?['read_content','write_content']:[]))];
  if(!window.shopify?.scopes?.request)throw Error('Shopify optional scope authorization is unavailable');
  if(scopes.length)await window.shopify.scopes.request(scopes);
  const modified=$('woo-extra-modified').value;
  let response;
  try{response=await request('woo-history/preview',{entities,url:$('woo-extra-url').value,consumerKey:$('woo-extra-key').value,consumerSecret:$('woo-extra-secret').value,demo:$('woo-extra-demo').checked,rights:$('woo-extra-rights').checked,personalDataConsent:$('woo-extra-consent').checked,blogHandle:$('woo-extra-blog').value,modifiedAfter:modified?modified+':00Z':undefined})}
  finally{$('woo-extra-key').value='';$('woo-extra-secret').value=''}
  await poll(response.id,3,renderWooHistory);
});
action('woo-extra-confirm',async()=>{
  if(!$('woo-extra-notifications').checked)throw Error('Confirm that external automations are disabled');
  const response=await request('woo-history/import',{previewId:wooHistoryJob.id,confirm:true,notificationsDisabled:true});
  await poll(response.id,4,renderWooHistory);
});
action('woo-extra-resume',async()=>{
  if(!window.confirm('Resume remaining approved records? Uncertain writes will not be retried.'))return;
  const response=await request('resume',{id:wooHistoryJob.id,confirm:true});await poll(response.id,4,renderWooHistory);
});
Promise.all([refreshMe(),loadPresets()]).catch(e=>notice(e.message,true));
