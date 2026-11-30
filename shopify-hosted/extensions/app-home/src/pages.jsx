import {translate} from './i18n.js';
import {useEffect,useMemo,useState} from 'preact/hooks';
import {checkHistoricalOrders} from './additional.js';
import {migrationPath,resourceStatus,filterResources,pageRows} from './workspace.js';

const fmt=n=>Number(n||0).toLocaleString();
const when=x=>x?new Date(x).toLocaleString():'—';
const titleCase=x=>String(x||'').replace(/_/g,' ').replace(/^./,c=>c.toUpperCase());
const platformName=x=>x==='woocommerce'?'WooCommerce':'Shopify';
const statusLabels={draft:'Draft',running:translate('rt'),paused:'Paused',complete:translate('rg'),review:translate('ru'),interrupted:translate('ri'),created:translate('rv'),skipped:'Skipped',verified:'Verified',existing:translate('rw'),new:translate('rx'),retryable:translate('ry'),archived:'Archived'};
const statusTones={complete:'success',running:'info',paused:'warning',review:'warning',interrupted:'warning',created:'info',verified:'success',new:'success'};
function Status({value}){return <s-badge tone={statusTones[value]||'auto'}>{statusLabels[value]||titleCase(value)}</s-badge>}
function Back({href,children}){return <s-link slot="breadcrumb-actions" href={href}>{children}</s-link>}
function Notice({error,children}){return error?<s-banner tone="critical" heading={translate('y0')}>{error}</s-banner>:children||null}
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
function Filters({query,setQuery,status,setStatus,options,label='Search records'}){return <s-stack gap="small"><s-search-field label={label} placeholder={label} value={query} onInput={e=>setQuery(inputValue(e))}/>{options&&<s-select label="Status" value={status} onChange={e=>setStatus(inputValue(e))}><s-option value="all">{translate('r1t')}</s-option>{options.map(([v,n])=><s-option key={v} value={v}>{n}</s-option>)}</s-select>}</s-stack>}
export function Migrations({history,beginNew,headerWarning}){
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all');
  const rows=history.filter(r=>(status==='all'||r.state===status)&&[r.source,r.platform,r.id].some(x=>String(x||'').toLowerCase().includes(query.toLowerCase())));
  return <s-page heading={translate('rr')} inlineSize="large">
    {history.length>0&&<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>{translate('q2')}</s-button>}<s-button slot="secondary-actions" href="/full-migration">{translate('y1')}</s-button>{headerWarning}
    {history.length?<Table rows={rows} columns={[{label:translate('r1l'),slot:'primary'},{label:'Status',slot:'inline'},{label:translate('r1e'),numeric:true,slot:'labeled'},{label:translate('r1m'),numeric:true,slot:'labeled'},{label:translate('r15'),slot:'secondary'}]} renderRow={r=>[<s-stack gap="small-200"><s-link href={migrationPath(r.id)}>{r.source}</s-link><s-text color="subdued">{platformName(r.platform)}</s-text></s-stack>,<Status value={activityState(r)}/>,fmt(r.counts?.products),fmt(r.processed)+' / '+fmt(r.total),when(r.updated)]} filters={<Filters {...{query,setQuery,status,setStatus}} label={translate('q0')} options={Object.entries(statusLabels).filter(([v])=>['draft','running','paused','complete','review','interrupted'].includes(v))}/>}/>:<Empty heading={translate('y2')} action={<s-button variant="primary" onClick={()=>beginNew()}>{translate('q2')}</s-button>}>{translate('y3')}<s-link href="/full-migration">{translate('y4')}</s-link></Empty>}
  </s-page>
}
export function SourceCatalogs({history,activeId,activePlan,beginNew}){
  const [q,setQ]=useState('');
  const sources=[...new Map([...history].reverse().map(r=>[r.platform+':'+r.source,r])).values()].reverse().filter(r=>r.source.toLowerCase().includes(q.toLowerCase()));
  return <s-page heading={translate('q1')} inlineSize="large">
    {history.length>0&&<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>{translate('r1u')}</s-button>}
    {history.length?<Table rows={sources} columns={[{label:'Source',slot:'primary'},{label:translate('r13'),slot:'inline'},{label:translate('r1e'),numeric:true,slot:'labeled'},{label:translate('r15'),slot:'secondary'},{label:'Action',slot:'labeled'}]} filters={<Filters query={q} setQuery={setQ} label={translate('yy1')}/>} renderRow={r=>[<s-link href={migrationPath(r.id)}>{r.source}</s-link>,platformName(r.platform),fmt(r.sourceProductCount),when(r.updated),activePlan&&r.id===activeId?<s-link href={linkTo(activeId,'products')}>{translate('r1v')}</s-link>:<s-button onClick={()=>beginNew(r)}>{translate('r1w')}</s-button>]}/>:<Empty heading={translate('yy2')} action={<s-button onClick={()=>beginNew()} variant="primary">{translate('qk')}</s-button>}>{translate('y5')}</Empty>}
  </s-page>
}
export function SourceForm({go,platform,source,consumerKey,secret,setKey,setSecret,error,choosePlatform,setSource,next,restoring,presets,loadPreset,deletePreset}){
  return <s-page heading={translate('q2')} inlineSize="small">
    <Back href="/migrations">Migrations</Back><s-button slot="primary-action" variant="primary" disabled={!source.trim()||platform==='woocommerce'&&(!consumerKey.trim()||!secret.trim())} onClick={next}>{translate('r1x')}</s-button>
    <Notice error={error}/>
    {!restoring&&!!presets?.length&&<s-section heading={translate('yy3')}><s-stack gap="small">{presets.map(p=><s-stack key={p.name} direction="inline" gap="small"><s-text>{p.name}</s-text><s-button onClick={()=>loadPreset(p.settings)}>{translate('r1y')}</s-button><s-button onClick={()=>deletePreset(p.name)}>Remove</s-button></s-stack>)}</s-stack></s-section>}
    <s-section heading={translate('r10')}>
      <s-stack gap="base">
        <s-select label={translate('q3')} disabled={restoring} value={platform} onChange={e=>choosePlatform(inputValue(e))}><s-option value="shopify">Shopify</s-option><s-option value="woocommerce">{translate('r1z')}</s-option></s-select>
        <s-text-field label={platform==='woocommerce'?translate('y6'):translate('y7')} placeholder={translate('yy4')} disabled={restoring} value={source} onInput={e=>setSource(inputValue(e))}/>
        {platform==='woocommerce'&&<><s-text-field label={translate('r11')} type="password" value={consumerKey} onInput={e=>setKey(inputValue(e))}/><s-text-field label={translate('q4')} type="password" value={secret} onInput={e=>setSecret(inputValue(e))}/><s-paragraph>{translate('y8')}</s-paragraph></>}
        {platform==='shopify'&&<s-paragraph>{translate('y9')}</s-paragraph>}
      </s-stack>
    </s-section>
  </s-page>
}
function FieldChoices({fields,setFields,disabled=false}){
  const labels={images:'Images',description:translate('rk'),vendor:'Vendor',tags:'Tags',collections:translate('rz'),metadata:translate('ya')};
  return <s-stack gap="small">{Object.entries(labels).map(([k,label])=><s-checkbox key={k} label={label} checked={fields[k]!==false} disabled={disabled} onChange={e=>setFields({...fields,[k]:checkedValue(e)})}/>)}</s-stack>
}
export function OptionsForm({go,platform,source,percentage,setPercentage,fx,setFx,stock,setStock,locations,locationError,demo,setDemo,fields,setFields,busy,error,scanProgress,scan,stop,restoring,markup,setMarkup,vendor,setVendor,type,setType,suggestions,setSuggestions,saveNamedPreset}){
  const [presetName,setPresetName]=useState('');
  const locked=!!busy||restoring;
  return <s-page heading={translate('q5')}>
    <Back href="/migrations/new">Source store</Back>
    <s-button slot="primary-action" variant="primary" loading={busy==='scan'} disabled={!!busy||!source} onClick={scan}>{translate('r20')}</s-button>
    <Notice error={error}/>{busy==='scan'&&<s-banner heading={translate('q6')}><s-stack gap="small"><s-text>{scanProgress||translate('yb')}</s-text><s-button onClick={stop}>{translate('rs')}</s-button></s-stack></s-banner>}
    <s-section heading={translate('q7')}>
      <s-stack gap="base"><s-number-field label={translate('yy5')} details={translate('yc')} min={1} max={100} step={1} value={percentage} disabled={locked} onInput={e=>setPercentage(inputValue(e))}/>
      <s-checkbox label={translate('yd')} checked={demo} disabled={locked} onChange={e=>setDemo(checkedValue(e))}/></s-stack>
    </s-section>
    <s-section heading={translate('yy6')}><s-paragraph>{translate('ye')}</s-paragraph><FieldChoices {...{fields,setFields}} disabled={locked}/></s-section>
    {platform==='woocommerce'&&<s-section heading={translate('yy7')}><s-stack gap="base"><s-number-field label={translate('yy8')} value={fx} min={0.000001} step={0.000001} disabled={locked} onInput={e=>setFx(inputValue(e))}/><s-select label={translate('yy9')} value={stock||'none'} disabled={locked||!!locationError} onChange={e=>setStock(inputValue(e)==='none'?'':inputValue(e))}><s-option value="none">{translate('ql')}</s-option>{locations.map(l=><s-option key={l.id} value={l.id}>{l.name}</s-option>)}</s-select>{locationError&&<s-banner tone="warning">{locationError}</s-banner>}</s-stack></s-section>}
    <s-section heading={translate('q8')}><s-stack gap="base"><s-number-field label={translate('yy10')} value={markup} min={-99} max={1000} disabled={locked} onInput={e=>setMarkup(inputValue(e))}/><s-text-field label={translate('yf')} value={vendor} disabled={locked} onInput={e=>setVendor(inputValue(e))}/><s-text-field label={translate('yg')} value={type} disabled={locked} onInput={e=>setType(inputValue(e))}/><s-checkbox label={translate('yh')} checked={suggestions} disabled={locked} onChange={e=>setSuggestions(checkedValue(e))}/></s-stack></s-section>
    {!restoring&&<s-section heading={translate('yy11')}><s-stack gap="small"><s-text-field label={translate('r12')} value={presetName} onInput={e=>setPresetName(inputValue(e))}/><s-button disabled={!!busy||!presetName.trim()} onClick={()=>saveNamedPreset(presetName)}>{translate('r21')}</s-button></s-stack></s-section>}
    <s-section slot="aside" heading="Source"><Info label={translate('r13')}>{platformName(platform)}</Info><Info label="Store">{source||'Not selected'}</Info><s-divider/><s-text color="subdued">{translate('yi')}</s-text></s-section>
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
    {canReview?<s-button slot="primary-action" variant="primary" href={linkTo(id,'review')}>{translate('qd')}</s-button>:p?<s-button slot="primary-action" variant="primary" href={linkTo(id,'activity')}>{translate('qm')}</s-button>:<s-button slot="primary-action" variant="primary" onClick={()=>beginNew(r)}>{translate('qn')}</s-button>}
    {canReview&&<s-button slot="secondary-actions" onClick={saveSelection}>{translate('r22')}</s-button>}
    {headerWarning}
    <s-section heading={translate('r14')}><s-stack gap="base"><Status value={status}/><Info label={translate('q3')}>{platformName(p?.platform||r?.platform)}</Info><Info label={translate('r10')}>{source}</Info><Info label={translate('r15')}>{when(r?.updated)}</Info></s-stack></s-section>
    {canReview&&!restoring&&<s-section heading={translate('q9')}><s-stack direction="inline" gap="small"><s-button disabled={selectionLocked} onClick={newBatch}>{translate('yj')}</s-button><s-button disabled={collectionOnly||selectionLocked} onClick={onlyCollections}>{translate('qo')}</s-button>{collectionOnly&&<s-button onClick={resetCollectionMode}>{translate('yk')}</s-button>}</s-stack><s-paragraph>{translate('yl')}</s-paragraph></s-section>}
    {!!p?.mappingHints?.length&&<s-banner heading={translate('ym')}>{p.mappingHints.slice(0,8).map(h=><s-paragraph key={h.field+h.source}>{h.source} → {h.target}</s-paragraph>)}</s-banner>}
    <s-section heading={translate('yy12')}><s-stack gap="base">
      {['products','collections','images'].map(k=><s-stack key={k} direction="inline" justifyContent="space-between" alignItems="center"><s-text>{titleCase(k)}</s-text><s-text>{fmt(counts[k])}</s-text>{p&&<s-link href={linkTo(id,k)}>View {k}</s-link>}</s-stack>)}
      <Info label={translate('r16')}>{fmt(counts.variants)}</Info>
    </s-stack></s-section>
    {p?.warnings?.length>0&&<s-section heading={translate('r17')}><s-stack gap="small">{p.warnings.slice(0,10).map((w,i)=><s-text key={i}>{w}</s-text>)}{p.warnings.length>10&&<s-text color="subdued">{p.warnings.length-10}{translate('yn')}</s-text>}</s-stack></s-section>}
    <s-section heading={translate('r18')}><s-stack gap="small"><Info label={translate('qa')}>{fmt(p?.sourceProductCount??r?.sourceProductCount)}{translate('yo')}</Info>{status!=='draft'&&<><s-divider/><Info label={translate('qb')}>{fmt(p?results.length:r?.processed)} / {fmt(p?p.products.length+p.collections.length:r?.total)}</Info><Info label="Status">{statusLabels[status]}</Info></>}{!p&&<s-banner tone="info">{translate('yp')}</s-banner>}</s-stack></s-section>
    <s-section slot="aside" heading={translate('r19')}><s-stack gap="base"><Info label="Shop">{p?.target?.name||r?.destination}</Info><Info label={translate('r1a')}>{p?.target?.currency||r?.currency}</Info><s-divider/><Info label={translate('r1b')}>Draft</Info><Info label={translate('qc')}>Preserved</Info>{p?.demo&&<s-badge>{translate('qp')}</s-badge>}</s-stack></s-section>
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
  const columns=kind==='images'?[{label:'Image',slot:'primary'},{label:translate('r1n'),slot:'secondary'},{label:'Source',slot:'labeled'}]:kind==='products'?[{label:translate('r1o'),slot:'primary'},{label:'Import',slot:'inline'},{label:'Status',slot:'secondary'},{label:'Vendor',slot:'labeled'},{label:translate('r16'),numeric:true,slot:'labeled'},{label:'Price',numeric:true,slot:'labeled'}]:[{label:translate('r1p'),slot:'primary'},{label:'Import',slot:'inline'},{label:'Status',slot:'secondary'},{label:translate('r1q'),numeric:true,slot:'labeled'}];
  return <s-page heading={kind==='images'?'Images':titleCase(kind)} inlineSize="large">
    <Back href={migrationPath(activeId)}>Migration</Back>
    {phase==='draft'&&<s-button slot="primary-action" variant="primary" href={linkTo(activeId,'review')}>{translate('qd')}</s-button>}
    {editable&&<s-button slot="secondary-actions" onClick={saveSelection}>{translate('r22')}</s-button>}
    <Table key={kind} rows={rows} columns={columns} filters={<s-stack gap="base"><Filters {...{query,setQuery,status,setStatus}} label={'Search '+kind} options={kind==='images'?null:[['new','New drafts'],['existing','Already exists'],['review','Needs review']]}/>{editable&&<s-stack direction="inline" gap="small" alignItems="center"><s-text>{fmt(selected)} of {fmt(raw.length)} included</s-text><s-button onClick={()=>selectRows(kind,rows,true)}>{translate('qq')}</s-button><s-button onClick={()=>selectRows(kind,rows,false)}>{translate('qr')}</s-button></s-stack>}</s-stack>} renderRow={r=>kind==='images'?[<s-thumbnail src={r.url} alt={r.alt||''} size="base"/>,r.title,<s-link href={r.url} target="_blank">{translate('r23')}</s-link>]:[
      recordName(r,linkTo(activeId,kind+'/'+encodeURIComponent(r.handle))),
      <s-checkbox label={translate('r1c')} accessibilityLabel={'Include '+r.title} checked={!selection.has(r.handle)} disabled={!editable} onChange={e=>selectRows(kind,[r],checkedValue(e))}/>,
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
    {r.existingId&&<s-button slot="secondary-actions" onClick={()=>inspectDestination(kind==='products'?'product':'collection',r.existingId)}>{translate('qs')}</s-button>}
    <s-section heading={translate('r1d')}><s-stack gap="base"><Status value={resourceStatus(r)}/><Info label="Title">{r.title}</Info><Info label={translate('yy13')}>{r.handle}</Info>{input?.vendor&&<Info label="Vendor">{input.vendor}</Info>}{input?.productType&&<Info label={translate('ro')}>{input.productType}</Info>}{input?.descriptionHtml&&<Info label={translate('rn')}>{plain(input.descriptionHtml)}</Info>}{input?.tags?.length>0&&<Info label="Tags">{input.tags.join(', ')}</Info>}{r.issue&&<s-banner tone="warning">{r.issue}</s-banner>}{r.existingId&&<s-banner tone="info">{translate('yq')}</s-banner>}</s-stack></s-section>
    {!!images.length&&<s-section heading="Media"><s-stack direction="inline" gap="small">{images.slice(0,12).map((f,i)=><s-thumbnail key={i} src={f.originalSource} alt={f.alt||''} size="large"/>)}</s-stack>{images.length>12&&<s-text color="subdued">{images.length-12}{translate('yr')}</s-text>}</s-section>}
    {kind==='products'&&!!variants.length&&<><s-section><s-heading>{translate('r16')}</s-heading></s-section><Table rows={variants.map((v,i)=>({...v,id:'v'+i}))} columns={[{label:translate('r1r'),slot:'primary'},{label:'SKU',slot:'secondary'},{label:'Price',slot:'labeled'},{label:'Stock',slot:'labeled'}]} renderRow={v=>[(v.optionValues||[]).map(o=>o.name).join(' / ')||'Default',v.inventoryItem?.sku||v.sku||'—',v.price!=null?v.price+' '+plan.target.currency:'—',v.inventoryQuantities?.length?v.inventoryQuantities.map(q=>q.quantity).join(', '):'Not imported']}/></>}
    {kind==='collections'&&r.handles&&<><s-section heading={translate('r1e')}><s-paragraph>{fmt(r.handles.length)}{translate('ys')}</s-paragraph></s-section><Table rows={r.handles.map(h=>({handle:h,title:plan.products.find(p=>p.handle===h)?.title||h}))} columns={[{label:translate('r1o'),slot:'primary'}]} renderRow={p=>[<s-link href={linkTo(activeId,'products/'+encodeURIComponent(p.handle))}>{p.title}</s-link>]}/></>}
    <s-section slot="aside" heading="Import"><s-stack gap="base"><Info label={translate('r1f')}>{selected?'Included':'Excluded'}</Info><Info label="Action">{r.issue?'Skip — needs review':r.existingId?translate('yt'):'Create draft'}</Info>{r.existingId&&destinationLink(kind,r.existingId,translate('yu'))}</s-stack></s-section>
  </s-page>
}
export function Review({activePlan:p,activeId,permission,currency,setPermission,setCurrency,runImport,busy,error,headerWarning,blocked,restoring}){
  const counts=countsFor(p),newProducts=p.products.filter(r=>r.input).length,newCollections=p.collections.filter(r=>r.input).length;
  const skipped=p.products.length+p.collections.length-newProducts-newCollections,overLimit=p.products.length+p.collections.length>500;
  return <s-page heading={translate('qd')}>
    <Back href={migrationPath(activeId)}>Migration</Back>
    <s-button slot="primary-action" variant="primary" commandFor="confirm-import" command="--show" disabled={!permission||!currency||!!busy||blocked||overLimit||(!restoring&&newProducts+newCollections===0)}>{translate('qt')}</s-button>
    {headerWarning}<Notice error={error}/>{overLimit&&<s-banner tone="warning">{translate('yv')}</s-banner>}
    <s-section heading={translate('qe')}><s-stack gap="base"><Info label="Source">{p.origin}</Info><Info label={translate('r19')}>{p.target.name||p.target.domain}</Info><s-divider/><Info label={translate('yy14')}>{fmt(newProducts)}</Info><Info label={translate('yw')}>{fmt(newCollections)}</Info><Info label={translate('qf')}>{fmt(skipped)}</Info><Info label="Images">{fmt(counts.images)}</Info><s-link href={linkTo(activeId,'products')}>{translate('yx')}</s-link><s-link href={linkTo(activeId,'collections')}>{translate('yy')}</s-link></s-stack></s-section>
    {skipped>0&&<s-banner tone="warning">{fmt(skipped)}{translate('yz')}</s-banner>}
    <s-section heading={translate('r1g')}><s-stack gap="base"><s-checkbox label={translate('y10')} checked={permission} onChange={e=>setPermission(checkedValue(e))}/><s-checkbox label={p.sourceCurrency?'I verified '+p.sourceCurrency+' → '+p.target.currency+' at multiplier '+p.fx+'.':translate('y11')+p.target.currency+translate('y12')} checked={currency} onChange={e=>setCurrency(checkedValue(e))}/></s-stack></s-section>
    <s-section slot="aside" heading={translate('qg')}><s-stack gap="small"><Info label={translate('r1e')}>Create as draft</Info><Info label={translate('qh')}>Skip matching handles</Info><Info label={translate('r1h')}>Keep StoreClone open</Info></s-stack></s-section>
    <s-modal id="confirm-import" heading={translate('y13')}><s-paragraph>This will submit {fmt(newProducts)} new products and {fmt(newCollections)} new collections to {p.target.domain}{translate('y14')}</s-paragraph><s-button slot="secondary-actions" commandFor="confirm-import" command="--hide">Cancel</s-button><s-button slot="primary-action" variant="primary" commandFor="confirm-import" command="--hide" disabled={!permission||!currency||!!busy||blocked||overLimit} onClick={runImport}>{translate('qt')}</s-button></s-modal>
  </s-page>
}
export function Activity({activePlan:p,activeId,phase,results,busy,progress,error,headerWarning,stop,runImport,permission,currency,beginNew}){
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all');
  const rows=results.filter(r=>(status==='all'||r.status===status)&&[r.title,r.handle,r.detail].some(v=>String(v||'').toLowerCase().includes(query.toLowerCase())));
  const total=p.products.length+p.collections.length,done=progress?.[0]??results.length;
  const submitted=results.filter(r=>r.status==='created').length,review=results.filter(r=>r.status==='review').length,skipped=results.filter(r=>r.status==='skipped').length;
  return <s-page heading={translate('yy15')} inlineSize="large">
    <Back href={migrationPath(activeId)}>Migration</Back>
    {busy==='import'?<s-button slot="primary-action" variant="primary" onClick={stop}>{translate('qu')}</s-button>:phase==='paused'?<s-button slot="primary-action" variant="primary" disabled={!permission||!currency} onClick={runImport}>{translate('qv')}</s-button>:phase==='draft'?<s-button slot="primary-action" variant="primary" href={linkTo(activeId,'review')}>{translate('qd')}</s-button>:<s-button slot="primary-action" variant="primary" onClick={()=>beginNew()}>{translate('q2')}</s-button>}
    {headerWarning}<Notice error={error}/>
    <s-section heading={translate('r1i')}><s-stack gap="base"><Status value={phase}/><s-heading>{fmt(done)} of {fmt(total)} records processed</s-heading>{busy==='import'&&<s-stack direction="inline" gap="base" alignItems="center"><s-spinner accessibilityLabel={translate('yy16')}/><s-text>{translate('y15')}</s-text></s-stack>}<s-stack direction="inline" gap="large"><Info label={translate('rv')}>{fmt(submitted)}</Info><Info label={translate('r1j')}>{fmt(skipped)}</Info><Info label={translate('ru')}>{fmt(review)}</Info></s-stack></s-stack></s-section>
    {phase==='interrupted'&&<s-banner tone="warning">{translate('y16')}</s-banner>}
    <Table rows={rows} columns={[{label:translate('r1n'),slot:'primary'},{label:'Type',slot:'secondary'},{label:'Status',slot:'inline'},{label:translate('r1d'),slot:'labeled'}]} filters={<Filters {...{query,setQuery,status,setStatus}} label={translate('y17')} options={['created','skipped','review','verified','retryable','archived'].map(v=>[v,statusLabels[v]])}/>} empty={busy==='import'?translate('y18'):'No records processed.'} renderRow={r=>[destinationLink(r.kind==='product'?'products':'collections',r.id,r.title)||r.title,titleCase(r.kind),<Status value={r.status}/>,r.detail||(r.status==='created'?translate('y19'):'—')]}/>
    {phase==='complete'||phase==='review'?<s-banner tone="info">{translate('y1a')}</s-banner>:null}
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
        ? {tone:'success',message:translate('y1b')}
        : {tone:'info',message:translate('y1c')});
    }catch(error){
      setOrderCheck({tone:'critical',message:error.message});
    }
  }
  return <s-page heading={translate('r1k')}>
    <s-button slot="primary-action" variant="primary" disabled={!dirty||saving} loading={saving} onClick={submit}>Save</s-button>
    {dirty&&<s-button slot="secondary-actions" onClick={()=>setForm(prefs)} disabled={saving}>Discard</s-button>}
    <s-section heading={translate('yy17')}><s-stack gap="base"><s-number-field label={translate('yy18')} value={form.percentage} min={1} max={100} step={1} onInput={e=>setForm({...form,percentage:inputValue(e)})}/><s-checkbox label={translate('y1d')} checked={form.demo} onChange={e=>setForm({...form,demo:checkedValue(e)})}/><FieldChoices fields={form.fields} setFields={fields=>setForm({...form,fields})}/></s-stack></s-section>
    <Notice error={error}/>
    <s-section heading={translate('yy19')}>
      <s-stack gap="base">
        <s-button onClick={verifyOrders} loading={orderCheck?.pending}>{translate('y1e')}</s-button>
        {orderCheck?.message&&<s-banner tone={orderCheck.tone}>{orderCheck.message}</s-banner>}
      </s-stack>
    </s-section>
    {!pending&&saved?.active?.rows?.some(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)&&<s-section heading={translate('y1f')}><s-paragraph>{translate('y1g')}</s-paragraph><s-checkbox label={translate('y1h')} checked={archiveConfirm} onChange={e=>setArchiveConfirm(checkedValue(e))}/><Table rows={saved.active.rows.filter(r=>r.kind==='product'&&r.state==='created'&&r.updatedAt)} columns={[{label:translate('r1o')},{label:'Action'}]} renderRow={r=>[r.handle,<s-button disabled={!!busy||!archiveConfirm} onClick={()=>{setArchiveConfirm(false);archive(r.handle)}}>{translate('qw')}</s-button>]}/></s-section>}
    {!pending&&!!saved?.blocked?.length&&<s-section heading={translate('yy20')}><s-paragraph>{translate('y1i')}</s-paragraph><s-checkbox label={translate('y1j')} checked={resolveConfirm} onChange={e=>setResolveConfirm(checkedValue(e))}/><Table rows={saved.blocked} columns={[{label:translate('r1s')},{label:'Action'}]} renderRow={r=>[r.join(' · '),<s-button disabled={!!busy||!resolveConfirm} onClick={()=>{setResolveConfirm(false);clearBlock(r)}}>{translate('r24')}</s-button>]}/></s-section>}
    <s-section heading={translate('qi')}><s-paragraph>{translate('y1k')}</s-paragraph></s-section>
    <s-section slot="aside" heading={translate('qj')}><s-stack gap="small"><Info label="Shop">{identity.name}</Info><Info label="Domain">{identity.myshopifyDomain}</Info><Info label={translate('r1a')}>{identity.currencyCode}</Info></s-stack></s-section>
  </s-page>
}
export function Unavailable(){return <s-page heading={translate('yy21')}><Back href="/migrations">Migrations</Back><Empty heading={translate('y1l')} action={<s-button href="/migrations" variant="primary">{translate('qx')}</s-button>}>{translate('y1m')}</Empty></s-page>}
