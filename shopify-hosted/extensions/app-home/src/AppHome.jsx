import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {prepareImport} from './catalog.js';
import {importCatalog, readDestination, adminQuery,destinationLocations} from './admin.js';
import {connection,prepareWooImport} from './woo.js';
import {summarize,saveHistory,readHistory,selectionPlan} from './workspace.js';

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
  const stop=useRef(false);
  useEffect(()=>{adminQuery('query HostedIdentity{shop{myshopifyDomain}}').then(({shop})=>{setDestination(shop.myshopifyDomain);return readHistory(globalThis.shopify?.storage,shop.myshopifyDomain)}).then(setHistory).catch(()=>{});destinationLocations().then(setLocations).catch(()=>{})},[]);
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
    setPlan(null);
    setExcluded(new Set());setPaused(false);setScanProgress('');
    setPermission(false);
    setCurrency(false);
    setError('');
    setProgress(null);
    setResults(null);
  }

  async function preview() {
    if (running.current) return;
    running.current = true;
    reset();
    setBusy('preview');stop.current=false;
    try {
      const input = source.trim();
      const url = /^https?:\/\//i.test(input) ? input : `https://${input}`;
      const next=platform==='woocommerce'?await prepareWooImport(connection(url,key.trim(),secret.trim()),{percentage:Number(percentage),fx:Number(fx),location:stock,demo,fields,onPage:(entity,n,total)=>setScanProgress(entity+': '+n+(total!=null?' / '+total:'')),stop:()=>stop.current},()=>readDestination(adminQuery,{inventory:!!stock})):await prepareImport(url,Number(demo?Math.min(Number(percentage),10):percentage),readDestination);
      if(platform==='shopify'&&demo){next.demo=true;const keep=new Set(next.products.slice(0,20).map(p=>p.handle));next.products=next.products.filter(p=>keep.has(p.handle));next.collections=[]}
      setPlan(next);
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
    const activePlan=selectionPlan(plan,excluded,fields.collections!==false);
    running.current = true;
    setBusy('import');
    setError('');
    stop.current=false;setPaused(false);setProgress([results?.length||0,activePlan.products.length+activePlan.collections.length]);
    try {
      const finished=await importCatalog(activePlan,(done,total)=>setProgress([done,total]),adminQuery,{stop:()=>stop.current,prior:results||[]});
      setResults(finished);setPaused(finished.length<activePlan.products.length+activePlan.collections.length);
      const summary=summarize(activePlan,finished);if(await saveHistory(globalThis.shopify?.storage,summary))setHistory(await readHistory(globalThis.shopify?.storage,summary.destination));
    } catch (failure) {
      setError(failure.message);
      setPlan(null);setResults(null);setPaused(false);
    } finally {
      running.current = false;
      setProgress(null);
      setBusy('');
    }
  }

  return (
    <s-page heading="StoreClone" inlineSize="large">
      <s-section heading="Migration workspace"><s-stack direction="inline" gap="base"><s-button variant={screen==='migration'?'primary':'secondary'} disabled={!!busy} onClick={()=>setScreen('migration')}>New migration</s-button><s-button variant={screen==='history'?'primary':'secondary'} disabled={!!busy} onClick={()=>setScreen('history')}>Migration history</s-button></s-stack><s-paragraph>Shopify-hosted · {destination||'Current store'} · No separate hosting</s-paragraph></s-section>
      {screen==='history'?<s-section heading="Migration history"><s-paragraph>Summary history is stored locally in this Shopify extension. Reconnect and generate a new preview to re-scan a source after closing the app.</s-paragraph>{history.length===0?<s-paragraph>No migrations recorded on this device.</s-paragraph>:<Records rows={history} renderRow={row=><s-stack gap="small"><s-text type="strong">{row.platform} · {row.source}</s-text><s-text>{new Date(row.updated).toLocaleString()} · {row.processed}/{row.total} processed · {row.outcomes.created} created · {row.outcomes.skipped} skipped · {row.outcomes.review} require review</s-text></s-stack>}/>}</s-section>:<>
      <s-section heading="Source catalog">
        <s-stack gap="base">
          <s-select label="Source platform" value={platform} disabled={!!busy} onChange={e=>{setPlatform(e.currentTarget.value);reset();setKey('');setSecret('')}}><s-option value="shopify">Shopify</s-option><s-option value="woocommerce">WooCommerce</s-option></s-select>
          <s-text-field
            label={platform==='woocommerce'?'WooCommerce installation URL':'Shopify storefront or collection URL'}
            placeholder="https://example.com"
            value={source}
            disabled={Boolean(busy)}
            onInput={event => {setSource(event.currentTarget.value); reset();}}
          />
          {platform==='woocommerce'&&<s-stack gap="base"><s-banner>Generate a read-only WooCommerce REST API key. The source must permit HTTPS REST requests from Shopify extensions (CORS). Credentials are cleared after the scan and never saved.</s-banner><s-text-field label="Consumer key" type="password" value={key} disabled={!!busy} onInput={e=>setKey(e.currentTarget.value)}/><s-text-field label="Consumer secret" type="password" value={secret} disabled={!!busy} onInput={e=>setSecret(e.currentTarget.value)}/><s-number-field label="Currency multiplier" value={fx} min={0.000001} step={0.000001} disabled={!!busy} onInput={e=>{setFx(e.currentTarget.value);reset()}}/><s-select label="Inventory destination" value={stock||'none'} disabled={!!busy} onChange={e=>{setStock(e.currentTarget.value==='none'?'':e.currentTarget.value);reset()}}><s-option value="none">Do not import stock</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>{Object.keys(fields).map(k=><s-checkbox key={k} label={'Import '+k} checked={fields[k]} disabled={!!busy} onChange={e=>{setFields({...fields,[k]:e.currentTarget.checked});reset()}}/>)}</s-stack>}
          <s-checkbox label="Demo migration (up to 20 products, no collections)" checked={demo} disabled={!!busy} onChange={e=>{setDemo(e.currentTarget.checked);reset()}}/>
          <s-number-field
            label="Products to sample (%)"
            details="A sample covers as many product types as its size allows."
            min={1}
            max={100}
            step={1}
            value={percentage}
            disabled={Boolean(busy)}
            onInput={event => {setPercentage(event.currentTarget.value); reset();}}
          />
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
          plan={selectionPlan(plan,excluded,fields.collections!==false)} allProducts={plan.products} excluded={excluded} setExcluded={setExcluded} busy={busy} progress={progress} paused={paused} onStop={()=>{stop.current=true}}
          permission={permission} setPermission={setPermission}
          currency={currency} setCurrency={setCurrency} onImport={runImport}
        />
      )}
      {results && plan && <Results results={results} summary={summarize(selectionPlan(plan,excluded,fields.collections!==false),results)} paused={paused} />}
      </>}
    </s-page>
  );
}

function Preview({plan, allProducts, excluded, setExcluded, busy, progress, paused, onStop, permission, setPermission, currency, setCurrency, onImport}) {
  const [view, setView] = useState('products');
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
  const rows = view === 'images' ? images : plan[view];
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
        {plan.warnings.length > 0 && (
          <s-banner tone="warning" heading={`${plan.warnings.length} scan notices`}>
            <s-stack gap="small">
              {plan.warnings.slice(0, 5).map((warning, index) => <s-text key={index}>{warning}</s-text>)}
              {plan.warnings.length > 5 && <s-text>More notices are available in the source scan; review any skipped records.</s-text>}
            </s-stack>
          </s-banner>
        )}
        {!paused&&busy!=='import'&&<s-section heading="Product selection"><Records rows={allProducts} renderRow={r=><s-checkbox label={r.title} checked={!excluded.has(r.handle)} disabled={!!busy} onChange={e=>{const next=new Set(excluded);if(e.currentTarget.checked)next.delete(r.handle);else next.add(r.handle);setExcluded(next);setPermission(false);setCurrency(false)}}/>}/></s-section>}
        <s-select label="Preview records" value={view} onChange={event => setView(event.currentTarget.value)}>
          <s-option value="products">Products</s-option>
          <s-option value="collections">Collections</s-option>
          <s-option value="images">Images</s-option>
        </s-select>
        <Records key={view} rows={rows} renderRow={(row) => view === 'images' ? (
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
          <s-button variant="primary" loading={busy === 'import'} disabled={Boolean(busy) || !permission || !currency || products + collections === 0} onClick={onImport}>
            {paused?'Resume remaining records':'Import catalog'}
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
  const start = page * ROWS_PER_PAGE;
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
        <s-button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</s-button>
        <s-button disabled={start + ROWS_PER_PAGE >= rows.length} onClick={() => setPage(page + 1)}>Next</s-button>
      </s-stack>
    </s-stack>
  );
}

function Results({results,summary,paused}) {
  const created = results.filter(item => item.status === 'created').length;
  const review = results.filter(item => item.status === 'review').length;
  return (
    <s-section heading="Import results">
      <s-stack gap="base">
        <s-paragraph>{paused?'Paused':'Completed'} · {summary.processed} / {summary.total} records processed. Created records are submitted; verify media and inventory in Shopify before publication.</s-paragraph>
        <s-banner tone={review||paused ? 'warning' : 'success'}>
          {created} created · {results.length - created - review} skipped · {review} to review
        </s-banner>
        <s-paragraph>Shopify processes submitted images after creation. Check the product or collection in Shopify Admin for availability.</s-paragraph>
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
