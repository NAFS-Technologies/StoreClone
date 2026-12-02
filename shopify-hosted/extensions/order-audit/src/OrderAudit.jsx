import {render} from 'preact';
import {useEffect, useMemo, useRef, useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {csvDownloadUrl} from '../../app-home/src/workspace.js';
import {prepareImportedOrderAuditCsv, prepareOrderAuditCsv, prepareOrderContactAuditCsv} from './order-audit.js';

export default async () => render(<OrderAudit />, document.body);

function OrderAudit() {
  const [source, setSource] = useState('');
  const [session, setSession] = useState(null);
  const [connection, setConnection] = useState(null);
  const [scope, setScope] = useState('all');
  const [report, setReport] = useState(null);
  const [part, setPart] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const active = useRef(true), stop = useRef(false), running = useRef(false);
  const contactPreview = scope === 'contacts';
  const contacts = report?.contacts;
  const file = report?.files[part];
  const href = useMemo(() => file ? csvDownloadUrl(file.csv) : '', [file]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; };
  }, []);

  async function audit() {
    if (!connection || running.current) return;
    running.current = true;
    stop.current = false;
    setBusy(true);
    setError('');
    setReport(null);
    setPart(0);
    setStatus('Checking historical order access');
    try {
      const prepare = contactPreview ? prepareOrderContactAuditCsv :
        scope === 'imported' ? prepareImportedOrderAuditCsv : prepareOrderAuditCsv;
      const result = await prepare(connection, {
        stop: () => stop.current,
        progress: ({phase, done, total}) => {
          if (!active.current || stop.current) return;
          const label = {
            destination: 'Shopify order identities read',
            source: 'WooCommerce orders read',
            audit: 'Order comparisons completed',
            verify: 'WooCommerce orders rechecked',
          }[phase];
          if (label) setStatus(`${label} ${done} of ${total}`);
        },
      });
      if (active.current && !stop.current) setReport(result);
    } catch (cause) {
      if (active.current && !stop.current) setError(cause.code === 'SOURCE_CHANGED'
        ? 'WooCommerce orders changed during verification. The full report could not be verified.'
        : contactPreview ? 'The order contact recovery preview could not finish. Try again.'
          : cause.message || 'The order audit could not finish.');
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }

  return <s-admin-action heading="StoreClone order audit">
    <s-stack gap="base">
      <s-paragraph>{contactPreview ? 'Preview phone and shipping recovery for previously imported orders. This is a read-only check.' :
        'Compare historical WooCommerce orders with this Shopify store. Keep this dialog open until the field audit is ready.'}</s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!connection ? <WooConnect disabled={busy} source={source} setSource={setSource} session={session} setSession={setSession} onConnect={setConnection} /> : <>
        <s-text>Source {connection.url}</s-text>
        <s-select label="Orders to audit" value={scope} disabled={busy} onChange={event => { setScope(event.currentTarget.value); setReport(null); setError(''); }}>
          <s-option value="all">All historical WooCommerce orders</s-option>
          <s-option value="imported">Previously imported StoreClone orders</s-option>
          <s-option value="contacts">Order contact recovery preview</s-option>
        </s-select>
        {busy && <s-text>{status}</s-text>}
        {report && <>
          {report.imported
            ? <s-text>{report.imported.tagged} tagged Shopify orders · {report.imported.linked} verified source links · {report.imported.unresolved} source links need review</s-text>
            : <s-text>{report.counts.audited} of {report.counts.source} starting WooCommerce orders reported</s-text>}
          {report.coverage?.complete === false && <s-banner tone="warning" heading="Some source orders need another check">
            {report.coverage.sourceVerified} verified on recheck · {report.coverage.sourceChanged} changed · {report.coverage.sourceUnrechecked} could not be rechecked. Download the CSV for verified field results and rows that need review.
          </s-banner>}
          {contacts ? <>
            <s-text>{contacts.phoneEligible} phone candidates · {contacts.shippingEligible} shipping candidates</s-text>
            <s-text>{contacts.phoneMatched} matching phones · {contacts.shippingMatched} matching shipping addresses</s-text>
            <s-text>{contacts.billingUnavailable} billing addresses unavailable for recovery · {contacts.held} held for review</s-text>
            {contacts.shippingTaxReview ? <s-banner tone="warning" heading="Shipping tax review">
              {contacts.shippingTaxReview} shipping addresses held for tax review.
            </s-banner> : <s-text>0 shipping addresses held for tax review</s-text>}
          </> : <s-text>{report.counts.matched} matched · {report.counts.missing} missing · {report.counts.ambiguous} ambiguous · {report.counts.review} review</s-text>}
          {file && <>
            {report.files.length > 1 && <s-select label="Order audit CSV file" value={String(part)} onChange={event => setPart(Number(event.currentTarget.value))}>
              {report.files.map((row, index) => <s-option key={row.name} value={String(index)}>File {index + 1} · {row.rows} orders</s-option>)}
            </s-select>}
            <s-button href={href} download={file.name}>Download order audit CSV</s-button>
          </>}
        </>}
      </>}
    </s-stack>
    {connection && <s-button slot="primary-action" variant="primary" disabled={busy} loading={busy} onClick={audit}>
      {contactPreview ? 'Preview order contact recovery' : scope === 'imported' ? 'Audit previously imported orders' : 'Audit all historical orders'}
    </s-button>}
    <s-button slot="secondary-actions" onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
