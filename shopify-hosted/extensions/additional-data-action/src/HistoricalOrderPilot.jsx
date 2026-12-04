import {useEffect, useRef, useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {applyHistoricalOrders, parseHistoricalOrderIds, previewHistoricalOrders} from './historical-order-pilot.js';

const statusLabels = {
  ready: 'Ready to import',
  already_present: 'Already in Shopify',
  held: 'Needs review',
  created: 'Imported and verified',
  not_attempted: 'Not attempted',
};

const districtLabels = {
  absent: 'Bangladesh district absent',
  code: 'Bangladesh district code present',
  other: 'Bangladesh district uses a different format',
};
const presence = value => value ? 'present' : 'absent';

function addressSummary(label, address) {
  if (!address) return `${label} address absent`;
  const summary = [`${label} address present`, `Phone ${presence(address.phone)}`];
  const district = districtLabels[address.bangladeshDistrict];
  if (district) summary.push(district);
  return summary.join(' · ');
}

export function HistoricalOrderPilot({identity, disabled, wooSession, setWooSession, onBack}) {
  const [source, setSource] = useState('');
  const [connection, setConnection] = useState(null);
  const [orderIds, setOrderIds] = useState('');
  const [inputError, setInputError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const [report, setReport] = useState(null);
  const [progress, setProgress] = useState(null);
  const active = useRef(true), running = useRef(false), stop = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; };
  }, []);

  function checkIds() {
    try {
      const ids = parseHistoricalOrderIds(orderIds);
      setInputError('');
      return ids;
    } catch {
      setInputError('Enter one to five different WooCommerce order IDs.');
      return null;
    }
  }

  async function work(mode, task) {
    if (!connection || disabled || running.current) return;
    running.current = true;
    stop.current = false;
    setBusy(mode);
    setError('');
    setProgress(null);
    try { await task(); }
    catch (cause) { if (active.current && !stop.current) setError(cause instanceof Error ? cause.message : 'StoreClone could not verify the selected orders.'); }
    finally { running.current = false; if (active.current) setBusy(''); }
  }

  function review() {
    const ids = checkIds();
    if (!ids) return;
    void work('preview', async () => {
      setReport(null);
      const result = await previewHistoricalOrders(connection, ids, {stop: () => stop.current});
      if (result.shop.myshopifyDomain !== identity.myshopifyDomain) throw Error('The Shopify destination changed. Reopen StoreClone.');
      if (!active.current || stop.current) return;
      setPreview(result);
      setSelected(new Set(result.rows.filter(row => row.status === 'ready').map(row => row.sourceId)));
      setConfirmed(false);
    });
  }

  function select(id, checked) {
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setConfirmed(false);
  }

  function apply() {
    if (!preview || !confirmed || !selected.size) return;
    void work('apply', async () => {
      const approved = preview;
      setPreview(null);
      setConfirmed(false);
      const result = await applyHistoricalOrders(approved, connection, {
        orderIds: [...selected], confirmed: true, stop: () => stop.current,
        progress: (done, total) => { if (active.current) setProgress({done, total}); },
      });
      if (active.current) setReport(result);
    });
  }

  function reset() {
    setPreview(null);
    setReport(null);
    setSelected(new Set());
    setConfirmed(false);
    setError('');
    setProgress(null);
  }

  return <s-admin-action heading="Historical order pilot">
    <s-stack gap="base">
      <s-text type="strong">{identity.name} · {identity.myshopifyDomain}</s-text>
      {disabled && <s-banner tone="warning">Finish the active catalog migration before starting an order pilot.</s-banner>}
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!connection ? <WooConnect disabled={disabled} source={source} setSource={setSource}
        session={wooSession} setSession={setWooSession} onConnect={value => { setConnection(value); setSource(value.url); }}/> :
        <s-text>Source {connection.url}</s-text>}
      {connection && !preview && !report && busy !== 'apply' && <s-section heading="Orders to preview">
        <s-stack gap="small">
          <s-text-field label="WooCommerce order IDs" details="Enter up to five IDs separated by commas or spaces."
            value={orderIds} error={inputError} disabled={!!busy || disabled} onBlur={() => { if (orderIds.trim()) checkIds(); }}
            onInput={event => { setOrderIds(event.currentTarget.value); setInputError(''); }}/>
          <s-button variant="primary" disabled={!!busy || disabled || !orderIds.trim()} onClick={review}>Preview selected orders</s-button>
        </s-stack>
      </s-section>}
      {preview && !report && <s-section heading="Review exact orders">
        <s-stack gap="small">
          <s-text>{preview.counts.ready} ready · {preview.counts.alreadyPresent} already in Shopify · {preview.counts.held} for review</s-text>
          {preview.rows.map(row => <s-stack gap="small" key={row.sourceId}>
            {row.status === 'ready' ? <s-checkbox label={`Import WooCommerce order ${row.sourceId}`} checked={selected.has(row.sourceId)}
              disabled={!!busy || disabled} onChange={event => select(row.sourceId, event.currentTarget.checked)}/> :
              <s-text>WooCommerce order {row.sourceId} · {statusLabels[row.status]}</s-text>}
            {row.sourceStatus && <s-text>Source payment {row.sourceStatus.paid?'paid':'pending'} · Source order {row.sourceStatus.fulfilled?'fulfilled':'unfulfilled'}</s-text>}
            {row.sourceContact && <>
              <s-text>Source buyer email {presence(row.sourceContact.email)} · Buyer phone {presence(row.sourceContact.phone)}</s-text>
              <s-text>{addressSummary('Source billing', row.sourceContact.billing)}</s-text>
              <s-text>{addressSummary('Source shipping', row.sourceContact.shipping)}</s-text>
            </>}
            {row.lineEvidence?.map((line, index)=> <s-text key={index}>
              {line.shopifyVariantId
                ? `WooCommerce product ${line.sourceProductId}${line.sourceVariationId?` · WooCommerce variation ${line.sourceVariationId}`:''} · Planned Shopify variant ${line.shopifyVariantId}`
                : 'Custom line'}
              {' · Quantity '}{line.quantity}{' · Original subtotal '}{line.currency} {line.originalSubtotal}
            </s-text>)}
            {row.reason && <s-text>{row.reason}</s-text>}
          </s-stack>)}
          {selected.size > 0 && <>
            <s-banner tone="warning">Pause external order automations before importing.{preview.guestContactCaveat && ' Shopify can create a customer profile for a guest order with contact details.'}</s-banner>
            <s-checkbox label="I confirm these orders and destination and have paused order automations" checked={confirmed}
              disabled={!!busy || disabled} onChange={event => setConfirmed(event.currentTarget.checked)}/>
            <s-button variant="primary" disabled={!confirmed || !!busy || disabled} onClick={apply}>Import {selected.size === 1 ? 'one order' : `${selected.size} orders`}</s-button>
          </>}
          <s-button disabled={!!busy} onClick={reset}>Change order IDs</s-button>
        </s-stack>
      </s-section>}
      {report && <s-section heading="Order pilot results">
        <s-stack gap="small">
          {report.results.map(row => <s-stack gap="small" key={row.sourceId}>
            <s-text>WooCommerce order {row.sourceId} · {statusLabels[row.status]}</s-text>
            {row.reason && <s-text>{row.reason}</s-text>}
            {row.id && <s-link href={`shopify:admin/orders/${row.id.split('/').at(-1)}`}>View order in Shopify</s-link>}
          </s-stack>)}
          <s-button onClick={reset}>Start another preview</s-button>
        </s-stack>
      </s-section>}
      {busy === 'preview' && <s-text>Checking the selected orders</s-text>}
      {busy === 'apply' && <s-text>{progress ? `${progress.done} of ${progress.total} selected orders checked` : 'Rechecking the approved orders'}</s-text>}
      {busy && <s-button onClick={() => { stop.current = true; }}>Stop after current check</s-button>}
    </s-stack>
    <s-button slot="secondary-actions" disabled={!!busy} onClick={onBack}>Single-page migration</s-button>
    <s-button slot="secondary-actions" disabled={busy === 'apply'} onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
