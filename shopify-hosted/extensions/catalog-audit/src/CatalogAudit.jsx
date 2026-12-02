import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {destinationLocations} from '../../app-home/src/admin.js';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {parseMediaAuditIds, parseStockAuditIds, prepareCatalogAudit, prepareStockAudit, prepareStorefrontCatalogAudit, prepareWordPressAudit} from './catalog-audit-export.js';

export default async () => render(<CatalogAudit />, document.body);

function progressText({phase, kind, done, total, parentsDone, parentsTotal, pass}, scope) {
  if (phase === 'products') return `WooCommerce products ${done} of ${total}`;
  if (phase === 'variations') return `WooCommerce products with variations ${parentsDone} of ${parentsTotal}`;
  if (phase === 'wordpress') return `WordPress ${kind} ${done} of ${total}`;
  if (phase === 'wordpress_media') return `WordPress attachments ${done} of ${total}`;
  if (phase === 'wordpress_files') return `Shopify files indexed ${done}`;
  if (phase === 'source') return `Shopify storefront pages read ${done}`;
  if (phase === 'shopify-catalog') return `Destination Shopify ${kind} ${done} of ${total}`;
  if (phase === 'shopify-catalog-details') return 'Verifying Shopify catalog media, barcodes, and inventory';
  if (phase === 'shopify-stock-owners') return `${pass === 'verify' ? 'Rechecking' : 'Reading'} Shopify SKU owners and stock · ${done} of ${total} SKUs`;
  if (phase === 'shopify-stock-tracking') return `${pass === 'verify' ? 'Rechecking' : 'Reading'} all Shopify inventory levels · ${done} of ${total} variants`;
  if (phase === 'verifyStock') return 'Rechecking WooCommerce variants and stock';
  if (phase === 'storefront-collections') return `Shopify collections compared ${done} of ${total}`;
  if (phase === 'redirects') return `Shopify redirects ${done} of ${total}`;
  if (phase === 'shopify') return scope === 'catalog' || scope === 'storefront' ? 'Reading Shopify products and variants' : 'Reading Shopify content';
  if (phase === 'collections') return 'Comparing collections and their members';
  return scope === 'catalog' || scope === 'storefront' ? 'Comparing catalog fields' : `Comparing content ${done} of ${total}`;
}

function CatalogAudit() {
  const [source, setSource] = useState('');
  const [session, setSession] = useState(null);
  const [connection, setConnection] = useState(null);
  const [locations, setLocations] = useState([]);
  const [location, setLocation] = useState('');
  const [includeCollections, setIncludeCollections] = useState(false);
  const [includeRedirects, setIncludeRedirects] = useState(false);
  const [platform, setPlatform] = useState('woo');
  const [storefrontUrl, setStorefrontUrl] = useState('');
  const [sourceCurrency, setSourceCurrency] = useState('');
  const [scope, setScope] = useState('catalog');
  const [blogHandle, setBlogHandle] = useState('');
  const [attachmentIds, setAttachmentIds] = useState('');
  const [attachmentIdError, setAttachmentIdError] = useState('');
  const [stockIds, setStockIds] = useState('');
  const [stockIdError, setStockIdError] = useState('');
  const [report, setReport] = useState(null);
  const [part, setPart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const active = useRef(true), stop = useRef(false), running = useRef(false);
  const file = report?.files[part];
  const href = useMemo(() => file ? csvDownloadUrl(file.csv) : '', [file]);
  const storefront = platform === 'shopify';
  const trackingPreview = !storefront && scope === 'tracking';
  const stockAudit = !storefront && (scope === 'stock' || trackingPreview);
  const actionLabel = storefront ? (includeCollections ? 'Audit storefront and collections' : 'Audit Shopify storefront')
    : trackingPreview ? 'Preview zero-stock tracking'
    : stockAudit ? 'Audit stock and SKU owners'
    : scope === 'content' ? 'Audit WordPress content' : scope === 'media' ? 'Audit WordPress media'
    : includeCollections && includeRedirects ? 'Audit catalog, collections, and redirects'
      : includeCollections ? 'Audit catalog and collections' : includeRedirects ? 'Audit products and redirects' : 'Audit all products';
  const ready = storefront ? Boolean(storefrontUrl.trim()) : Boolean(connection && (!stockAudit || location));

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; };
  }, []);

  async function connect(next) {
    setConnection(next);
    setBusy(true);
    try {
      const options = await destinationLocations();
      if (active.current) {
        setLocations(options);
        if (options.length === 1) setLocation(options[0].id);
      }
    } catch {
      if (active.current) setError('Shopify inventory locations could not be read.');
    } finally {
      if (active.current) setBusy(false);
    }
  }

  async function audit() {
    if (!ready || busy || running.current) return;
    let selectedAttachmentIds, productIds;
    if (!storefront && scope === 'media') {
      try { selectedAttachmentIds = parseMediaAuditIds(attachmentIds); }
      catch (cause) { setAttachmentIdError(cause.message); return; }
    }
    if (stockAudit) {
      try { productIds = parseStockAuditIds(stockIds); }
      catch (cause) { setStockIdError(cause.message); return; }
    }
    running.current = true;
    setBusy(true);
    setError('');
    setReport(null);
    setPart(0);
    setStatus(storefront ? 'Reading the public Shopify storefront'
      : scope === 'catalog' || stockAudit ? 'Reading WooCommerce products' : 'Reading the public WordPress API');
    try {
      const options = {
        stop: () => stop.current,
        onProgress: progress => { if (active.current) setStatus(progressText(progress, storefront ? 'storefront' : scope)); },
      };
      let result;
      if (storefront) result = await prepareStorefrontCatalogAudit(storefrontUrl.trim(), {...options, includeCollections, sourceCurrency: sourceCurrency.trim().toUpperCase()});
      else if (scope === 'catalog') result = await prepareCatalogAudit(connection, {...options, location, includeCollections, includeRedirects});
      else if (stockAudit) result = await prepareStockAudit(connection, {...options, location, productIds, trackingPreview});
      else result = await prepareWordPressAudit(connection, {...options, scope, blogHandle: blogHandle.trim(), attachmentIds: selectedAttachmentIds});
      if (active.current && !stop.current) setReport(result);
    } catch (cause) {
      if (active.current && !stop.current) setError(cause.message || 'The audit could not finish.');
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <s-admin-action heading="StoreClone catalog audit">
    <s-stack gap="base">
      <s-paragraph>Compare products, collections, or public WordPress content and media with Shopify. Download field results as CSV.</s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!connection && <s-select label="Source platform" value={platform} disabled={busy} onChange={event => { setPlatform(event.currentTarget.value); setReport(null); setError(''); }}>
        <s-option value="woo">WooCommerce</s-option>
        <s-option value="shopify">Shopify storefront</s-option>
      </s-select>}
      {storefront ? <>
        <s-text-field label="Source Shopify storefront URL" value={storefrontUrl} disabled={busy} onInput={event => { setStorefrontUrl(event.currentTarget.value); setReport(null); }} />
        <s-text-field label="Source price currency" details="Optional. Enter the three-letter currency shown by the source storefront." value={sourceCurrency} disabled={busy} onInput={event => { setSourceCurrency(event.currentTarget.value); setReport(null); }} />
        <s-checkbox label="Include collections and their members" checked={includeCollections} disabled={busy} onChange={event => { setIncludeCollections(event.currentTarget.checked); setReport(null); }} />
      </> : !connection ? <WooConnect disabled={busy} source={source} setSource={setSource} session={session} setSession={setSession} onConnect={connect} /> : <>
        <s-text>Source {connection.url}</s-text>
        <s-select label="Audit data" value={scope} disabled={busy} onChange={event => { setScope(event.currentTarget.value); setReport(null); setError(''); }}>
          <s-option value="catalog">Products and variants</s-option>
          <s-option value="stock">Stock and SKU ownership</s-option>
          <s-option value="tracking">Zero-stock tracking preview</s-option>
          <s-option value="content">WordPress content</s-option>
          <s-option value="media">WordPress media</s-option>
        </s-select>
        {trackingPreview && <s-paragraph>Check every inventory level, including inactive locations, for untracked Shopify variants whose WooCommerce stock is zero. The preview is read-only.</s-paragraph>}
        {stockAudit && <s-text-area label="WooCommerce product IDs" rows={3} value={stockIds} error={stockIdError} disabled={busy}
          details="Enter up to 25 parent product IDs, separated by commas or spaces. Variations are included."
          onInput={event => { setStockIds(event.currentTarget.value); setStockIdError(''); setError(''); setReport(null); }} />}
        {(scope === 'catalog' || stockAudit) && <s-select label="Shopify inventory location" value={location || 'none'} disabled={busy} onChange={event => {
          const value = event.currentTarget.value;
          setLocation(value === 'none' ? '' : value);
          setReport(null);
        }}>
          <s-option value="none">{stockAudit ? 'Choose a location' : 'Skip location quantities'}</s-option>
          {locations.map(option => <s-option key={option.id} value={option.id}>{option.name}</s-option>)}
        </s-select>}
        {scope === 'catalog' && <>
        <s-checkbox label="Include collections and their members" checked={includeCollections} disabled={busy} onChange={event => { setIncludeCollections(event.currentTarget.checked); setReport(null); }} />
        <s-checkbox label="Include product redirects" checked={includeRedirects} disabled={busy} onChange={event => { setIncludeRedirects(event.currentTarget.checked); setReport(null); }} /></>}
        {scope === 'content' && <s-text-field label="Shopify blog handle" details="Optional. Set this to verify where imported articles belong." value={blogHandle} disabled={busy} onInput={event => { setBlogHandle(event.currentTarget.value); setReport(null); }} />}
        {scope === 'media' && <s-text-area label="WordPress attachment IDs" rows={3} value={attachmentIds} error={attachmentIdError} disabled={busy}
          details="Enter up to 25 positive IDs separated by commas or spaces. Leave blank to audit all public attachments."
          onInput={event => { setAttachmentIds(event.currentTarget.value); setAttachmentIdError(''); setError(''); setReport(null); }} />}
      </>}
      {busy && status && <s-text>{status}</s-text>}
      {report && <>
          {scope === 'catalog' && !storefront && <>
            <s-text>{report.sourceProducts} WooCommerce products · {report.shopifyProducts} Shopify products</s-text>
            <s-text>{report.matched} matched · {report.audited - report.matched} need review</s-text>
            {report.legacyProducts > 0 && <s-text>{report.legacyProducts} possible existing products have provisional field comparisons in the CSV. Verify their source links before syncing.</s-text>}
          </>}
          {report.storefrontCounts && <>
            <s-text>{report.storefrontCounts.source} public source products · {report.storefrontCounts.destination} Shopify products</s-text>
            <s-text>{report.storefrontCounts.owned} exact source links · {report.storefrontCounts.legacy} legacy handle candidates · {report.storefrontCounts.ambiguous} conflicts</s-text>
            <s-text>{report.storefrontCounts.matched} passed public field checks · {report.storefrontCounts.sourceOutsideFootprint} source products outside the observed import footprint</s-text>
            {report.storefrontCounts.unobserved > 0 && <s-text>{report.storefrontCounts.unobserved} Shopify products require more source evidence</s-text>}
          </>}
          {report.stockCounts && <>
            <s-text>WooCommerce products · {report.stockCounts.sourceProducts}</s-text>
            <s-text>WooCommerce variants · {report.stockCounts.sourceVariants}</s-text>
            <s-text>Shopify variants · {report.stockCounts.nativeVariants}</s-text>
            <s-text>SKUs with multiple Shopify owners · {report.stockCounts.sharedSkus}</s-text>
          </>}
          {report.trackingCounts && <>
            <s-text>{report.trackingCounts.candidates} tracking candidates · {report.trackingCounts.identityReview} need SKU or source link review</s-text>
            <s-text>{report.trackingCounts.inventoryReview} need inventory review · {report.trackingCounts.unavailable} already unavailable</s-text>
          </>}
          {report.storefrontCollectionCounts && <>
            <s-text>{report.storefrontCollectionCounts.source} public source collections · {report.storefrontCollectionCounts.destination} Shopify collections</s-text>
            {report.storefrontCollectionCoverage.productScope === 'observed_product_links' ? <>
              <s-text>Collections compared using observed product links · {report.storefrontCollectionCounts.membershipChecked}</s-text>
              <s-text>Observed memberships · {report.storefrontCollectionCounts.observedInScopePresent} in both · {report.storefrontCollectionCounts.observedInScopeAbsent} source only · {report.storefrontCollectionCounts.observedInScopeExtra} Shopify only</s-text>
            </> : <>
              <s-text>{report.storefrontCollectionCounts.matched} passed public field checks</s-text>
              <s-text>{report.storefrontCollectionCounts.missingMembers} confirmed missing members · {report.storefrontCollectionCounts.extraMembers} confirmed extra members</s-text>
            </>}
          </>}
          {report.collections && <>
            <s-text>{report.collections.source} WooCommerce categories and brands · {report.collections.shopify} Shopify collections</s-text>
            <s-text>{report.collections.matched} collections matched · {report.collections.audited - report.collections.matched} need review</s-text>
          </>}
          {report.redirects && <>
            <s-text>{report.redirects.shopify} Shopify redirects · {report.redirects.matched} stored paths and targets matched</s-text>
            <s-text>{report.redirects.missing} missing · {report.redirects.review} need review</s-text>
          </>}
          {report.contentCounts && <>
            <s-text>{report.contentCounts.source.pages} public WordPress pages · {report.contentCounts.source.posts} public WordPress posts</s-text>
            <s-text>{report.contentCounts.shopify.pages} Shopify pages · {report.contentCounts.shopify.posts} Shopify articles</s-text>
            <s-text>{report.contentCounts.matched} matched · {report.contentCounts.missing} missing · {report.contentCounts.review} need review · {report.contentCounts.destinationOnly} Shopify only</s-text>
          </>}
          {report.mediaSelection && <s-text>{report.mediaSelection.requested} attachment IDs requested · {report.mediaSelection.unavailable} unavailable from WordPress</s-text>}
          {report.mediaCounts && <>
            <s-text>{report.mediaCounts.publicAttachments} public WordPress attachments · {report.mediaCounts.media} images and videos</s-text>
            <s-text>{report.mediaCounts.metadataMatched} metadata matches · {report.mediaCounts.missing} missing · {report.mediaCounts.review} need review</s-text>
            {report.mediaCounts.destinationUnverified > 0 && <s-text>{report.mediaCounts.destinationUnverified} Shopify file lookups unverified</s-text>}
          </>}
          {report.warnings.map(warning => <s-banner key={warning} tone="warning">{warning}</s-banner>)}
          {file && <>
            {report.files.length > 1 && <s-select label={scope === 'catalog' ? 'Catalog CSV file' : 'Audit CSV file'} value={String(part)} onChange={event => setPart(Number(event.currentTarget.value))}>
              {report.files.map((row, i) => <s-option key={row.name} value={String(i)}>File {i + 1} · {row.rows} records</s-option>)}
            </s-select>}
            <s-button href={href} download={file.name}>{trackingPreview ? 'Download tracking preview CSV' : `Download ${scope} audit CSV`}</s-button>
          </>}
        </>}
    </s-stack>
    {(connection || storefront) && <s-button slot="primary-action" variant="primary" disabled={busy || !ready} loading={busy} onClick={audit}>{actionLabel}</s-button>}
    <s-button slot="secondary-actions" onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
