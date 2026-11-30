import {translate} from './i18n.js';
import {render} from 'preact';
import {useEffect,useMemo,useRef,useState} from 'preact/hooks';
import {prepareImport} from './catalog.js';
import {importCatalog,readDestination,adminQuery,destinationLocations} from './admin.js';
import {connection,prepareWooImport} from './woo.js';
import {readState,savePreset,removePreset,safeSettings,beginSession,recoveryPlan,journalResults,unfinished,abandonPending,archiveDraft,resolveBlocked,MAX_BATCH} from './state.js';
import {nextBatch,mappingSuggestions,transformPlan,collectionsOnly} from './controls.js';
import {readHistory,normalizeHistory,migrationId,migrationPath,readRoute,migrationSummary,persistMigration,upsertMigration,selectCatalog,resourceStatus,filterResources,changeSelection,pageRows} from './workspace.js';
import {Migrations,SourceCatalogs,Settings,SourceForm,OptionsForm,MigrationDetail,Catalog,ResourceDetail,Review,Activity,Unavailable} from './pages.jsx';

import {FullMigration} from './FullMigration.jsx';

const defaultFields={images:true,description:true,vendor:true,tags:true,collections:true,metadata:true};
const runtime=()=>globalThis.shopify;
function toast(message,error=false){runtime()?.toast?.show(message,{isError:error})}
function loading(on){runtime()?.loading?.(on)}
function useRoute(){
  const [path,setPath]=useState(()=>window.location.pathname||'/');
  useEffect(()=>{
    const update=()=>setPath(window.location.pathname||'/');
    window.addEventListener('popstate',update);
    const onClick=e=>{if(e.defaultPrevented||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;const target=(e.composedPath?.()||[e.target]).find(n=>typeof n?.getAttribute==='function'&&['s-link','s-button'].includes(String(n.localName||'').toLowerCase())&&n.getAttribute('href')?.startsWith('/'));if(!target)return;const href=target.getAttribute('href');if(target.hasAttribute('disabled')||target.disabled||target.getAttribute('target')==='_blank')return;e.preventDefault();go(href)};
    document.addEventListener('click',onClick);
    const nav=window.navigation;
    nav?.addEventListener?.('currententrychange',update);
    return ()=>{window.removeEventListener('popstate',update);document.removeEventListener('click',onClick);nav?.removeEventListener?.('currententrychange',update)};
  },[]);
  function go(path,replace=false){
    if(window.location.pathname!==path)window.history[replace?'replaceState':'pushState']({},'',path);
    setPath(path);
  }
  return [readRoute(path),go];
}
export default async()=>render(<StoreClone/>,document.body);

function StoreClone(){
  const [route,go]=useRoute();
  const [identity,setIdentity]=useState(null),[history,setHistory]=useState([]),[identityError,setIdentityError]=useState('');
  const [locations,setLocations]=useState([]),[locationError,setLocationError]=useState('');
  const [platform,setPlatform]=useState('shopify'),[source,setSource]=useState(''),[key,setKey]=useState(''),[secret,setSecret]=useState('');
  const [percentage,setPercentage]=useState('100'),[fx,setFx]=useState('1'),[stock,setStock]=useState(''),[demo,setDemo]=useState(false),[fields,setFields]=useState({...defaultFields});
  const [plan,setPlan]=useState(null),[activeId,setActiveId]=useState(null),[excluded,setExcluded]=useState(new Set()),[excludedCollections,setExcludedCollections]=useState(new Set());
  const [permission,setPermission]=useState(false),[currency,setCurrency]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[scanProgress,setScanProgress]=useState('');
  const [progress,setProgress]=useState(null),[results,setResults]=useState([]),[phase,setPhase]=useState('draft'),[storageWarning,setStorageWarning]=useState(false);
  const running=useRef(false),stop=useRef(false),checkpointed=useRef([]);
  const [saved,setSaved]=useState(null),[stateError,setStateError]=useState(''),[restoring,setRestoring]=useState(false),[collectionOnly,setCollectionOnly]=useState(false);
  const [markup,setMarkup]=useState('0'),[vendor,setVendor]=useState(''),[type,setType]=useState(''),[suggestions,setSuggestions]=useState(false);
  const [prefs,setPrefs]=useState({demo:false,percentage:'100',fields:{...defaultFields}});
  const activePlan=useMemo(()=>!plan?null:restoring||phase!=='draft'?plan:collectionOnly?collectionsOnly({...plan,collections:plan.collections.filter(c=>!excludedCollections.has(c.handle))}):selectCatalog(plan,excluded,excludedCollections,fields),[plan,excluded,excludedCollections,fields,restoring,phase,collectionOnly]);
  const selectionLocked=!!busy||phase!=='draft'||restoring||collectionOnly;
  function resetConsent(){setPermission(false);setCurrency(false)}
  function clearPlan(){setPlan(null);setActiveId(null);setExcluded(new Set());setExcludedCollections(new Set());setResults([]);setPhase('draft');setProgress(null);setError('');resetConsent()}
  function settings(){const input=source.trim();return safeSettings({source:/^https?:\/\//i.test(input)?input:'https://'+input,platform,percentage,fx,stock,demo,fields,markup,vendor,type,suggestions,collectionOnly})}
  function applySettings(c){setPlatform(c.platform);setSource(c.source);setPercentage(String(c.percentage));setFx(String(c.fx));setStock(c.stock||'');setDemo(c.demo);setFields({...defaultFields,...c.fields});setMarkup(String(c.markup||0));setVendor(c.vendor||'');setType(c.type||'');setSuggestions(!!c.suggestions);setCollectionOnly(!!c.collectionOnly);setKey('');setSecret('')}
  function showSaved(value){setSaved(value);setStateError('');setHistory(old=>{const records=value.history.map(r=>({...r,state:r.completed?(r.outcomes.review?'review':'complete'):'interrupted'}));const ids=new Set(records.map(r=>r.id));return [...records,...old.filter(r=>!ids.has(r.id))].sort((a,b)=>b.updated-a.updated).slice(0,30)})}
  async function refreshState(){try{const snapshot=await readState(adminQuery);showSaved(snapshot.value);return snapshot.value}catch(e){setStateError(e.message);return null}}
  async function manage(fn){if(running.current)return;running.current=true;setBusy('settings');setError('');try{const response=await fn();if(response?.value)showSaved(response.value);toast('Saved in Shopify')}catch(e){setError(e.message);toast(e.message,true);await refreshState()}finally{running.current=false;setBusy('')}}
  async function boot(){
    setIdentityError('');loading(true);
    try{
      const {shop}=await adminQuery('query HostedIdentity{shop{name myshopifyDomain currencyCode}}');
      setIdentity(shop);setHistory(normalizeHistory(await readHistory(runtime()?.storage,shop.myshopifyDomain)));await refreshState();
      try{const p=await runtime()?.storage?.get('storeclone:prefs:v1:'+shop.myshopifyDomain);if(p&&typeof p==='object')setPrefs({demo:p.demo===true,percentage:String(p.percentage||100),fields:{...defaultFields,...p.fields}})}catch{}
    }catch(e){setIdentityError(e.message||translate('unable_to_read'))}
    finally{loading(false)}
    try{setLocations(await destinationLocations());setLocationError('')}catch(e){setLocationError(translate('inventory_locations_could'))}
  }
  useEffect(()=>{void boot()},[]);
  // A new route does not recreate the migration engine or discard the scanned plan.
  useEffect(()=>{
    if(busy==='import'&&(route.page!=='activity'||route.id!==activeId)){stop.current=true;go(migrationPath(activeId,'activity'),true)}
    if(busy==='scan'&&route.page!=='options'){stop.current=true;go('/migrations/new/options',true)}
  },[route.page,busy,activeId]);
  useEffect(()=>()=>{stop.current=true;loading(false)},[]);
  function beginNew(record){
    if(running.current)return;
    clearPlan();setRestoring(false);setCollectionOnly(false);setMarkup('0');setVendor('');setType('');setSuggestions(false);
    if(saved?.active&&unfinished(saved.active)&&record?.id===saved.active.id){applySettings(saved.active.settings);setRestoring(true);go('/migrations/new');return}
    setSource(record?.source||'');setPlatform(record?.platform==='woocommerce'?'woocommerce':'shopify');setKey('');setSecret('');setStock('');setFx('1');setDemo(prefs.demo);setPercentage(prefs.percentage);setFields({...prefs.fields});go('/migrations/new');
  }
  function sourceChanged(value){if(restoring)return;setSource(value);setKey('');setSecret('');setError('')}
  function choosePlatform(value){if(restoring)return;setPlatform(value);setSource('');setKey('');setSecret('');setStock('');setFx('1');setError('')}
  function nextSource(){
    try{
      const input=source.trim(),u=new URL(/^https?:\/\//i.test(input)?input:'https://'+input);
      if(u.protocol!=='https:'||u.username||u.password)throw Error(translate('enter_a_public'));
      if(platform==='woocommerce')connection(u.href,key.trim(),secret.trim());
      setError('');go('/migrations/new/options');
    }catch(e){setError(e.message)}
  }
  async function storeRecord(record){
    setHistory(old=>upsertMigration(old,record));
    const ok=await persistMigration(runtime()?.storage,record);
    if(!ok)setStorageWarning(true);
    return ok;
  }
  async function scan(){
    if(running.current||!identity)return;
    running.current=true;stop.current=false;setBusy('scan');setError('');setScanProgress('');loading(true);
    try{
      const input=source.trim(),url=/^https?:\/\//i.test(input)?input:'https://'+input;
      const config=settings(),current=await refreshState();if(!current)throw Error(translate('shopify_migration_state'));
      const pct=Number(percentage);if(!Number.isInteger(pct)||pct<1||pct>100)throw Error(translate('enter_a_whole'));
      if(platform==='woocommerce'&&stock&&!locations.some(l=>l.id===stock))throw Error(translate('select_an_active'));
      const next=platform==='woocommerce'
        ?await prepareWooImport(connection(url,key.trim(),secret.trim()),{percentage:pct,fx:Number(fx),location:stock,demo,fields,onPage:(entity,n,total)=>setScanProgress(entity+': '+n+(total!=null?' / '+total:'')),stop:()=>stop.current},()=>readDestination(adminQuery,{inventory:!!stock}))
        :await prepareImport(url,demo?Math.min(pct,10):pct,readDestination);
      if(stop.current)throw Error(translate('scan_stopped_reconnect'));
      if(platform==='shopify'&&demo){next.demo=true;next.products=next.products.slice(0,20);next.collections=[]}
      const transformed={...transformPlan(next,config),mappingHints:mappingSuggestions(next)};
      const restore=restoring&&current.active;
      if(restoring&&!restore)throw Error(translate('saved_migration_no'));
      const scanned=restore?await recoveryPlan(current.active.settings.collectionOnly?collectionsOnly(transformed,{all:true}):transformed,current.active):transformed;
      const id=restore?current.active.id:migrationId();
      setPlan(scanned);setActiveId(id);setPhase('draft');setExcluded(new Set());setExcludedCollections(new Set());setResults([]);resetConsent();
      await storeRecord(migrationSummary(scanned,id,'draft',restore?journalResults(current.active):[]));
      go(migrationPath(id),true);toast('Source catalog scanned');
    }catch(e){setError(e instanceof TypeError?translate('could_not_read'):e.message||'Scan failed');toast(translate('source_scan_did'),true)}
    finally{running.current=false;setBusy('');setKey('');setSecret('');setScanProgress('');loading(false)}
  }
  function selectRows(kind,rows,include){
    if(selectionLocked)return;
    const setter=kind==='products'?setExcluded:setExcludedCollections;
    setter(old=>changeSelection(old,rows,include));resetConsent();
  }
  async function saveSelection(){
    if(!activePlan||selectionLocked)return;
    if(await storeRecord(migrationSummary(activePlan,activeId,'draft')))toast('Migration summary saved');
  }
  async function runImport(){
    if(running.current||!activePlan||!permission||!currency||!['draft','paused'].includes(phase)||activePlan.products.length+activePlan.collections.length>MAX_BATCH||(!restoring&&phase!=='paused'&&!activePlan.products.some(p=>p.input)&&!activePlan.collections.some(c=>c.input)))return;
    running.current=true;stop.current=false;setBusy('import');setError('');setPhase('running');loading(true);
    const immutable=activePlan,id=activeId,resume=restoring||phase==='paused';
    setPlan(immutable);checkpointed.current=results;
    setProgress([results.length,immutable.products.length+immutable.collections.length]);go(migrationPath(id,'activity'),true);
    try{
      const session=await beginSession(adminQuery,immutable,settings(),{resume,id});
      showSaved(session.state);checkpointed.current=session.prior;setResults(session.prior);
      await storeRecord(migrationSummary(immutable,id,'running',session.prior));
      const finished=await importCatalog(immutable,(done,total)=>setProgress([done,total]),adminQuery,{stop:()=>stop.current,prior:session.prior,claim:batch=>session.claim(batch),checkpoint:async(partial,batch)=>{await session.finish(batch);showSaved(session.state);checkpointed.current=partial;setResults(partial);await storeRecord(migrationSummary(immutable,id,'running',partial))},persistent:true,deduplicate:true});
      setResults(finished);
      const paused=unfinished(session.state.active);setRestoring(paused);showSaved(session.state);
      const state=paused?'paused':finished.some(x=>x.status==='review')?'review':'complete';
      setPhase(state);await storeRecord(migrationSummary(immutable,id,state,finished));toast(paused?'Migration paused':state==='review'?'Migration needs review':'Migration completed',state==='review');
    }catch(e){
      setError(e.message||translate('migration_stopped_generate'));setPhase('interrupted');
      // Keep previously checkpointed results, but never allow an uncertain batch to be replayed.
      setResults(checkpointed.current);await refreshState();await storeRecord(migrationSummary(immutable,id,'interrupted',checkpointed.current));toast(translate('migration_interrupted_review'),true)
    }finally{running.current=false;setBusy('');setProgress(null);loading(false)}
  }
  async function savePrefs(value){
    if(!identity)return;
    const pct=Number(value.percentage);
    if(!Number.isInteger(pct)||pct<1||pct>100){toast(translate('enter_a_percentage'),true);return false}
    try{const storage=runtime()?.storage;if(!storage?.set)throw Error('Storage unavailable');await storage.set('storeclone:prefs:v1:'+identity.myshopifyDomain,value);setPrefs(value);toast('Preferences saved');return true}catch{toast(translate('preferences_could_not'),true);return false}
  }
  async function inspectDestination(kind,id){
    try{
      const picked=await runtime()?.resourcePicker({type:kind,action:'select',multiple:false,selectionIds:id?[{id}]:[],...(kind==='product'?{filter:{variants:false}}:{})});
      if(!picked?.length)return;
      const match=picked[0];if(match?.id)window.open('shopify:admin/'+(kind==='product'?'products':'collections')+'/'+match.id.split('/').at(-1),'_blank');
    }catch(e){toast(translate('unable_to_open'),true)}
  }
  const viewRecord=history.find(r=>r.id===route.id);
  const isActive=!!activePlan&&route.id===activeId;
  const pending=saved?.active&&unfinished(saved.active);
  const headerWarning=<>{stateError&&<s-banner tone="critical">{stateError} <s-button disabled={!!busy} onClick={refreshState}>Refresh Shopify state</s-button></s-banner>}{pending&&busy!=='import'&&<s-banner tone="warning" heading="Unfinished migration"><s-text>{saved.active.origin} · {saved.active.rows.length}{translate('checkpointed_records_reconnect')}</s-text><s-stack direction="inline" gap="small"><s-button disabled={!!busy} onClick={()=>beginNew({id:saved.active.id})}>Load saved session</s-button><s-button disabled={!!busy} onClick={()=>manage(async()=>{const result=await abandonPending(adminQuery);clearPlan();setRestoring(false);go('/migrations');return result})}>{translate('close_pending_work')}</s-button></s-stack></s-banner>}{storageWarning&&<s-banner tone="warning">{translate('device_local_draft')}</s-banner>}</>;
  const presetProps={presets:saved?.presets||[],loadPreset:c=>{applySettings(c);setRestoring(false);go('/migrations/new')},saveNamedPreset:name=>manage(()=>savePreset(adminQuery,name,settings())),deletePreset:name=>manage(()=>removePreset(adminQuery,name))};
  const newBatch=()=>{if(selectionLocked)return;setExcluded(nextBatch(plan,250,saved?.blocked||[]));setExcludedCollections(new Set(plan.collections.map(c=>c.handle)));setCollectionOnly(false);resetConsent()};
  const onlyCollections=()=>{if(!plan||busy||phase!=='draft'||restoring)return;setCollectionOnly(true);setExcludedCollections(new Set());resetConsent()};
  const safety={saved,pending,archive:handle=>manage(()=>archiveDraft(adminQuery,handle)),clearBlock:r=>manage(()=>resolveBlocked(adminQuery,...r))};
  const context={go,beginNew,history,identity,plan,activePlan,activeId,phase,results,busy,progress,error,scanProgress,storageWarning,headerWarning,selectionLocked,excluded,excludedCollections,selectRows,saveSelection,permission,currency,setPermission,setCurrency,runImport,stop:()=>{stop.current=true},inspectDestination,newBatch,onlyCollections,collectionOnly,resetCollectionMode:()=>{setCollectionOnly(false);resetConsent()},blocked:!!stateError||!!pending&&!restoring,restoring,...safety};
  let page;
  if(identityError)page=<s-page heading="StoreClone"><s-banner tone="critical" heading={translate('store_access_unavailable')}>{identityError}</s-banner><s-button slot="primary-action" variant="primary" onClick={boot}>Retry</s-button></s-page>;
  else if(!identity)page=<s-page heading="Migrations"><s-section><s-spinner accessibilityLabel="Loading migrations"/></s-section></s-page>;
  else if(route.page==='index')page=<Migrations {...context}/>;
  else if(route.page==='catalogs')page=<SourceCatalogs {...context}/>;
  else if(['full-migration','incremental','cutover','migration-history'].includes(route.page))page=<FullMigration key={route.page} incremental={['incremental','cutover'].includes(route.page)} cutover={route.page==='cutover'} historyOnly={route.page==='migration-history'} identity={identity} locations={locations} onSettled={refreshState} catalogPending={!!pending} disabled={!!stateError||!!busy}/>;
  else if(route.page==='additional')page=<FullMigration key="targeted" targeted identity={identity} locations={locations} disabled={!!pending||!!stateError||!!busy}/>;
  else if(route.page==='settings')page=<Settings identity={identity} prefs={prefs} save={savePrefs} {...safety} busy={busy} error={error}/>;
  else if(route.page==='new')page=<SourceForm {...{go,platform,source,secret,setKey,setSecret,error}} consumerKey={key} choosePlatform={choosePlatform} setSource={sourceChanged} next={nextSource} restoring={restoring} {...presetProps}/>;
  else if(route.page==='options'&&(!source||platform==='woocommerce'&&(!key||!secret)&&busy!=='scan'))page=<SourceForm {...{go,platform,source,secret,setKey,setSecret,error}} consumerKey={key} choosePlatform={choosePlatform} setSource={sourceChanged} next={nextSource} restoring={restoring} {...presetProps}/>;
  else if(route.page==='options')page=<OptionsForm {...{go,platform,source,percentage,setPercentage,fx,setFx,stock,setStock,locations,locationError,demo,setDemo,fields,setFields,busy,error,scanProgress,scan}} stop={()=>{stop.current=true}} restoring={restoring} {...{markup,setMarkup,vendor,setVendor,type,setType,suggestions,setSuggestions}} {...presetProps}/>;
  else if(route.id&&isActive){
    if(route.handle)page=<ResourceDetail {...context} kind={route.page} handle={route.handle}/>;
    else if(['products','collections','images'].includes(route.page))page=<Catalog {...context} kind={route.page}/>;
    else if(route.page==='review')page=phase==='draft'?<Review {...context}/>:<Activity {...context}/>;
    else if(route.page==='activity')page=<Activity {...context}/>;
    else page=<MigrationDetail {...context}/>;
  }else if(route.id&&viewRecord)page=<MigrationDetail {...context} activePlan={null} record={viewRecord}/>;
  else page=<Unavailable go={go}/>;
  return <><s-app-nav><s-link href="/migrations">Migrations</s-link><s-link href="/catalogs">Source catalogs</s-link><s-link href="/full-migration">Full migration</s-link><s-link href="/incremental">Incremental migration</s-link><s-link href="/migration-history">{translate('run_history_heading')}</s-link><s-link href="/cutover">{translate('cutover_heading')}</s-link><s-link href="/additional">Additional data</s-link><s-link href="/settings">Settings</s-link></s-app-nav>{page}</>;
}
