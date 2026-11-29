import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {prepareImport} from './catalog.js';
import {importCatalog, readDestination, adminQuery,destinationLocations} from './admin.js';
import {connection,prepareWooImport} from './woo.js';
import {summarize,selectionPlan} from './workspace.js';
import {readState,savePreset,removePreset,safeSettings,beginSession,recoveryPlan,journalResults,unfinished,abandonPending,archiveDraft,resolveBlocked,MAX_BATCH} from './state.js';
import {matches,nextBatch,mappingSuggestions,transformPlan,collectionsOnly} from './controls.js';

const ROWS_PER_PAGE = 25;

export default async () => render(<StoreClone />, document.body);

function StoreClone() {
  const [source, setSource] = useState('');
  const [platform,setPlatform]=useState('shopify');
  const [key,setKey]=useState(''),[secret,setSecret]=useState(''),[fx,setFx]=useState('1');
  const [demo,setDemo]=useState(false),[stock,setStock]=useState(''),[locations,setLocations]=useState([]);
  const [fields,setFields]=useState({images:true,description:true,vendor:true,tags:true,collections:true});
  const [excluded,setExcluded]=useState(new Set()),[history,setHistory]=useState([]),[destination,setDestination]=useState('');
  const [screen,setScreen]=useState('migration'),[paused,setPaused]=useState(false),[scanProgress,setScanProgress]=useState('');
  const [saved,setSaved]=useState(null),[storeError,setStoreError]=useState(''),[restoring,setRestoring]=useState(false),[presetName,setPresetName]=useState('');
  const [markup,setMarkup]=useState('0'),[vendor,setVendor]=useState(''),[type,setType]=useState(''),[suggestions,setSuggestions]=useState(false),[archiveConfirm,setArchiveConfirm]=useState(false),[resolveConfirm,setResolveConfirm]=useState(false);
  const [includeCollections,setIncludeCollections]=useState(true),[collectionOnly,setCollectionOnly]=useState(false);
  const stop=useRef(false);
  async function refreshState(){try{const s=await readState(adminQuery);setSaved(s.value);setHistory(s.value.history);setStoreError('');return s.value}catch(e){setStoreError(e.message);return null}}
  useEffect(()=>{adminQuery('query HostedIdentity{shop{myshopifyDomain}}').then(({shop})=>setDestination(shop.myshopifyDomain)).catch(()=>{});void refreshState();destinationLocations().then(setLocations).catch(()=>{})},[]);
  const [percentage, setPercentage] = useState('100');
  const [plan, setPlan] = useState(null);
  const [permission, setPermission] = useState(false);
  const [currency, setCurrency] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [results, setResults] = useState(null);
  const running = useRef(false);

  function reset() {
    setPlan(null);setRestoring(false);setArchiveConfirm(false);setCollectionOnly(false);
    setExcluded(new Set());setPaused(false);setScanProgress('');
    setPermission(false);
    setCurrency(false);
    setError('');
    setProgress(null);
    setResults(null);
  }

  function settings(){const input=source.trim();const url=/^https?:\/\//i.test(input)?input:'https://'+input;return safeSettings({platform,source:url,percentage,fx,markup,vendor,type,suggestions,demo,stock,collectionOnly,fields})}
  function applySettings(c,resume=false){reset();setPlatform(c.platform);setSource(c.source);setPercentage(String(c.percentage));setFx(String(c.fx));setMarkup(String(c.markup||0));setVendor(c.vendor||'');setType(c.type||'');setSuggestions(!!c.suggestions);setDemo(c.demo);setStock(c.stock||'');setFields(c.fields);setIncludeCollections(c.fields.collections!==false);setCollectionOnly(!!c.collectionOnly);setKey('');setSecret('');setRestoring(resume);setScreen('migration')}
  async function control(fn){if(running.current)return;running.current=true;setBusy('settings');setError('');try{const result=await fn();if(result?.value){setSaved(result.value);setHistory(result.value.history);setStoreError('')}}catch(e){setError(e.message);await refreshState()}finally{running.current=false;setBusy('')}}
  async function preview() {
    if (running.current) return;
    running.current = true;
    const resume=restoring,only=collectionOnly;reset();setRestoring(resume);setCollectionOnly(only);if(!resume)setIncludeCollections(true);
    setBusy('preview');stop.current=false;
    try {
      const config=settings(),url=config.source;
      const current=await refreshState();if(!current)throw Error('Shopify migration state is unavailable. Check app permissions before continuing.');
      const next=platform==='woocommerce'?await prepareWooImport(connection(url,key.trim(),secret.trim()),{percentage:Number(percentage),fx:Number(fx),location:stock,demo,fields,onPage:(entity,n,total)=>setScanProgress(entity+': '+n+(total!=null?' / '+total:'')),stop:()=>stop.current},()=>readDestination(adminQuery,{inventory:!!stock})):await prepareImport(url,Number(demo?Math.min(Number(percentage),10):percentage),readDestination);
      if(platform==='shopify'&&demo){next.demo=true;const keep=new Set(next.products.slice(0,20).map(p=>p.handle));next.products=next.products.filter(p=>keep.has(p.handle));next.collections=[]}
      const hints=mappingSuggestions(next);const transformed={...transformPlan(next,config),mappingHints:hints};
      if(resume){if(!current.active)throw Error('The saved migration is no longer available.');const restored=await recoveryPlan(current.active.settings.collectionOnly?collectionsOnly(transformed,{all:true}):transformed,current.active);setPlan(restored);setResults(journalResults(current.active).filter(r=>r.status!=='retryable'));setPaused(true);setRestoring(true);setIncludeCollections(true)}else {setPlan(transformed);setCollectionOnly(false);}
    } catch (failure) {
      const message = failure instanceof TypeError ? 'Could not read the source. Check the URL and confirm the storefront allows public catalog access.' : failure.message;
      setError(message);
    } finally {
      running.current = false;
      setBusy('');setKey('');setSecret('');setScanProgress('');
    }
  }

  async function runImport() {
    if (running.current || busy || !plan || !permission || !currency || results&&!paused) return;
    const activePlan=restoring||paused?plan:collectionOnly?collectionsOnly(plan):selectionPlan(plan,excluded,includeCollections&&fields.collections!==false);
    running.current = true;
    setBusy('import');
    setError('');
    stop.current=false;setPaused(false);setProgress([results?.length||0,activePlan.products.length+activePlan.collections.length]);
    try {
      const session=await beginSession(adminQuery,activePlan,settings(),{resume:restoring||paused});
      setSaved(session.state);setHistory(session.state.history);setRestoring(true);setPlan(activePlan);
      const finished=await importCatalog(activePlan,(done,total)=>setProgress([done,total]),adminQuery,{stop:()=>stop.current,prior:session.prior,claim:batch=>session.claim(batch),checkpoint:async(_,batch)=>{await session.finish(batch);setSaved(session.state);setHistory(session.state.history)},persistent:true,deduplicate:true});
      setResults(finished);setPaused(unfinished(session.state.active));setRestoring(unfinished(session.state.active));if(!unfinished(session.state.active))setCollectionOnly(false);setSaved(session.state);setHistory(session.state.history);setPermission(false);setCurrency(false);
    } catch (failure) {
      setError(failure.message);
      setPlan(null);setResults(null);setPaused(false);setRestoring(false);await refreshState();
    } finally {
      running.current = false;
      setProgress(null);
      setBusy('');
    }
  }

  const active=saved?.active;
  const shownPlan=plan?(restoring||paused?plan:collectionOnly?collectionsOnly(plan):selectionPlan(plan,excluded,includeCollections&&fields.collections!==false)):null;
  return (
    <s-page heading="StoreClone" inlineSize="large">
      <s-section heading="Migration workspace"><s-stack direction="inline" gap="base"><s-button variant={screen==='migration'?'primary':'secondary'} disabled={!!busy} onClick={()=>setScreen('migration')}>New migration</s-button><s-button variant={screen==='history'?'primary':'secondary'} disabled={!!busy} onClick={()=>setScreen('history')}>Migration history</s-button></s-stack><s-paragraph>Shopify-hosted · {destination||'Current store'} · No separate hosting</s-paragraph></s-section>
      {storeError&&<s-banner tone="critical">{storeError} <s-button disabled={!!busy} onClick={()=>control(async()=>{await refreshState()})}>Refresh</s-button></s-banner>}
      {screen==='history'?<s-section heading="Migration history"><s-paragraph>Saved in Shopify for this app installation. Resume after reconnecting and reviewing a fresh source preview; uncertain writes are never replayed.</s-paragraph>{history.length===0?<s-paragraph>No migrations recorded.</s-paragraph>:<Records rows={history} renderRow={row=><s-stack gap="small"><s-text type="strong">{row.platform} · {row.source}</s-text><s-text>{new Date(row.updated).toLocaleString()} · {row.processed}/{row.total} processed · {row.outcomes.created} created · {row.outcomes.skipped} skipped · {row.outcomes.review||0} require review · {row.outcomes.retryable||0} safe to retry</s-text></s-stack>}/>}</s-section>:<>
      {active&&unfinished(active)&&<s-banner tone="warning" heading="Unfinished migration"><s-paragraph>{active.origin} · {active.rows.length} checkpointed records. Load its settings, reconnect and preview again. In-flight writes will not be replayed.</s-paragraph><s-stack direction="inline" gap="base"><s-button disabled={!!busy} onClick={()=>applySettings(active.settings,true)}>Load saved session</s-button><s-button disabled={!!busy} onClick={()=>control(async()=>{const result=await abandonPending(adminQuery);reset();return result})}>Close pending work (no Shopify deletion)</s-button></s-stack></s-banner>}
      {restoring&&<s-banner>Restoring a saved selection. Re-enter WooCommerce credentials if required and confirm a fresh preview. <s-button disabled={!!busy} onClick={()=>reset()}>Cancel restore</s-button></s-banner>}
      <s-section heading="Source catalog">
        <s-stack gap="base">
          <s-select label="Source platform" value={platform} disabled={!!busy||restoring} onChange={e=>{setPlatform(e.currentTarget.value);reset();setKey('');setSecret('')}}><s-option value="shopify">Shopify</s-option><s-option value="woocommerce">WooCommerce</s-option></s-select>
          <s-text-field
            label={platform==='woocommerce'?'WooCommerce installation URL':'Shopify storefront or collection URL'}
            placeholder="https://example.com"
            value={source}
            disabled={Boolean(busy)||restoring}
            onInput={event => {setSource(event.currentTarget.value); reset();}}
          />
          {platform==='woocommerce'&&<s-stack gap="base"><s-banner>Generate a read-only WooCommerce REST API key. The source must permit HTTPS REST requests from Shopify extensions (CORS). Credentials are cleared after the scan and never saved.</s-banner><s-text-field label="Consumer key" type="password" value={key} disabled={!!busy} onInput={e=>setKey(e.currentTarget.value)}/><s-text-field label="Consumer secret" type="password" value={secret} disabled={!!busy} onInput={e=>setSecret(e.currentTarget.value)}/><s-number-field label="Currency multiplier" value={fx} min={0.000001} step={0.000001} disabled={!!busy||restoring} onInput={e=>{setFx(e.currentTarget.value);reset()}}/><s-select label="Inventory destination" value={stock||'none'} disabled={!!busy||restoring} onChange={e=>{setStock(e.currentTarget.value==='none'?'':e.currentTarget.value);reset()}}><s-option value="none">Do not import stock</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>{Object.keys(fields).map(k=><s-checkbox key={k} label={'Import '+k} checked={fields[k]} disabled={!!busy||restoring} onChange={e=>{setFields({...fields,[k]:e.currentTarget.checked});reset()}}/>)}</s-stack>}
          <s-checkbox label="Demo migration (up to 20 products, no collections)" checked={demo} disabled={!!busy||restoring} onChange={e=>{setDemo(e.currentTarget.checked);reset()}}/>
          <s-number-field
            label="Products to sample (%)"
            details="A sample covers as many product types as its size allows."
            min={1}
            max={100}
            step={1}
            value={percentage}
            disabled={Boolean(busy)||restoring}
            onInput={event => {setPercentage(event.currentTarget.value); reset();}}
          />
          <s-section heading="Import defaults and transformations"><s-stack gap="base">
            <s-number-field label="Price adjustment (%)" value={markup} min={-99} max={1000} step={1} disabled={!!busy||restoring} onInput={e=>{setMarkup(e.currentTarget.value);reset()}}/>
            <s-text-field label="Replace vendor (optional)" value={vendor} disabled={!!busy||restoring} onInput={e=>{setVendor(e.currentTarget.value);reset()}}/>
            <s-text-field label="Replace product type (optional)" value={type} disabled={!!busy||restoring} onInput={e=>{setType(e.currentTarget.value);reset()}}/>
            <s-checkbox label="Suggest matching destination vendor/type spelling (case and whitespace only)" checked={suggestions} disabled={!!busy||restoring} onChange={e=>{setSuggestions(e.currentTarget.checked);reset()}}/>
            {platform==='shopify'&&Object.keys(fields).map(k=><s-checkbox key={k} label={'Import '+k} checked={fields[k]} disabled={!!busy||restoring} onChange={e=>{setFields({...fields,[k]:e.currentTarget.checked});reset()}}/>)}
            <s-text-field label="Save configuration as a preset" value={presetName} disabled={!!busy} onInput={e=>setPresetName(e.currentTarget.value)}/>
            <s-button disabled={!!busy||!source.trim()||!presetName.trim()||!saved} onClick={()=>control(()=>savePreset(adminQuery,presetName,settings()))}>Save preset</s-button>
            {(saved?.presets||[]).map(p=><s-stack key={p.name} direction="inline" gap="small"><s-text>{p.name}</s-text><s-button disabled={!!busy} onClick={()=>applySettings(p.settings)}>Load</s-button><s-button disabled={!!busy} onClick={()=>control(()=>removePreset(adminQuery,p.name))}>Remove</s-button></s-stack>)}
          </s-stack></s-section>
          <s-stack direction="inline" gap="base">
            <s-button variant={plan ? 'secondary' : 'primary'} onClick={preview} loading={busy === 'preview'} disabled={!source.trim() || Boolean(busy) || platform==='woocommerce'&&(!key||!secret)}>
              Preview import
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
      {busy === 'preview' && <s-banner>{scanProgress||'Reading the source catalog and checking destination handles.'}{platform==='woocommerce'&&<s-button onClick={()=>{stop.current=true}}>Stop scan</s-button>}</s-banner>}
      {error && <s-banner tone="critical">{error}</s-banner>}
      {plan && (!results||paused||busy==='import') && (
        <Preview
          plan={shownPlan} allProducts={plan.products} hasCollections={!!plan.collections.length} excluded={excluded} setExcluded={setExcluded} busy={busy} progress={progress} paused={paused} restoring={restoring} includeCollections={includeCollections&&fields.collections!==false} setIncludeCollections={setIncludeCollections} collectionOnly={collectionOnly} onCollections={()=>{setCollectionOnly(true);setIncludeCollections(true);setPermission(false);setCurrency(false)}} onBatch={()=>{setCollectionOnly(false);setExcluded(nextBatch(plan,250,saved?.blocked||[]));setIncludeCollections(false);setPermission(false);setCurrency(false)}} blocked={!!storeError||unfinished(active)&&!restoring&&!paused} onStop={()=>{stop.current=true}}
          permission={permission} setPermission={setPermission}
          currency={currency} setCurrency={setCurrency} onImport={runImport}
        />
      )}
      {results && plan && <Results results={results} summary={summarize(plan,results)} paused={paused} />}
      {active&&!unfinished(active)&&active.rows.some(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)&&<s-section heading="Archive selected migration drafts"><s-paragraph>Only unchanged drafts created in the latest batch qualify. Archive is reversible in Shopify; collections and files are not deleted.</s-paragraph><s-checkbox checked={archiveConfirm} disabled={!!busy} label="I have reviewed these drafts and want to archive individual products." onChange={e=>setArchiveConfirm(e.currentTarget.checked)}/><Records rows={active.rows.filter(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)} renderRow={r=><s-stack direction="inline" gap="base"><s-text>{r.handle}</s-text><s-button disabled={!!busy||!archiveConfirm} onClick={()=>control(async()=>{const result=await archiveDraft(adminQuery,r.handle);setResults(null);setPlan(null);setArchiveConfirm(false);return result})}>Archive draft</s-button></s-stack>}/></s-section>}
      {!!saved?.blocked?.length&&!unfinished(active)&&<s-section heading="Uncertain outcomes"><s-paragraph>These source identities are blocked from future writes until you inspect Shopify Admin. Clearing a block does not retry or delete anything.</s-paragraph><s-checkbox label="I manually reviewed the destination record and understand clearing permits a fresh preview." checked={resolveConfirm} disabled={!!busy} onChange={e=>setResolveConfirm(e.currentTarget.checked)}/><Records rows={saved.blocked} renderRow={r=><s-stack direction="inline" gap="small"><s-text>{r.join(' · ')}</s-text><s-button disabled={!!busy||!resolveConfirm} onClick={()=>control(async()=>{const result=await resolveBlocked(adminQuery,...r);setResolveConfirm(false);return result})}>Clear block</s-button></s-stack>}/></s-section>}
      </>}
    </s-page>
  );
}

function Preview({plan, allProducts,hasCollections, excluded, setExcluded, busy, progress, paused, restoring,includeCollections,setIncludeCollections,onBatch,collectionOnly,onCollections,blocked,onStop, permission, setPermission, currency, setCurrency, onImport}) {
  const [view, setView] = useState('products');
  const [search,setSearch]=useState('');const total=plan.products.length+plan.collections.length,overLimit=total>MAX_BATCH;
  const filtered=useMemo(()=>allProducts.filter(r=>matches(r,search)),[allProducts,search]);
  const changeSelection=next=>{setExcluded(next);setPermission(false);setCurrency(false)};
  const bulk=include=>{const next=new Set(excluded);for(const r of filtered)if(include)next.delete(r.handle);else next.add(r.handle);changeSelection(next)};
  const {images, products, collections} = useMemo(() => {
    const images = plan.products.flatMap(row => (row.input?.files ?? []).map(file => ({
      owner: row.title, url: file.originalSource, alt: file.alt,
    }))).concat(plan.collections.flatMap(row => row.input?.image ? [{
      owner: row.title, url: row.input.image.src, alt: row.input.image.altText,
    }] : []));
    return {
      images,
      products: plan.products.filter(row => row.input).length,
      collections: plan.collections.filter(row => row.input).length,
    };
  }, [plan]);
  const rows = (view === 'images' ? images : plan[view]).filter(r=>view==='images'?matches({title:r.owner,handle:r.url},search):matches(r,search));
  const skipped = plan.products.length + plan.collections.length - products - collections;
  return (
    <s-section heading="Import preview">
      <s-stack gap="base">
        <s-paragraph>{plan.origin} → {plan.target.name} ({plan.target.domain})</s-paragraph>
        <s-paragraph>
          {products} draft products · {collections} unpublished collections · {images.length} images · {skipped} skipped records
        </s-paragraph>
        <s-paragraph>
          Selected {plan.products.length} of {plan.sourceProductCount} source products. New products stay drafts. {plan.demo?'Demo mode: existing records are preserved.':''}
        </s-paragraph>
        {!!plan.mappingHints?.length&&<s-banner heading="Vendor/type suggestions">{plan.mappingHints.slice(0,8).map(s=><s-paragraph key={s.field+s.source}>{s.source} → {s.target}</s-paragraph>)}</s-banner>}
        {plan.warnings.length > 0 && (
          <s-banner tone="warning" heading={`${plan.warnings.length} scan notices`}>
            <s-stack gap="small">
              {plan.warnings.slice(0, 5).map((warning, index) => <s-text key={index}>{warning}</s-text>)}
              {plan.warnings.length > 5 && <s-text>More notices are available in the source scan; review any skipped records.</s-text>}
            </s-stack>
          </s-banner>
        )}
        <s-text-field label="Search preview" value={search} onInput={e=>setSearch(e.currentTarget.value)}/>
        {overLimit&&<s-banner tone="warning">{total} records selected. Shopify checkpointed sessions support up to {MAX_BATCH} records; split larger catalogs into batches.</s-banner>}
        {!paused&&!restoring&&busy!=='import'&&<s-section heading="Product selection"><s-stack direction="inline" gap="base"><s-button disabled={!!busy||collectionOnly} onClick={()=>bulk(true)}>Select filtered ({filtered.length})</s-button><s-button disabled={!!busy||collectionOnly} onClick={()=>bulk(false)}>Exclude filtered</s-button><s-button disabled={!!busy} onClick={onBatch}>Next new product batch</s-button><s-button disabled={!!busy||!hasCollections} onClick={onCollections}>Collections only</s-button></s-stack>{collectionOnly&&<s-banner>Collections-only mode selects up to 250 new collections with available destination members. Re-scan for the next batch.</s-banner>}<s-checkbox label="Include collections for this selection" checked={includeCollections} disabled={!!busy||collectionOnly} onChange={e=>{setIncludeCollections(e.currentTarget.checked);setPermission(false);setCurrency(false)}}/><Records key={search} rows={filtered} renderRow={r=><s-checkbox label={r.title} checked={!excluded.has(r.handle)} disabled={!!busy||collectionOnly} onChange={e=>{const next=new Set(excluded);if(e.currentTarget.checked)next.delete(r.handle);else next.add(r.handle);changeSelection(next)}}/>}/></s-section>}
        <s-select label="Preview records" value={view} onChange={event => setView(event.currentTarget.value)}>
          <s-option value="products">Products</s-option>
          <s-option value="collections">Collections</s-option>
          <s-option value="images">Images</s-option>
        </s-select>
        <Records key={view+search} rows={rows} renderRow={(row) => view === 'images' ? (
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-thumbnail src={row.url} alt={row.alt || ''} size="small" />
            <s-stack gap="small-200">
              <s-text>{row.owner}</s-text>
              <s-link href={row.url} target="_blank">Open source image</s-link>
            </s-stack>
          </s-stack>
        ) : (
          <s-stack gap="small-200">
            <s-text type="strong">{row.title}</s-text>
            <s-text color="subdued">
              {row.issue || (row.existingId ? 'Skip existing handle' : view === 'products'
                ? `${row.input.variants?.length || 1} variants · ${row.input.files?.length ?? 0} images${priceRange(row.input.variants, plan.target.currency)}`
                : `${row.handles.length} members · ${row.input.image ? '1 image' : '0 images'}`)}
            </s-text>
          </s-stack>
        )} />
        <s-checkbox label="I have permission to reuse this catalog and its images." checked={permission} disabled={Boolean(busy)} onChange={event => setPermission(event.currentTarget.checked)} />
        <s-checkbox label={plan.sourceCurrency?`I verified ${plan.sourceCurrency} → ${plan.target.currency} at multiplier ${plan.fx}.`:`I verified source prices for ${plan.target.currency}; no conversion is applied.`} checked={currency} disabled={Boolean(busy)} onChange={event => setCurrency(event.currentTarget.checked)} />
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" loading={busy === 'import'} disabled={Boolean(busy) || blocked || overLimit || !permission || !currency || (!paused&&products + collections === 0)} onClick={onImport}>
            {paused?'Resume / retry safe records':'Import catalog'}
          </s-button>
          {busy==='import'&&<s-button onClick={onStop}>Pause after current batch</s-button>}
        </s-stack>
        {progress && <s-banner>Processed {progress[0]} of {progress[1]}. Keep StoreClone open until the import finishes.</s-banner>}
      </s-stack>
    </s-section>
  );
}

function priceRange(variants, currency) {
  if (!variants?.length) return '';
  const prices = variants.map(variant => Number(variant.price));
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  return ` · ${low}${low === high ? '' : `–${high}`} ${currency}`;
}

function Records({rows, renderRow}) {
  const [page, setPage] = useState(0);
  if (!rows.length) return <s-paragraph>No records in this view.</s-paragraph>;
  const current=Math.min(page,Math.max(0,Math.ceil(rows.length/ROWS_PER_PAGE)-1));
  const start = current * ROWS_PER_PAGE;
  return (
    <s-stack gap="base">
      {rows.slice(start, start + ROWS_PER_PAGE).map((row, index) => (
        <s-stack key={start + index} gap="small">
          {renderRow(row)}
          <s-divider />
        </s-stack>
      ))}
      <s-stack direction="inline" gap="base" alignItems="center">
        <s-text>{start + 1}–{Math.min(start + ROWS_PER_PAGE, rows.length)} of {rows.length}</s-text>
        <s-button disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</s-button>
        <s-button disabled={start + ROWS_PER_PAGE >= rows.length} onClick={() => setPage(current + 1)}>Next</s-button>
      </s-stack>
    </s-stack>
  );
}

function Results({results,summary,paused}) {
  const created = results.filter(item => item.status === 'created').length;
  const review = results.filter(item => item.status === 'review').length;
  const retryable=results.filter(item=>item.status==='retryable').length;
  const skipped=results.filter(item=>item.status==='skipped').length;
  return (
    <s-section heading="Import results">
      <s-stack gap="base">
        <s-paragraph>{paused?'Paused':'Completed'} · {summary.processed} / {summary.total} records processed. Created records are submitted; verify media and inventory in Shopify before publication.</s-paragraph>
        <s-banner tone={review||retryable||paused ? 'warning' : 'success'}>
          {created} created · {skipped} skipped · {review} to review · {retryable} safe to retry
        </s-banner>
        <s-paragraph>Shopify processes submitted images after creation. Exact shared image URLs are reused within the current migration run. Check media and stock in Shopify Admin; unknown writes are never automatically retried.</s-paragraph>
        <Records rows={results} renderRow={row => (
          <s-stack gap="small-200">
            {row.id ? (
              <s-link href={`shopify:admin/${row.kind === 'product' ? 'products' : 'collections'}/${row.id.split('/').at(-1)}`}>
                {row.title}
              </s-link>
            ) : <s-text type="strong">{row.title}</s-text>}
            <s-text color="subdued">{row.detail || 'Created'}</s-text>
          </s-stack>
        )} />
      </s-stack>
    </s-section>
  );
}
