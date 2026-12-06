import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {positiveId} from '../../app-home/src/values.js';
import {checkHistoricalOrders} from '../../app-home/src/additional.js';
import {adminQuery} from '../../app-home/src/admin.js';
import {readWooConnection, wooBrowserContext} from '../../app-home/src/saved-woo.js';
import {translate} from '../../app-home/src/i18n.js';
import {prepareExactSourceOrderAuditCsv, prepareImportedOrderAuditCsv, prepareImportedOrderLineCsv, prepareOrderAuditCsv, prepareOrderContactAuditCsv} from './order-audit.js';
import {prepareOrderWindowAuditCsv} from './order-window-audit.js';
import {prepareExactOrderWindowAuditCsv, prepareOrderFeeFootprintCsv} from './order-window-census.js';
import {createOrderCensusCheckpoint} from './order-census-checkpoint.js';
import {prepareWooOrderSourcePageAudit} from './order-source-page-audit.js';
import {prepareFilteredOrderWindowAuditCsv} from './order-filter-diagnostic.js';
import {prepareExactOrderMoneyEvidenceCsv} from './order-money-evidence.js';
import {prepareShopifyOrderIdentityCsv} from './shopify-order-index.js';
import {parseShopifyOrderReferenceIds, prepareShopifyOrderLineReferenceCsv, prepareShopifyOrderReferenceCsv} from './shopify-order-references.js';

export default async () => render(<OrderAudit />, document.body);

function parseSourceOrderIds(value, max = 100) {
  const parts = value.trim().split(/[\s,]+/).filter(Boolean);
  const ids = parts.map(Number);
  if (!ids.length || ids.length > max || !parts.every(part => /^[1-9]\d*$/.test(part)) || !ids.every(positiveId) || new Set(ids).size !== ids.length) {
    throw Error(`Enter 1 to ${max} distinct numeric WooCommerce order IDs.`);
  }
  return ids;
}

function censusProgress({phase, done, total}) {
  const recheck = phase === 'verify';
  return `Pass ${recheck ? 2 : 1} of 2 · ${done} of ${total} WooCommerce orders ${recheck ? 'rechecked' : 'read'}`;
}

function OrderAudit() {
  const [source, setSource] = useState('');
  const [session, setSession] = useState(null);
  const [connection, setConnection] = useState(null);
  const [scope, setScope] = useState('all');
  const [referenceIds, setReferenceIds] = useState('');
  const [sourceOrderIds, setSourceOrderIds] = useState('');
  const [modifiedAfter, setModifiedAfter] = useState('');
  const [modifiedBefore, setModifiedBefore] = useState('');
  const [sourcePage, setSourcePage] = useState('1');
  const [resumeCensus, setResumeCensus] = useState(false);
  const [checkpointWarning, setCheckpointWarning] = useState(false);
  const [inputError, setInputError] = useState('');
  const [report, setReport] = useState(null);
  const [part, setPart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState(null);
  const [pausedRead, setPausedRead] = useState(null);
  const active = useRef(true), stop = useRef(false), running = useRef(false), closeWhenStopped = useRef(false);
  const retryDecision = useRef(null);
  const contactPreview = scope === 'contacts';
  const linePreview = scope === 'lines';
  const references = scope === 'references';
  const exactSourceOrders = scope === 'source-ids';
  const exactMoney = scope === 'money-ids';
  const exactFees = scope === 'fee-ids';
  const feeCensus = scope === 'fee-census';
  const feeFootprint = exactFees || feeCensus;
  const sourceIdScope = exactSourceOrders || exactFees || exactMoney;
  const shopifyLines = scope === 'shopify-lines';
  const shopifyIdentities = scope === 'shopify-identities';
  const shopifyAccess = scope === 'shopify-access';
  const filteredWindow = scope === 'filtered-window';
  const censusWindow = scope === 'census-window';
  const sourcePageCheck = scope === 'source-page';
  const resumableCensus = feeCensus || censusWindow;
  const orderWindow = filteredWindow || censusWindow || scope === 'window';
  const nativeReferences = references || shopifyLines;
  const nativeDestination = shopifyAccess || shopifyIdentities || nativeReferences;
  const canAudit = nativeDestination || !!connection;
  const contacts = report?.contacts;
  const lines = report?.lineSummary;
  const witnessFile = error?.witnessFile;
  const file = report?.files[part] ?? witnessFile;
  const href = useMemo(() => file ? csvDownloadUrl(file.csv) : '', [file]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; settleRetry(false); };
  }, []);

  function settleRetry(continueAudit) {
    const resolve = retryDecision.current;
    retryDecision.current = null;
    resolve?.(continueAudit);
  }

  function retryRead() {
    if (!retryDecision.current || stop.current) return;
    setStatus(`${censusProgress(pausedRead)} · Retrying page ${pausedRead.page}`);
    setPausedRead(null);
    settleRetry(true);
  }

  function closeAudit() {
    stop.current = true;
    settleRetry(false);
    if (censusWindow && running.current) {
      closeWhenStopped.current = true;
      setPausedRead(null);
      setStatus('Finishing pending reads and closing the census');
      return;
    }
    globalThis.shopify.close();
  }

  function clearReport() {
    setError(null);
    setInputError('');
    setReport(null);
    setPart(0);
    setCheckpointWarning(false);
  }

  async function audit() {
    if (!canAudit || running.current) return;
    clearReport();
    let ids;
    if (references || sourceIdScope) {
      try { ids = sourceIdScope ? parseSourceOrderIds(sourceOrderIds, exactMoney ? 10 : 100) : parseShopifyOrderReferenceIds(referenceIds); }
      catch (cause) {
        setInputError(cause.message);
        return;
      }
    }
    const page = Number(sourcePage);
    if (sourcePageCheck && (!/^[1-9]\d*$/.test(sourcePage) || !positiveId(page) || page > 10_000)) {
      setInputError('Enter a WooCommerce source page from 1 to 10,000.');
      return;
    }
    running.current = true;
    stop.current = false;
    setBusy(true);
    setStatus(nativeDestination ? 'Checking Shopify order access' : resumableCensus ? 'Reading the starting WooCommerce order count' : sourcePageCheck ? 'Checking WooCommerce order pages' :
      exactFees ? 'Reading the selected WooCommerce order fee lines' : exactMoney ? 'Reading selected WooCommerce order amounts' : orderWindow ? 'Verifying the WooCommerce order datastore' : 'Checking historical order access');
    try {
      if (shopifyAccess) {
        const hasOlderOrder = await checkHistoricalOrders();
        if (active.current && !stop.current) setReport({hasOlderOrder,files:[]});
        return;
      }
      let checkpoint;
      const checkpointUnavailable = () => { if (active.current && !stop.current) setCheckpointWarning(true); };
      if (censusWindow) try {
        const browser = session?.browser ?? await wooBrowserContext((await readWooConnection(adminQuery)).ownerId);
        const storage = await createOrderCensusCheckpoint(browser,connection.url,modifiedAfter,modifiedBefore);
        if (!active.current || stop.current) return;
        if (storage) {
          if (!resumeCensus) await storage.clear();
          checkpoint = storage;
        } else checkpointUnavailable();
      } catch { checkpointUnavailable(); }
      if (!active.current || stop.current) return;
      const prepare = exactMoney ? prepareExactOrderMoneyEvidenceCsv : sourcePageCheck ? prepareWooOrderSourcePageAudit : feeFootprint ? prepareOrderFeeFootprintCsv : filteredWindow ? prepareFilteredOrderWindowAuditCsv : censusWindow ? prepareExactOrderWindowAuditCsv : orderWindow ? prepareOrderWindowAuditCsv :
        references ? prepareShopifyOrderReferenceCsv : exactSourceOrders ? prepareExactSourceOrderAuditCsv : contactPreview ? prepareOrderContactAuditCsv :
        linePreview ? prepareImportedOrderLineCsv : scope === 'imported' ? prepareImportedOrderAuditCsv : prepareOrderAuditCsv;
      const options = {
        ...(orderWindow ? {modifiedAfter, modifiedBefore} : {}),
        ...(sourcePageCheck ? {page} : {}),
        ...(checkpoint ? {checkpoint,onCheckpointError:checkpointUnavailable} : {}),
        ...(sourceIdScope ? {sourceIds:ids} : {}),
        ...(resumableCensus ? {onRetry: page => new Promise(resolve => {
          if (!active.current || stop.current) { resolve(false); return; }
          retryDecision.current = resolve;
          setPausedRead(page);
        })} : {}),
        stop: () => stop.current,
        progress: ({phase, done, total}) => {
          if (!active.current || stop.current) return;
          if (resumableCensus) { setStatus(censusProgress({phase, done, total})); return; }
          const label = {
            destination: 'Shopify order identities read',
            source: 'WooCommerce orders read',
            audit: 'Order comparisons completed',
            details: 'Exact WooCommerce order IDs verified',
            scan: 'Shopify orders checked',
            verify: nativeDestination ? 'Shopify orders rechecked' : 'WooCommerce orders rechecked',
            'source-page': 'WooCommerce requests checked',
          }[phase];
          if (label) setStatus(`${label} ${done} of ${total}`);
        },
      };
      const result = shopifyIdentities ? await prepareShopifyOrderIdentityCsv(options) :
        shopifyLines ? await prepareShopifyOrderLineReferenceCsv(options) :
        await prepare(references ? ids : connection, options);
      if (active.current && !stop.current) setReport(result);
    } catch (cause) {
      if (active.current && !stop.current) setError({
        message: nativeReferences ? 'The Shopify order reference audit could not finish. Try again.' :
          cause.code === 'SOURCE_CHANGED' ? 'WooCommerce orders changed during verification. The full report could not be verified.' :
          contactPreview ? 'The order contact recovery preview could not finish. Try again.' :
          cause.message || 'The order audit could not finish.',
        witnessFile: (filteredWindow && cause.code === 'FILTER_PARTITION_UNCORROBORATED' ||
          censusWindow && cause.code === 'ORDER_CENSUS_DRIFT') ? cause.witnessFile : undefined,
      });
    } finally {
      running.current = false;
      if (active.current) { setBusy(false); setPausedRead(null); }
      if (active.current && closeWhenStopped.current) {
        closeWhenStopped.current = false;
        globalThis.shopify.close();
      }
    }
  }

  return <s-admin-action heading="StoreClone order audit">
    <s-stack gap="base">
      <s-paragraph>{shopifyAccess ? 'Check whether StoreClone can read Shopify orders created more than 60 days ago.' :
        references ? 'Check Shopify order lines for selected product or variant references and matching SKUs.' :
        shopifyIdentities ? 'Export Shopify order IDs and match keys to compare with a WooCommerce backup.' :
        shopifyLines ? 'Export Shopify order line IDs, SKUs, quantities, and native product and variant references.' :
        filteredWindow ? 'Check the WooCommerce date filter against unfiltered order ranks and re-read the candidate IDs.' :
        censusWindow ? 'Check the UTC window twice against the same starting WooCommerce order IDs. You can resume saved progress in this browser.' :
        sourcePageCheck ? 'Check the selected WooCommerce page, its preceding boundary, and their 50-row splits. Export request and response evidence for those pages.' :
        feeCensus ? 'Check every starting WooCommerce order for fee lines. Keep this dialog open until both passes finish.' :
        exactFees ? 'Check selected WooCommerce order IDs for fee lines. The CSV contains only order IDs and fee status.' :
        exactMoney ? 'Compare stored WooCommerce amounts with their line, shipping, tax and discount totals. Audit up to 10 order IDs.' :
        orderWindow ? 'Preview WooCommerce order IDs modified in a UTC window of up to seven days. This read-only check requires a supported HPOS datastore.' :
        exactSourceOrders ? 'Compare specific WooCommerce orders against Shopify. The CSV contains field verdicts and import prechecks for missing orders.' :
        contactPreview ? 'Preview phone and shipping recovery for previously imported orders. This is a read-only check.' :
        linePreview ? 'Compare imported line items, variant links, quantities and amounts. The CSV contains record IDs and field verdicts.' :
        'Compare historical WooCommerce orders with this Shopify store. Keep this dialog open until the field audit is ready.'}</s-paragraph>
      <s-select label="Orders to audit" value={scope} disabled={busy} onChange={event => { setScope(event.currentTarget.value); clearReport(); }}>
        <s-option value="all">All historical WooCommerce orders</s-option>
        <s-option value="window">WooCommerce order change window</s-option>
        <s-option value="filtered-window">WooCommerce date filter check</s-option>
        <s-option value="census-window">Exact WooCommerce order ID census</s-option>
        <s-option value="source-page">WooCommerce order page check</s-option>
        <s-option value="source-ids">Exact WooCommerce order field audit</s-option>
        <s-option value="money-ids">Exact WooCommerce order totals</s-option>
        <s-option value="fee-ids">Exact WooCommerce order fee audit</s-option>
        <s-option value="fee-census">WooCommerce order fee census</s-option>
        <s-option value="imported">Previously imported StoreClone orders</s-option>
        <s-option value="lines">Imported order line items</s-option>
        <s-option value="contacts">Order contact recovery preview</s-option>
        <s-option value="references">Shopify order product references</s-option>
        <s-option value="shopify-lines">All Shopify order line references</s-option>
        <s-option value="shopify-identities">Shopify order identities</s-option>
        <s-option value="shopify-access">{translate('y1e')}</s-option>
      </s-select>
      {error && <s-banner tone="critical">{error.message}</s-banner>}
      {censusWindow && checkpointWarning && <s-banner tone="warning">Progress could not be saved or restored in this browser. Keep the dialog open to finish the audit.</s-banner>}
      {references ?
        <s-text-area label="Shopify product or variant IDs" value={referenceIds} rows={3} disabled={busy} error={inputError}
          details="Enter up to 100 numeric product IDs or full Shopify Product or ProductVariant GIDs, separated by commas or spaces."
          onInput={event => { setReferenceIds(event.currentTarget.value); clearReport(); }} /> :
        nativeDestination ? null : connection ? <s-text>Source {connection.url}</s-text> :
          <WooConnect disabled={busy} source={source} setSource={setSource} session={session} setSession={setSession} onConnect={setConnection} />}
      {sourceIdScope && connection && <s-text-area label="WooCommerce order IDs" value={sourceOrderIds} rows={3} disabled={busy}
        error={inputError} details={`Separate up to ${exactMoney ? 10 : 100} numeric order IDs with commas, spaces, or line breaks.`}
        onInput={event => { setSourceOrderIds(event.currentTarget.value); clearReport(); }} />}
      {sourcePageCheck && connection && <s-number-field label="Source page (100 records)" min={1} max={10000} step={1} value={sourcePage} disabled={busy} error={inputError}
        onInput={event => { setSourcePage(event.currentTarget.value); clearReport(); }} />}
      {orderWindow && connection && <>
        <s-text-field label="Modified from (UTC, inclusive)" value={modifiedAfter} placeholder="YYYY-MM-DDTHH:mm:ssZ" disabled={busy}
          onInput={event => { setModifiedAfter(event.currentTarget.value); clearReport(); }} />
        <s-text-field label="Modified before (UTC, exclusive)" value={modifiedBefore} placeholder="YYYY-MM-DDTHH:mm:ssZ" disabled={busy}
          onInput={event => { setModifiedBefore(event.currentTarget.value); clearReport(); }} />
        {censusWindow && <s-checkbox label="Resume the saved census for this window" checked={resumeCensus} disabled={busy}
          onChange={event => { setResumeCensus(event.currentTarget.checked); clearReport(); }} />}
      </>}
      {pausedRead && <s-banner tone="warning" heading={feeCensus ? 'WooCommerce fee census paused' : 'WooCommerce order census paused'}>
        {censusProgress(pausedRead)}. Retry to continue from page {pausedRead.page}.{feeCensus || checkpointWarning ? ' Keep this dialog open to retain progress.' : ' You can also reopen and resume this UTC window in the same browser.'}
      </s-banner>}
      {busy && !pausedRead && <s-text>{status}</s-text>}
      {report && <>
        {shopifyAccess ? <s-banner tone={report.hasOlderOrder ? 'success' : 'info'}>{translate(report.hasOlderOrder ? 'y1b' : 'y1c')}</s-banner> : sourcePageCheck ?
          <s-text>{report.verifiedPages} of {report.requestCount} WooCommerce responses verified</s-text> : exactMoney ? <>
          <s-text>{report.counts.verified} verified · {report.counts.changed} changed · {report.counts.unverified} unverified</s-text>
          <s-text>{report.counts.matched} totals matched · {report.counts.different} with discrepancies · {report.counts.review} need review</s-text>
        </> : feeFootprint ? <>
          <s-text>{report.counts.present} with fees · {report.counts.absent} without fees · {report.counts.unverified} unverified</s-text>
          {!!report.counts.unverified && <s-banner tone="warning">Some fee projections were incomplete or changed during recheck.</s-banner>}
        </> : filteredWindow ? <>
          <s-text>{report.count} candidate order IDs · {report.sourceTotal} source orders · WooCommerce {report.sourceVersion} HPOS</s-text>
          <s-text>{report.counts.older} before · {report.counts.window} in window · {report.counts.newer} after</s-text>
          {report.outsideRevisionsVerified > 0 && <s-text>Rechecked {report.outsideRevisionsVerified} {report.outsideRevisionsVerified === 1 ? 'order revision' : 'order revisions'} that stayed outside the window.</s-text>}
          <s-banner tone="info">{report.scopeLimitation}</s-banner>
        </> : censusWindow ? <>
          <s-text>{report.count} modified {report.count === 1 ? 'order' : 'orders'} verified · {report.sourceTotal} starting {report.sourceTotal === 1 ? 'order' : 'orders'} rechecked</s-text>
          <s-text>Highest starting WooCommerce order ID {report.sourceUpperId}</s-text>
          {report.resumedPass && <s-text>Resumed pass {report.resumedPass === 'verify' ? 2 : 1} after {report.resumedOrderCount} previously checked orders.</s-text>}
          {report.outsideWindowRevisionChanges > 0 && <s-text>Outside the window, {report.outsideWindowRevisionChanges} starting {report.outsideWindowRevisionChanges === 1 ? 'order had a changed revision' : 'orders had changed revisions'}. The observed timestamps stayed on the same side of the window.</s-text>}
        </> : orderWindow ? <s-text>{report.count} modified orders verified · {report.pages} pages per pass · {report.sourceTotal} source orders · WooCommerce {report.sourceVersion} HPOS</s-text> : references ? <>
          <s-text>{report.orderCount} Shopify orders checked · {report.lineCount} order lines checked · {report.matchingOrderCount} orders with matching references</s-text>
          <s-text>{report.unlinkedSkuLineCount} unlinked lines with matching SKUs · {report.otherVariantSkuLineCount} lines with matching SKUs on other variants</s-text>
        </> : shopifyIdentities ?
          <s-text>Shopify orders verified · {report.orderIdentity.shopifyOrders}. Source markers · {report.orderIdentity.sourceMarkers}. Conflicts · {report.orderIdentity.conflicts}.</s-text> :
          shopifyLines ?
          <s-text>{report.orderCount} Shopify orders · {report.lineCount} order lines · {report.linkedLineCount} lines with native catalog links</s-text> : <>
          {report.imported
            ? <s-text>{report.imported.tagged} tagged Shopify orders · {report.imported.linked} verified source links · {report.imported.unresolved} source links need review</s-text>
            : <s-text>{report.counts.audited} of {report.counts.source} {exactSourceOrders ? 'requested' : 'starting'} WooCommerce orders reported</s-text>}
          {report.coverage?.complete === false && <s-banner tone="warning" heading="Some source orders need another check">
            {report.coverage.sourceVerified} verified on recheck · {report.coverage.sourceChanged} changed · {report.coverage.sourceUnrechecked} could not be rechecked. Download the CSV for verified field results and rows that need review.
          </s-banner>}
          {lines ? <>
            <s-text>{lines.nativeLines} Shopify line items · {lines.sourceLines} WooCommerce line items identified</s-text>
            <s-text>{lines.matched} matching variant links · {lines.missing} missing variant links · {lines.conflict} conflicting variant links</s-text>
            <s-text>{lines.unverified} rows with unverified variant evidence · {lines.fieldDiscrepancies} rows with field differences</s-text>
            {!!lines.incompleteOrders && <s-banner tone="warning">{lines.incompleteOrders} orders lack complete Shopify line evidence.</s-banner>}
          </> : contacts ? <>
            <s-text>{contacts.phoneEligible} phone candidates · {contacts.shippingEligible} shipping candidates</s-text>
            <s-text>{contacts.phoneMatched} matching phones · {contacts.shippingMatched} matching shipping addresses</s-text>
            <s-text>{contacts.billingUnavailable} billing addresses unavailable for recovery · {contacts.held} held for review</s-text>
            {contacts.shippingTaxReview ? <s-banner tone="warning" heading="Shipping tax review">
              {contacts.shippingTaxReview} shipping addresses held for tax review.
            </s-banner> : <s-text>0 shipping addresses held for tax review</s-text>}
          </> : <s-text>{report.counts.matched} matched · {report.counts.missing} missing · {report.counts.ambiguous} ambiguous · {report.counts.review} review</s-text>}
        </>}
      </>}
      {file && <>
        {report?.files.length > 1 && <s-select label={feeFootprint ? 'Order fee CSV file' : shopifyIdentities ? 'Order identities CSV file' : nativeReferences ? 'Order reference CSV file' : linePreview ? 'Order line CSV file' : 'Order audit CSV file'} value={String(part)} onChange={event => setPart(Number(event.currentTarget.value))}>
          {report.files.map((row, index) => <s-option key={row.name} value={String(index)}>File {index + 1} · {row.rows} {shopifyIdentities ? 'rows' : nativeReferences || linePreview ? 'order lines' : 'orders'}</s-option>)}
        </s-select>}
        <s-button href={href} download={file.name}>{witnessFile ? (censusWindow ? 'Download census mismatch CSV' : 'Download date filter mismatch CSV') : sourcePageCheck ? 'Download order page check CSV' : exactMoney ? 'Download order totals CSV' : feeFootprint ? 'Download order fee CSV' : orderWindow ? 'Download order window CSV' : shopifyIdentities ? 'Download Shopify order identities CSV' : shopifyLines ? 'Download Shopify order line references CSV' : references ? 'Download order reference CSV' : linePreview ? 'Download order line CSV' : 'Download order audit CSV'}</s-button>
      </>}
    </s-stack>
    {canAudit && <s-button slot="primary-action" variant="primary" disabled={busy && !pausedRead || references && !referenceIds.trim() || sourceIdScope && !sourceOrderIds.trim() || orderWindow && (!modifiedAfter.trim() || !modifiedBefore.trim())} loading={busy && !pausedRead} onClick={pausedRead ? retryRead : audit}>
      {pausedRead ? 'Retry' : shopifyAccess ? translate('y1e') : sourcePageCheck ? 'Check source order page' : exactMoney ? 'Audit selected order totals' : exactFees ? 'Audit selected order fees' : feeCensus ? 'Audit all order fees' : filteredWindow ? 'Check WooCommerce date filter' : censusWindow ? 'Audit exact order IDs' : orderWindow ? 'Preview order change window' : shopifyIdentities ? 'Audit Shopify order identities' : shopifyLines ? 'Audit Shopify order lines' : references ? 'Audit Shopify order references' : contactPreview ? 'Preview order contact recovery' :
        exactSourceOrders ? 'Audit selected order fields' : linePreview ? 'Audit imported order lines' : scope === 'imported' ? 'Audit previously imported orders' : 'Audit all historical orders'}
    </s-button>}
    <s-button slot="secondary-actions" onClick={closeAudit}>Close</s-button>
  </s-admin-action>;
}
