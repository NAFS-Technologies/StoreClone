import {useEffect,useMemo,useState} from 'preact/hooks';
import {checkHistoricalOrders} from './additional.js';
import {migrationPath,resourceStatus,filterResources,pageRows} from './workspace.js';

const fmt=n=>Number(n||0).toLocaleString();
const when=x=>x?new Date(x).toLocaleString():'—';
const titleCase=x=>String(x||'').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase());
const platformName=x=>x==='woocommerce'?'WooCommerce':'Shopify';
const statusLabels={draft:'Draft',running:'In progress',paused:'Paused',complete:'Completed',review:'Needs review',interrupted:'Interrupted',created:'Submitted',skipped:'Skipped',verified:'Verified',existing:'Already exists',new:'New draft',retryable:'Safe to retry',archived:'Archived'};
const statusTones={complete:'success',running:'info',paused:'warning',review:'warning',interrupted:'warning',created:'info',verified:'success',new:'success'};
function Status({value}){return <s-badge tone={statusTones[value]||'auto'}>{statusLabels[value]||titleCase(value)}</s-badge>}
function Back({href,children}){return <s-link slot="breadcrumb-actions" href={href}>{children}</s-link>}
function Notice({error,children}){return error?<s-banner tone="critical" heading="Something needs attention">{error}</s-banner>:children||null}
function Empty({heading,children,action}){return <s-section><s-box padding="large"><s-stack alignItems="center" gap="base"><s-heading>{heading}</s-heading><s-paragraph>{children}</s-paragraph>{action}</s-stack></s-box></s-section>}
function Info({label,children}){return <s-stack gap="small-200"><s-text color="subdued">{label}</s-text><s-text>{children??'—'}</s-text></s-stack>}
function Counts({counts={}}){return <s-stack direction="inline" gap="large">{['products','collections','images','variants'].map(k=><Info key={k} label={titleCase(k)}>{fmt(counts[k])}</Info>)}</s-stack>}
function Table({rows,columns,renderRow,filters,empty='No matching records.'}){
  const [page,setPage]=useState(0);
  const p=pageRows(rows,page);
  useEffect(()=>setPage(0),[rows.length]);
  useEffect(()=>{if(page!==p.index)setPage(p.index)},[p.index,page]);
  return <s-section padding="none">
    <s-table paginate={rows.length>25} hasPreviousPage={p.hasPrevious} hasNextPage={p.hasNext} onNextpage={()=>setPage(p.index+1)} onPreviouspage={()=>setPage(p.index-1)}>
      {filters&&<s-box slot="filters" padding="base">{filters}</s-box>}
      <s-table-header-row>{columns.map((c,i)=><s-table-header key={i} {...(c.slot?{listSlot:c.slot}:{})} {...(c.numeric?{format:'numeric'}:{})}>{c.label}</s-table-header>)}</s-table-header-row>
      <s-table-body>{p.rows.map((row,i)=><s-table-row key={(row.kind||'row')+':'+(row.id||row.handle||row.url||i)+':'+i}>{renderRow(row).map((cell,j)=><s-table-cell key={j}>{cell}</s-table-cell>)}</s-table-row>)}</s-table-body>
    </s-table>
    {!rows.length&&<s-box padding="large"><s-paragraph>{empty}</s-paragraph></s-box>}
    {!!rows.length&&<s-box padding="small"><s-text color="subdued">Showing {p.index*25+1}–{Math.min(rows.length,(p.index+1)*25)} of {fmt(rows.length)}</s-text></s-box>}
  </s-section>
}
const inputValue=e=>e.currentTarget.value;
const checkedValue=e=>e.currentTarget.checked;
const plain=html=>String(html||'').replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().slice(0,15000);
function productPrice(row,currency){
  const prices=(row.input?.variants||[]).map(v=>Number(v.price)).filter(Number.isFinite);
  if(!prices.length)return '—';const low=Math.min(...prices),high=Math.max(...prices);return low.toFixed(2)+(low===high?'':'–'+high.toFixed(2))+' '+currency;
}
function recordName(row,href){const thumbnail=row.input?.files?.[0]?.originalSource||row.input?.image?.src;return <s-stack direction="inline" alignItems="center" gap="small">{thumbnail&&<s-thumbnail src={thumbnail} alt="" size="small"/>}<s-link href={href}>{row.title||row.handle}</s-link></s-stack>}
function destinationLink(kind,id,children){return id?<s-link href={'shopify:admin/'+(kind==='products'?'products':'collections')+'/'+id.split('/').at(-1)}>{children}</s-link>:null}
function linkTo(id,path){return migrationPath(id,path)}
function activityState(record){return record.state||'draft'}
function countsFor(plan){return {products:plan.products.length,collections:plan.collections.length,images:plan.products.reduce((a,p)=>a+(p.input?.files?.length||0),0)+plan.collections.filter(c=>c.input?.image).length,variants:plan.products.reduce((a,p)=>a+(p.input?.variants?.length||0),0)}}
function Filters({query,setQuery,status,setStatus,options,label='Search records'}){return <s-stack gap="small"><s-search-field label={label} placeholder={label} value={query} onInput={e=>setQuery(inputValue(e))}/>{options&&<s-select label="Status" value={status} onChange={e=>setStatus(inputValue(e))}><s-option value="all">All statuses</s-option>{options.map(([v,n])=><s-option key={v} value={v}>{n}</s-option>)}</s-select>}</s-stack>}
export function Migrations({history,beginNew,headerWarning}){
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all');
  const rows=history.filter(r=>(status==='all'||r.state===status)&&[r.source,r.platform,r.id].some(x=>String(x||'').toLowerCase().includes(query.toLowerCase())));
  return <s-page heading="Migrations" inlineSize="large">
    {history.length>0&&<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>New migration</s-button>}<s-button slot="secondary-actions" href="/full-migration">Full WooCommerce migration</s-button>{headerWarning}
    {history.length?<Table rows={rows} columns={[{label:'Migration',slot:'primary'},{label:'Status',slot:'inline'},{label:'Products',numeric:true,slot:'labeled'},{label:'Processed',numeric:true,slot:'labeled'},{label:'Last updated',slot:'secondary'}]} renderRow={r=>[<s-stack gap="small-200"><s-link href={migrationPath(r.id)}>{r.source}</s-link><s-text color="subdued">{platformName(r.platform)}</s-text></s-stack>,<Status value={activityState(r)}/>,fmt(r.counts?.products),fmt(r.processed)+' / '+fmt(r.total),when(r.updated)]} filters={<Filters {...{query,setQuery,status,setStatus}} label="Search migrations" options={Object.entries(statusLabels).filter(([v])=>['draft','running','paused','complete','review','interrupted'].includes(v))}/>}/>:<Empty heading="Start your first migration" action={<s-button variant="primary" onClick={()=>beginNew()}>New migration</s-button>}>Import products and collections from a Shopify storefront or an authorized WooCommerce store. New products are created as drafts. <s-link href="/full-migration">Migrating an entire WooCommerce store?</s-link></Empty>}
  </s-page>
}
export function SourceCatalogs({history,activeId,activePlan,beginNew}){
  const [q,setQ]=useState('');
  const sources=[...new Map([...history].reverse().map(r=>[r.platform+':'+r.source,r])).values()].reverse().filter(r=>r.source.toLowerCase().includes(q.toLowerCase()));
  return <s-page heading="Source catalogs" inlineSize="large">
    {history.length>0&&<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>Scan source</s-button>}
    {history.length?<Table rows={sources} columns={[{label:'Source',slot:'primary'},{label:'Platform',slot:'inline'},{label:'Products',numeric:true,slot:'labeled'},{label:'Last updated',slot:'secondary'},{label:'Action',slot:'labeled'}]} filters={<Filters query={q} setQuery={setQ} label="Search source catalogs"/>} renderRow={r=>[<s-link href={migrationPath(r.id)}>{r.source}</s-link>,platformName(r.platform),fmt(r.sourceProductCount),when(r.updated),activePlan&&r.id===activeId?<s-link href={linkTo(activeId,'products')}>View catalog</s-link>:<s-button onClick={()=>beginNew(r)}>Scan again</s-button>]}/>:<Empty heading="No source catalogs" action={<s-button onClick={()=>beginNew()} variant="primary">Scan a source</s-button>}>Catalogs appear here after a successful scan. Catalog contents are retained only during the active extension session.</Empty>}
  </s-page>
}
export function SourceForm({go,platform,source,consumerKey,secret,setKey,setSecret,error,choosePlatform,setSource,next,restoring,presets,loadPreset,deletePreset}){
  return <s-page heading="New migration" inlineSize="small">
    <Back href="/migrations">Migrations</Back><s-button slot="primary-action" variant="primary" disabled={!source.trim()||platform==='woocommerce'&&(!consumerKey.trim()||!secret.trim())} onClick={next}>Continue</s-button>
    <Notice error={error}/>
    {!restoring&&!!presets?.length&&<s-section heading="Saved configurations"><s-stack gap="small">{presets.map(p=><s-stack key={p.name} direction="inline" gap="small"><s-text>{p.name}</s-text><s-button onClick={()=>loadPreset(p.settings)}>Load preset</s-button><s-button onClick={()=>deletePreset(p.name)}>Remove</s-button></s-stack>)}</s-stack></s-section>}
    <s-section heading="Source store">
      <s-stack gap="base">
        <s-select label="Source platform" disabled={restoring} value={platform} onChange={e=>choosePlatform(inputValue(e))}><s-option value="shopify">Shopify</s-option><s-option value="woocommerce">WooCommerce</s-option></s-select>
        <s-text-field label={platform==='woocommerce'?'WooCommerce installation URL':'Shopify storefront or collection URL'} placeholder="https://example.com" disabled={restoring} value={source} onInput={e=>setSource(inputValue(e))}/>
        {platform==='woocommerce'&&<><s-text-field label="Consumer key" type="password" value={consumerKey} onInput={e=>setKey(inputValue(e))}/><s-text-field label="Consumer secret" type="password" value={secret} onInput={e=>setSecret(inputValue(e))}/><s-paragraph>Create a read-only REST API key in WooCommerce settings. Your source must allow HTTPS requests from the extension. Credentials stay in memory and are cleared after scanning.</s-paragraph></>}
        {platform==='shopify'&&<s-paragraph>Use a publicly accessible storefront or collection. Password-protected catalogs are not supported.</s-paragraph>}
      </s-stack>
    </s-section>
  </s-page>
}
function FieldChoices({fields,setFields,disabled=false}){
  const labels={images:'Images',description:'Descriptions',vendor:'Vendor',tags:'Tags',collections:'Collections',metadata:'WooCommerce SEO, cost and custom attributes'};
  return <s-stack gap="small">{Object.entries(labels).map(([k,label])=><s-checkbox key={k} label={label} checked={fields[k]!==false} disabled={disabled} onChange={e=>setFields({...fields,[k]:checkedValue(e)})}/>)}</s-stack>
}
export function OptionsForm({go,platform,source,percentage,setPercentage,fx,setFx,stock,setStock,locations,locationError,demo,setDemo,fields,setFields,busy,error,scanProgress,scan,stop,restoring,markup,setMarkup,vendor,setVendor,type,setType,suggestions,setSuggestions,saveNamedPreset}){
  const [presetName,setPresetName]=useState('');
  const locked=!!busy||restoring;
  return <s-page heading="Migration options">
    <Back href="/migrations/new">Source store</Back>
    <s-button slot="primary-action" variant="primary" loading={busy==='scan'} disabled={!!busy||!source} onClick={scan}>Scan catalog</s-button>
    <Notice error={error}/>{busy==='scan'&&<s-banner heading="Scanning source"><s-stack gap="small"><s-text>{scanProgress||'Reading catalog and checking destination handles…'}</s-text><s-button onClick={stop}>Stop scan</s-button></s-stack></s-banner>}
    <s-section heading="Catalog selection">
      <s-stack gap="base"><s-number-field label="Products to sample (%)" details="A sample covers as many product types as its size allows." min={1} max={100} step={1} value={percentage} disabled={locked} onInput={e=>setPercentage(inputValue(e))}/>
      <s-checkbox label="Demo migration (up to 20 products, no collections)" checked={demo} disabled={locked} onChange={e=>setDemo(checkedValue(e))}/></s-stack>
    </s-section>
    <s-section heading="Product information"><s-paragraph>Product titles, variants and prices are included. Choose additional information to import.</s-paragraph><FieldChoices {...{fields,setFields}} disabled={locked}/></s-section>
    {platform==='woocommerce'&&<s-section heading="Pricing and inventory"><s-stack gap="base"><s-number-field label="Currency multiplier" value={fx} min={0.000001} step={0.000001} disabled={locked} onInput={e=>setFx(inputValue(e))}/><s-select label="Inventory destination" value={stock||'none'} disabled={locked||!!locationError} onChange={e=>setStock(inputValue(e)==='none'?'':inputValue(e))}><s-option value="none">Do not import stock</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>{locationError&&<s-banner tone="warning">{locationError}</s-banner>}</s-stack></s-section>}
    <s-section heading="Transformations"><s-stack gap="base"><s-number-field label="Price adjustment (%)" value={markup} min={-99} max={1000} disabled={locked} onInput={e=>setMarkup(inputValue(e))}/><s-text-field label="Replace vendor (optional)" value={vendor} disabled={locked} onInput={e=>setVendor(inputValue(e))}/><s-text-field label="Replace product type (optional)" value={type} disabled={locked} onInput={e=>setType(inputValue(e))}/><s-checkbox label="Suggest matching destination vendor/type spelling (case and whitespace only)" checked={suggestions} disabled={locked} onChange={e=>setSuggestions(checkedValue(e))}/></s-stack></s-section>
    {!restoring&&<s-section heading="Reusable configuration"><s-stack gap="small"><s-text-field label="Preset name" value={presetName} onInput={e=>setPresetName(inputValue(e))}/><s-button disabled={!!busy||!presetName.trim()} onClick={()=>saveNamedPreset(presetName)}>Save preset</s-button></s-stack></s-section>}
    <s-section slot="aside" heading="Source"><Info label="Platform">{platformName(platform)}</Info><Info label="Store">{source||'Not selected'}</Info><s-divider/><s-text color="subdued">No products will be written during the scan.</s-text></s-section>
  </s-page>
}
export function MigrationDetail({activePlan,activeId,phase,history,record,headerWarning,beginNew,results,saveSelection,selectionLocked,newBatch,onlyCollections,collectionOnly,resetCollectionMode,restoring}){
  const id=record?.id||activeId;
  const p=activePlan,r=record||history.find(x=>x.id===id);
  const status=record?activityState(record):phase;
  const counts=p?countsFor(p):r?.counts||{};
  const source=p?.origin||r?.source||'Source catalog';
  const canReview=p&&phase==='draft';
  return <s-page heading={source} >
    <Back href="/migrations">Migrations</Back>
    {canReview?<s-button slot="primary-action" variant="primary" href={linkTo(id,'review')}>Review migration</s-button>:p?<s-button slot="primary-action" variant="primary" href={linkTo(id,'activity')}>View activity</s-button>:<s-button slot="primary-action" variant="primary" onClick={()=>beginNew(r)}>Scan source again</s-button>}
    {canReview&&<s-button slot="secondary-actions" onClick={saveSelection}>Save summary</s-button>}
    {headerWarning}
    <s-section heading="Overview"><s-stack gap="base"><Status value={status}/><Info label="Source platform">{platformName(p?.platform||r?.platform)}</Info><Info label="Source store">{source}</Info><Info label="Last updated">{when(r?.updated)}</Info></s-stack></s-section>
    {canReview&&!restoring&&<s-section heading="Batch selection"><s-stack direction="inline" gap="small"><s-button disabled={selectionLocked} onClick={newBatch}>Next new product batch (250)</s-button><s-button disabled={collectionOnly||selectionLocked} onClick={onlyCollections}>Collections only</s-button>{collectionOnly&&<s-button onClick={resetCollectionMode}>Exit collections-only mode</s-button>}</s-stack><s-paragraph>Each checkpointed migration supports up to 500 records. Collections-only mode uses existing destination products.</s-paragraph></s-section>}
    {!!p?.mappingHints?.length&&<s-banner heading="Vendor and type suggestions">{p.mappingHints.slice(0,8).map(h=><s-paragraph key={h.field+h.source}>{h.source} → {h.target}</s-paragraph>)}</s-banner>}
    <s-section heading="Selected resources"><s-stack gap="base">
      {['products','collections','images'].map(k=><s-stack key={k} direction="inline" justifyContent="space-between" alignItems="center"><s-text>{titleCase(k)}</s-text><s-text>{fmt(counts[k])}</s-text>{p&&<s-link href={linkTo(id,k)}>View {k}</s-link>}</s-stack>)}
      <Info label="Variants">{fmt(counts.variants)}</Info>
    </s-stack></s-section>
    {p?.warnings?.length>0&&<s-section heading="Scan notices"><s-stack gap="small">{p.warnings.slice(0,10).map((w,i)=><s-text key={i}>{w}</s-text>)}{p.warnings.length>10&&<s-text color="subdued">{p.warnings.length-10} additional notices. Review skipped records.</s-text>}</s-stack></s-section>}
    <s-section heading="Activity"><s-stack gap="small"><Info label="Scan completed">{fmt(p?.sourceProductCount??r?.sourceProductCount)} source products discovered</Info>{status!=='draft'&&<><s-divider/><Info label="Records processed">{fmt(p?results.length:r?.processed)} / {fmt(p?p.products.length+p.collections.length:r?.total)}</Info><Info label="Status">{statusLabels[status]}</Info></>}{!p&&<s-banner tone="info">Import checkpoints and history are saved in Shopify. Reconnect to recover the saved selection; credentials are not retained. Uncertain writes must be reviewed, not replayed.</s-banner>}</s-stack></s-section>
    <s-section slot="aside" heading="Destination"><s-stack gap="base"><Info label="Shop">{p?.target?.name||r?.destination}</Info><Info label="Currency">{p?.target?.currency||r?.currency}</Info><s-divider/><Info label="New products">Draft</Info><Info label="Existing handles">Preserved</Info>{p?.demo&&<s-badge>Demo migration</s-badge>}</s-stack></s-section>
  </s-page>
}
export function Catalog({kind,plan,activePlan,activeId,excluded,excludedCollections,selectRows,selectionLocked,saveSelection,phase}){
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all');
  useEffect(()=>{setQuery('');setStatus('all')},[kind,activeId]);
  const imageRows=useMemo(()=>kind==='images'?[...activePlan.products.flatMap(p=>(p.input?.files||[]).map((f,i)=>({id:p.handle+':'+i,title:p.title,url:f.originalSource,alt:f.alt}))),...activePlan.collections.filter(c=>c.input?.image).map(c=>({id:'collection:'+c.handle,title:c.title,url:c.input.image.src,alt:c.input.image.altText}))]:[],[activePlan,kind]);
  const raw=kind==='images'?imageRows:plan[kind]||[];
  const rows=kind==='images'?raw.filter(r=>[r.title,r.alt,r.url].some(v=>String(v||'').toLowerCase().includes(query.toLowerCase()))):filterResources(raw,query,status);
  const selection=kind==='products'?excluded:excludedCollections;
  const editable=!selectionLocked&&kind!=='images';
  const selected=kind==='images'?raw.length:raw.filter(r=>!selection.has(r.handle)).length;
  const columns=kind==='images'?[{label:'Image',slot:'primary'},{label:'Resource',slot:'secondary'},{label:'Source',slot:'labeled'}]:kind==='products'?[{label:'Product',slot:'primary'},{label:'Import',slot:'inline'},{label:'Status',slot:'secondary'},{label:'Vendor',slot:'labeled'},{label:'Variants',numeric:true,slot:'labeled'},{label:'Price',numeric:true,slot:'labeled'}]:[{label:'Collection',slot:'primary'},{label:'Import',slot:'inline'},{label:'Status',slot:'secondary'},{label:'Members',numeric:true,slot:'labeled'}];
  return <s-page heading={kind==='images'?'Images':titleCase(kind)} inlineSize="large">
    <Back href={migrationPath(activeId)}>Migration</Back>
    {phase==='draft'&&<s-button slot="primary-action" variant="primary" href={linkTo(activeId,'review')}>Review migration</s-button>}
    {editable&&<s-button slot="secondary-actions" onClick={saveSelection}>Save summary</s-button>}
    <Table key={kind} rows={rows} columns={columns} filters={<s-stack gap="base"><Filters {...{query,setQuery,status,setStatus}} label={'Search '+kind} options={kind==='images'?null:[['new','New drafts'],['existing','Already exists'],['review','Needs review']]}/>{editable&&<s-stack direction="inline" gap="small" alignItems="center"><s-text>{fmt(selected)} of {fmt(raw.length)} included</s-text><s-button onClick={()=>selectRows(kind,rows,true)}>Include results</s-button><s-button onClick={()=>selectRows(kind,rows,false)}>Exclude results</s-button></s-stack>}</s-stack>} renderRow={r=>kind==='images'?[<s-thumbnail src={r.url} alt={r.alt||''} size="base"/>,r.title,<s-link href={r.url} target="_blank">Open image</s-link>]:[
      recordName(r,linkTo(activeId,kind+'/'+encodeURIComponent(r.handle))),
      <s-checkbox label="Include" accessibilityLabel={'Include '+r.title} checked={!selection.has(r.handle)} disabled={!editable} onChange={e=>selectRows(kind,[r],checkedValue(e))}/>,
      <Status value={resourceStatus(r)}/>,
      ...(kind==='products'?[r.input?.vendor||'—',r.input?fmt(r.input.variants?.length):'—',productPrice(r,plan.target.currency)]:[r.handles?fmt(r.handles.length):'—'])
    ]}/>
  </s-page>
}
export function ResourceDetail({kind,handle,plan,activePlan,activeId,excluded,excludedCollections,selectionLocked,selectRows,inspectDestination}){
  const r=(plan[kind]||[]).find(p=>p.handle===handle);
  if(!r)return <Unavailable/>;
  const selected=!(kind==='products'?excluded:excludedCollections).has(handle);
  const input=r.input;
  const images=input?.files|| (input?.image?[{originalSource:input.image.src,alt:input.image.altText}]:[]);
  const variants=input?.variants||[];
  return <s-page heading={r.title}>
    <Back href={linkTo(activeId,kind)}>{titleCase(kind)}</Back>
    {!selectionLocked&&<s-button slot="primary-action" variant="primary" onClick={()=>selectRows(kind,[r],!selected)}>{selected?'Exclude from migration':'Include in migration'}</s-button>}
    {r.existingId&&<s-button slot="secondary-actions" onClick={()=>inspectDestination(kind==='products'?'product':'collection',r.existingId)}>Inspect destination</s-button>}
    <s-section heading="Details"><s-stack gap="base"><Status value={resourceStatus(r)}/><Info label="Title">{r.title}</Info><Info label="Destination handle">{r.handle}</Info>{input?.vendor&&<Info label="Vendor">{input.vendor}</Info>}{input?.productType&&<Info label="Product type">{input.productType}</Info>}{input?.descriptionHtml&&<Info label="Description">{plain(input.descriptionHtml)}</Info>}{input?.tags?.length>0&&<Info label="Tags">{input.tags.join(', ')}</Info>}{r.issue&&<s-banner tone="warning">{r.issue}</s-banner>}{r.existingId&&<s-banner tone="info">A matching destination handle already exists. This migration will preserve the existing record; full source details were not retained.</s-banner>}</s-stack></s-section>
    {!!images.length&&<s-section heading="Media"><s-stack direction="inline" gap="small">{images.slice(0,12).map((f,i)=><s-thumbnail key={i} src={f.originalSource} alt={f.alt||''} size="large"/>)}</s-stack>{images.length>12&&<s-text color="subdued">{images.length-12} more images are available in the catalog.</s-text>}</s-section>}
    {kind==='products'&&!!variants.length&&<><s-section><s-heading>Variants</s-heading></s-section><Table rows={variants.map((v,i)=>({...v,id:'v'+i}))} columns={[{label:'Variant',slot:'primary'},{label:'SKU',slot:'secondary'},{label:'Price',slot:'labeled'},{label:'Stock',slot:'labeled'}]} renderRow={v=>[(v.optionValues||[]).map(o=>o.name).join(' / ')||'Default',v.inventoryItem?.sku||v.sku||'—',v.price!=null?v.price+' '+plan.target.currency:'—',v.inventoryQuantities?.length?v.inventoryQuantities.map(q=>q.quantity).join(', '):'Not imported']}/></>}
    {kind==='collections'&&r.handles&&<><s-section heading="Products"><s-paragraph>{fmt(r.handles.length)} selected source members.</s-paragraph></s-section><Table rows={r.handles.map(h=>({handle:h,title:plan.products.find(p=>p.handle===h)?.title||h}))} columns={[{label:'Product',slot:'primary'}]} renderRow={p=>[<s-link href={linkTo(activeId,'products/'+encodeURIComponent(p.handle))}>{p.title}</s-link>]}/></>}
    <s-section slot="aside" heading="Import"><s-stack gap="base"><Info label="Selection">{selected?'Included':'Excluded'}</Info><Info label="Action">{r.issue?'Skip — needs review':r.existingId?'Preserve existing record':'Create draft'}</Info>{r.existingId&&destinationLink(kind,r.existingId,'Open existing record in Shopify')}</s-stack></s-section>
  </s-page>
}
export function Review({activePlan:p,activeId,permission,currency,setPermission,setCurrency,runImport,busy,error,headerWarning,blocked,restoring}){
  const counts=countsFor(p),newProducts=p.products.filter(r=>r.input).length,newCollections=p.collections.filter(r=>r.input).length;
  const skipped=p.products.length+p.collections.length-newProducts-newCollections,overLimit=p.products.length+p.collections.length>500;
  return <s-page heading="Review migration">
    <Back href={migrationPath(activeId)}>Migration</Back>
    <s-button slot="primary-action" variant="primary" commandFor="confirm-import" command="--show" disabled={!permission||!currency||!!busy||blocked||overLimit||(!restoring&&newProducts+newCollections===0)}>Import catalog</s-button>
    {headerWarning}<Notice error={error}/>{overLimit&&<s-banner tone="warning">Select at most 500 records; use the next product batch action on the migration overview.</s-banner>}
    <s-section heading="Import summary"><s-stack gap="base"><Info label="Source">{p.origin}</Info><Info label="Destination">{p.target.name||p.target.domain}</Info><s-divider/><Info label="New draft products">{fmt(newProducts)}</Info><Info label="New unpublished collections">{fmt(newCollections)}</Info><Info label="Skipped records">{fmt(skipped)}</Info><Info label="Images">{fmt(counts.images)}</Info><s-link href={linkTo(activeId,'products')}>Review product selection</s-link><s-link href={linkTo(activeId,'collections')}>Review collection selection</s-link></s-stack></s-section>
    {skipped>0&&<s-banner tone="warning">{fmt(skipped)} records will be skipped because they already exist or require review.</s-banner>}
    <s-section heading="Confirmation"><s-stack gap="base"><s-checkbox label="I have permission to reuse this catalog and its images." checked={permission} onChange={e=>setPermission(checkedValue(e))}/><s-checkbox label={p.sourceCurrency?'I verified '+p.sourceCurrency+' → '+p.target.currency+' at multiplier '+p.fx+'.':'I verified the source prices for '+p.target.currency+'; no conversion is applied.'} checked={currency} onChange={e=>setCurrency(checkedValue(e))}/></s-stack></s-section>
    <s-section slot="aside" heading="Import behavior"><s-stack gap="small"><Info label="Products">Create as draft</Info><Info label="Existing records">Skip matching handles</Info><Info label="Execution">Keep StoreClone open</Info></s-stack></s-section>
    <s-modal id="confirm-import" heading="Import selected catalog?"><s-paragraph>This will submit {fmt(newProducts)} new products and {fmt(newCollections)} new collections to {p.target.domain}. Existing records are preserved. Review submitted media and stock before publication.</s-paragraph><s-button slot="secondary-actions" commandFor="confirm-import" command="--hide">Cancel</s-button><s-button slot="primary-action" variant="primary" commandFor="confirm-import" command="--hide" disabled={!permission||!currency||!!busy||blocked||overLimit} onClick={runImport}>Import catalog</s-button></s-modal>
  </s-page>
}
export function Activity({activePlan:p,activeId,phase,results,busy,progress,error,headerWarning,stop,runImport,permission,currency,beginNew}){
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all');
  const rows=results.filter(r=>(status==='all'||r.status===status)&&[r.title,r.handle,r.detail].some(v=>String(v||'').toLowerCase().includes(query.toLowerCase())));
  const total=p.products.length+p.collections.length,done=progress?.[0]??results.length;
  const submitted=results.filter(r=>r.status==='created').length,review=results.filter(r=>r.status==='review').length,skipped=results.filter(r=>r.status==='skipped').length;
  return <s-page heading="Migration activity" inlineSize="large">
    <Back href={migrationPath(activeId)}>Migration</Back>
    {busy==='import'?<s-button slot="primary-action" variant="primary" onClick={stop}>Pause migration</s-button>:phase==='paused'?<s-button slot="primary-action" variant="primary" disabled={!permission||!currency} onClick={runImport}>Resume migration</s-button>:phase==='draft'?<s-button slot="primary-action" variant="primary" href={linkTo(activeId,'review')}>Review migration</s-button>:<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>New migration</s-button>}
    {headerWarning}<Notice error={error}/>
    <s-section heading="Progress"><s-stack gap="base"><Status value={phase}/><s-heading>{fmt(done)} of {fmt(total)} records processed</s-heading>{busy==='import'&&<s-stack direction="inline" gap="base" alignItems="center"><s-spinner accessibilityLabel="Import in progress"/><s-text>Keep StoreClone open. Pausing finishes the current batch.</s-text></s-stack>}<s-stack direction="inline" gap="large"><Info label="Submitted">{fmt(submitted)}</Info><Info label="Skipped">{fmt(skipped)}</Info><Info label="Needs review">{fmt(review)}</Info></s-stack></s-stack></s-section>
    {phase==='interrupted'&&<s-banner tone="warning">A write may have been submitted before the interruption. Check the destination, reconnect and scan again. Do not replay uncertain writes.</s-banner>}
    <Table rows={rows} columns={[{label:'Resource',slot:'primary'},{label:'Type',slot:'secondary'},{label:'Status',slot:'inline'},{label:'Details',slot:'labeled'}]} filters={<Filters {...{query,setQuery,status,setStatus}} label="Search migration records" options={['created','skipped','review','verified','retryable','archived'].map(v=>[v,statusLabels[v]])}/>} empty={busy==='import'?'Records appear as each batch finishes.':'No records processed.'} renderRow={r=>[destinationLink(r.kind==='product'?'products':'collections',r.id,r.title)||r.title,titleCase(r.kind),<Status value={r.status}/>,r.detail||(r.status==='created'?'Submitted — verify in Shopify':'—')]}/>
    {phase==='complete'||phase==='review'?<s-banner tone="info">Shopify processes images asynchronously. Review media and inventory in Admin before publishing products.</s-banner>:null}
  </s-page>
}
export function Settings({identity,prefs,save,saved,pending,archive,clearBlock,busy,error}){
  const [form,setForm]=useState(prefs),[saving,setSaving]=useState(false),[archiveConfirm,setArchiveConfirm]=useState(false),[resolveConfirm,setResolveConfirm]=useState(false);
  const [orderCheck,setOrderCheck]=useState(null);
  useEffect(()=>setForm(prefs),[prefs]);
  const dirty=JSON.stringify(form)!==JSON.stringify(prefs);
  async function submit(){setSaving(true);try{await save(form)}finally{setSaving(false)}}
  async function verifyOrders(){
    setOrderCheck({pending:true});
    try{
      const hasOlderOrder=await checkHistoricalOrders();
      setOrderCheck(hasOlderOrder
        ? {tone:'success',message:'Verified an order older than 60 days.'}
        : {tone:'info',message:'read_all_orders granted. No orders older than 60 days found.'});
    }catch(error){
      setOrderCheck({tone:'critical',message:error.message});
    }
  }
  return <s-page heading="Settings">
    <s-button slot="primary-action" variant="primary" disabled={!dirty||saving} loading={saving} onClick={submit}>Save</s-button>
    {dirty&&<s-button slot="secondary-actions" onClick={()=>setForm(prefs)} disabled={saving}>Discard</s-button>}
    <s-section heading="Migration defaults"><s-stack gap="base"><s-number-field label="Products to sample (%)" value={form.percentage} min={1} max={100} step={1} onInput={e=>setForm({...form,percentage:inputValue(e)})}/><s-checkbox label="Demo migration by default" checked={form.demo} onChange={e=>setForm({...form,demo:checkedValue(e)})}/><FieldChoices fields={form.fields} setFields={fields=>setForm({...form,fields})}/></s-stack></s-section>
    <Notice error={error}/>
    <s-section heading="Historical order access">
      <s-stack gap="base">
        <s-button onClick={verifyOrders} loading={orderCheck?.pending}>Verify historical order access</s-button>
        {orderCheck?.message&&<s-banner tone={orderCheck.tone}>{orderCheck.message}</s-banner>}
      </s-stack>
    </s-section>
    {!pending&&saved?.active?.rows?.some(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)&&<s-section heading="Archive selected migration drafts"><s-paragraph>Only unchanged drafts from the latest batch qualify; no product, image or collection is deleted.</s-paragraph><s-checkbox label="I have reviewed these drafts and want to archive individual products." checked={archiveConfirm} onChange={e=>setArchiveConfirm(checkedValue(e))}/><Table rows={saved.active.rows.filter(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)} columns={[{label:'Product'},{label:'Action'}]} renderRow={r=>[r.handle,<s-button disabled={!!busy||!archiveConfirm} onClick={()=>{setArchiveConfirm(false);archive(r.handle)}}>Archive draft</s-button>]}/></s-section>}
    {!pending&&!!saved?.blocked?.length&&<s-section heading="Uncertain outcomes"><s-paragraph>Inspect Shopify before clearing a block. Clearing permits a fresh preview; it does not replay a write.</s-paragraph><s-checkbox label="I manually reviewed the destination record." checked={resolveConfirm} onChange={e=>setResolveConfirm(checkedValue(e))}/><Table rows={saved.blocked} columns={[{label:'Source identity'},{label:'Action'}]} renderRow={r=>[r.join(' · '),<s-button disabled={!!busy||!resolveConfirm} onClick={()=>{setResolveConfirm(false);clearBlock(r)}}>Clear block</s-button>]}/></s-section>}
    <s-section heading="Data and privacy"><s-paragraph>Migration checkpoints, history and named presets are stored in Shopify. Device-local previews and preferences contain no source credentials or raw catalog payloads. Imports require this extension to remain open.</s-paragraph></s-section>
    <s-section slot="aside" heading="Current store"><s-stack gap="small"><Info label="Shop">{identity.name}</Info><Info label="Domain">{identity.myshopifyDomain}</Info><Info label="Currency">{identity.currencyCode}</Info></s-stack></s-section>
  </s-page>
}
export function Unavailable(){return <s-page heading="Migration unavailable"><Back href="/migrations">Migrations</Back><Empty heading="This catalog is not available in this session" action={<s-button href="/migrations" variant="primary">View migrations</s-button>}>Open a recorded migration summary or scan the source again to recover the catalog.</Empty></s-page>}
