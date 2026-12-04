import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {parseCouponAuditIds, parseShopifyDiscountAuditId, prepareDiscountAuditCsv} from './discount-audit.js';

export default async () => render(<DiscountAudit />, document.body);

function DiscountAudit() {
  const [source, setSource] = useState('');
  const [session, setSession] = useState(null);
  const [connection, setConnection] = useState(null);
  const [scope, setScope] = useState('all');
  const [couponInput, setCouponInput] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [report, setReport] = useState(null);
  const [part, setPart] = useState(0);
  const [ownershipPart, setOwnershipPart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const active = useRef(true), stop = useRef(false), running = useRef(false);
  const file = report?.files[part];
  const ownership = report?.destinationOwnership;
  const ownershipFile = ownership?.files[ownershipPart];
  const href = useMemo(() => file ? csvDownloadUrl(file.csv) : '', [file]);
  const ownershipHref = useMemo(() => ownershipFile ? csvDownloadUrl(ownershipFile.csv) : '', [ownershipFile]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; };
  }, []);

  async function audit() {
    if (!connection || running.current) return;
    let couponIds, shopifyDiscountId;
    try {
      if (scope === 'exact') couponIds = parseCouponAuditIds(couponInput);
      if (scope === 'shopify') shopifyDiscountId = parseShopifyDiscountAuditId(discountInput);
    } catch (cause) { setInputError(cause.message); return; }
    running.current = true;
    stop.current = false;
    setBusy(true);
    setError('');
    setReport(null);
    setPart(0);
    setOwnershipPart(0);
    setStatus(scope === 'shopify' ? 'Reading Shopify discounts' : 'Reading WooCommerce coupons');
    try {
      const result = await prepareDiscountAuditCsv(connection, {
        couponIds,
        shopifyDiscountId,
        stop: () => stop.current,
        onProgress: ({phase, done, total}) => {
          if (!active.current || stop.current) return;
          if (phase === 'source') setStatus(`${done} WooCommerce coupons read`);
          if (phase === 'verify-source') setStatus(`Rechecking ${done} of ${total} starting WooCommerce coupons`);
          if (phase === 'shopify') setStatus(`${done} Shopify discounts read`);
          if (phase === 'compare') setStatus(`${done} of ${total} coupons compared`);
        },
      });
      if (active.current && !stop.current) setReport(result);
    } catch (cause) {
      if (active.current && !stop.current) setError(cause.message || 'The discount audit could not finish.');
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <s-admin-action heading="StoreClone discount audit">
    <s-stack gap="base">
      <s-paragraph>Compare WooCommerce coupons with Shopify discounts. Download field verdicts, including usage limits, eligibility, and expiry.</s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!connection ? <WooConnect disabled={busy} source={source} setSource={setSource} session={session} setSession={setSession} onConnect={setConnection} /> : <>
        <s-text>Source {connection.url}</s-text>
        <s-select label="Coupons to audit" details="Audit all coupons to check source-wide ownership and duplicate codes."
          value={scope} disabled={busy} onChange={event => {
          setScope(event.currentTarget.value); setInputError(''); setError(''); setReport(null);
        }}>
          <s-option value="all">All coupons</s-option>
          <s-option value="exact">Exact coupon IDs</s-option>
          <s-option value="shopify">Exact Shopify discount ID</s-option>
        </s-select>
        {scope === 'exact' && <s-text-area label="WooCommerce coupon IDs" value={couponInput} error={inputError}
          details="Enter up to 25 IDs separated by commas or spaces." rows={3} required disabled={busy} onInput={event => {
            setCouponInput(event.currentTarget.value); setInputError(''); setError(''); setReport(null);
          }} />}
        {scope === 'shopify' && <s-text-field label="Shopify discount ID" value={discountInput} error={inputError}
          details="Use the numeric ID from the Shopify discount URL." required disabled={busy} onInput={event => {
            setDiscountInput(event.currentTarget.value); setInputError(''); setError(''); setReport(null);
          }} />}
        {busy && <s-text>{status}</s-text>}
        {report && <>
          <s-text>{report.counts.source} {ownership ? 'WooCommerce coupons' : report.counts.source === 1 ? 'selected WooCommerce coupon' : 'selected WooCommerce coupons'} · {report.counts.destination} Shopify discounts</s-text>
          {report.sourceCohort && <s-text>{report.sourceCohort.startingTotal
            ? `Starting cohort verified through WooCommerce coupon ID ${report.sourceCohort.highestStartingId}.`
            : 'No WooCommerce coupons at the start.'}{report.sourceCohort.deferredAtLastRead > 0
            ? ` ${report.sourceCohort.deferredAtLastRead} later WooCommerce ${report.sourceCohort.deferredAtLastRead === 1 ? 'coupon deferred.' : 'coupons deferred.'}`
            : ''}</s-text>}
          <s-text>{report.counts.matched} matched · {report.counts.missing} missing · {report.counts.review} need review</s-text>
          <s-text>{report.counts.legacy} unlinked · {report.counts.conflict} identity conflicts · {report.counts.unsupported} unsupported</s-text>
          <s-text>{report.counts.missingScheduledCandidates} missing coupons pass scheduled-import configuration and scope checks.</s-text>
          {file && <>
            {report.files.length > 1 && <s-select label="Discount audit CSV file" value={String(part)} onChange={event => setPart(Number(event.currentTarget.value))}>
              {report.files.map((row, index) => <s-option key={row.name} value={String(index)}>File {index + 1} · {row.rows} coupons</s-option>)}
            </s-select>}
            <s-button href={href} download={file.name}>Download discount audit CSV</s-button>
          </>}
          {ownership && <s-text>Shopify discount ownership records to review · {ownership.unmatched}</s-text>}
          {ownershipFile && <>
            <s-text>Source absence refers to the verified starting WooCommerce coupon cohort.</s-text>
            {ownership.files.length > 1 && <s-select label="Shopify discount ownership CSV file" value={String(ownershipPart)} onChange={event => setOwnershipPart(Number(event.currentTarget.value))}>
              {ownership.files.map((row, index) => <s-option key={row.name} value={String(index)}>File {index + 1} · {row.rows} discounts</s-option>)}
            </s-select>}
            <s-button href={ownershipHref} download={ownershipFile.name}>Download Shopify ownership CSV</s-button>
          </>}
        </>}
      </>}
    </s-stack>
    {connection && <s-button slot="primary-action" variant="primary" disabled={busy} loading={busy} onClick={audit}>
      {scope === 'shopify' ? 'Audit Shopify discount' : scope === 'exact' ? 'Audit selected coupons' : 'Audit all discounts'}
    </s-button>}
    <s-button slot="secondary-actions" onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
