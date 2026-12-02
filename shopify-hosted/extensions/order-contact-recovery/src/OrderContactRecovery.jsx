import {render} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import {WooConnect} from '../../app-home/src/WooConnect.jsx';
import {applyOrderContactRecovery, previewOrderContactRecovery} from './order-contact-recovery.js';

const pageSize = 20;
const fieldLabels = new Map([['phone', 'Phone'], ['shippingAddress', 'Shipping address']]);
const reasons = new Map([
  ['source_changed', 'The WooCommerce order changed or is unavailable.'],
  ['order_changed', 'The Shopify order changed after the preview.'],
  ['fulfillment_unverified', 'Shopify fulfillment eligibility needs review.'],
  ['write_rejected', 'Shopify rejected this change.'],
  ['write_unverified', 'Verification of the saved field is incomplete.'],
  ['read_unverified', 'Shopify order fields could not be verified.'],
]);

export default async () => render(<OrderContactRecovery />, document.body);

function PageNavigation({page, count, onPage}) {
  const pages = Math.ceil(count / pageSize);
  if (pages < 2) return null;
  return <s-stack direction="inline" gap="small" alignItems="center">
    <s-button disabled={page === 0} onClick={() => onPage(page - 1)}>Previous page</s-button>
    <s-text>Page {page + 1} of {pages}</s-text>
    <s-button disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>Next page</s-button>
  </s-stack>;
}

function OrderContactRecovery() {
  const [source, setSource] = useState('');
  const [session, setSession] = useState(null);
  const [connection, setConnection] = useState(null);
  const [plan, setPlan] = useState(null);
  const [selected, setSelected] = useState(new Map());
  const [confirmed, setConfirmed] = useState(false);
  const [page, setPage] = useState(0);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const active = useRef(true), stop = useRef(false), running = useRef(false);

  const candidates = plan?.candidates ?? [];
  const selections = candidates.map(({sourceId, fields}) => ({
    sourceId, fields: fields.filter(field => selected.get(sourceId)?.has(field)),
  })).filter(row => row.fields.length);
  const fieldCount = selections.reduce((count, row) => count + row.fields.length, 0);
  const eligibleFieldCount = candidates.reduce((count, row) => count + row.fields.length, 0);
  const results = report?.results ?? [];
  const reviews = results.filter(row => Object.values(row.fields).includes('review'));
  const reportedFieldCount = results.reduce((count, row) => count + Object.keys(row.fields).length, 0);
  const pageRows = list => list.slice(page * pageSize, (page + 1) * pageSize);
  const countStatus = (field, status) => results.filter(row => row.fields[field] === status).length;

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; stop.current = true; };
  }, []);

  async function run(mode, task) {
    if (!connection || running.current) return;
    running.current = true;
    stop.current = false;
    setBusy(mode);
    setPlan(null);
    setSelected(new Map());
    setConfirmed(false);
    setPage(0);
    setReport(null);
    setError('');
    setProgress(mode === 'preview' ? 'Checking WooCommerce and Shopify orders…' : 'Rechecking and saving selected fields…');
    try {
      await task({
        stop: () => stop.current,
        progress: (done, total) => {
          if (active.current && !stop.current) setProgress(`${done} of ${total} orders checked`);
        },
      });
    } catch {
      if (active.current && (mode === 'apply' || !stop.current)) setError(mode === 'preview' ?
        'The recovery preview could not finish. Try again.' :
        'Recovery ended before verification finished. Run a fresh preview before retrying.');
    } finally {
      running.current = false;
      if (active.current) setBusy('');
    }
  }

  function preview() {
    return run('preview', async options => {
      const result = await previewOrderContactRecovery(connection, options);
      if (active.current && !stop.current) setPlan(result);
    });
  }

  function apply() {
    if (!plan || !confirmed || !fieldCount) return;
    return run('apply', async options => {
      const result = await applyOrderContactRecovery(plan, connection, {...options, selections, confirmed: true});
      if (active.current) setReport({...result, fieldCount});
    });
  }

  function selectAll(include) {
    setSelected(new Map(include ? candidates.map(({sourceId, fields}) => [sourceId, new Set(fields)]) : []));
    setConfirmed(false);
  }

  function choose(sourceId, field, include) {
    setSelected(current => {
      const next = new Map(current), fields = new Set(current.get(sourceId));
      if (include) fields.add(field);
      else fields.delete(field);
      if (fields.size) next.set(sourceId, fields);
      else next.delete(sourceId);
      return next;
    });
    setConfirmed(false);
  }

  return <s-admin-action heading="Recover WooCommerce order contacts">
    <s-stack gap="base">
      <s-paragraph>Recover missing order phone numbers and shipping addresses from verified WooCommerce orders.</s-paragraph>
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!connection ? <WooConnect disabled={!!busy} source={source} setSource={setSource}
        session={session} setSession={setSession} onConnect={setConnection} /> : <>
        <s-text>Source {plan?.origin ?? connection.url}</s-text>
        {busy && <s-stack direction="inline" gap="small" alignItems="center">
          <s-spinner accessibilityLabel={busy === 'preview' ? 'Preparing recovery preview' : 'Recovering order contacts'} />
          <s-text>{progress}</s-text>
          <s-button disabled={stop.current} onClick={() => { stop.current = true; setProgress('Stopping…'); }}>Stop</s-button>
        </s-stack>}
        {plan && <>
          <s-text>Destination {plan.shop.myshopifyDomain}</s-text>
          <s-text type="strong">{plan.counts.phoneEligible} eligible phone fields · {plan.counts.shippingEligible} eligible shipping addresses · {plan.counts.held} orders held for review</s-text>
          {!!candidates.length && <>
            <s-stack direction="inline" gap="small">
              <s-button disabled={fieldCount === eligibleFieldCount} onClick={() => selectAll(true)}>Select all eligible fields</s-button>
              <s-button disabled={!fieldCount} onClick={() => selectAll(false)}>Clear selection</s-button>
            </s-stack>
            {pageRows(candidates).map(({sourceId, fields}) => <s-stack key={sourceId} gap="small">
              <s-text type="strong">WooCommerce order {sourceId}</s-text>
              {fields.map(field => <s-checkbox key={field} label={fieldLabels.get(field)}
                accessibilityLabel={`${fieldLabels.get(field)} for WooCommerce order ${sourceId}`}
                checked={selected.get(sourceId)?.has(field) ?? false}
                onChange={event => choose(sourceId, field, event.currentTarget.checked)} />)}
            </s-stack>)}
            <PageNavigation page={page} count={candidates.length} onPage={setPage} />
            {fieldCount ? <>
              <s-banner tone="warning" heading="Order update events">
                Shopify order updates can trigger automations. Wait for recovery to finish before editing the selected orders.
              </s-banner>
              <s-checkbox checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)}
                label={`I confirm saving ${fieldCount} field${fieldCount === 1 ? '' : 's'} on ${selections.length} order${selections.length === 1 ? '' : 's'}`} />
            </> : <s-text>0 fields selected</s-text>}
          </>}
        </>}
        {report && <>
          <s-banner tone={report.uncertain ? 'critical' : report.stopped || reviews.length || reportedFieldCount < report.fieldCount ? 'warning' : 'success'}
            heading={report.uncertain ? 'Recovery needs verification' : report.stopped ? 'Recovery stopped' : 'Recovery finished'}>
            {report.uncertain && 'A change has an uncertain outcome. Run a fresh preview before retrying. '}
            {reportedFieldCount} of {report.fieldCount} selected fields returned a result.
          </s-banner>
          {reportedFieldCount > 0 && Array.from(fieldLabels, ([field, label]) => <s-text key={field}>
            {label} · {countStatus(field, 'verified')} saved and verified · {countStatus(field, 'already_verified')} already matched · {countStatus(field, 'review')} need review
          </s-text>)}
          {pageRows(reviews).map(row => <s-text key={row.sourceId}>
            WooCommerce order {row.sourceId} · {Array.from(fieldLabels).filter(([field]) => row.fields[field] === 'review').map(([, label]) => label).join(' and ')} · {reasons.get(row.reason) ?? 'Review this field.'}
          </s-text>)}
          <PageNavigation page={page} count={reviews.length} onPage={setPage} />
        </>}
      </>}
    </s-stack>
    {connection && (plan && candidates.length ? <s-button slot="primary-action" variant="primary" onClick={apply}
      disabled={!confirmed || !fieldCount}>Save order contact fields</s-button> :
      <s-button slot="primary-action" variant="primary" disabled={!!busy} loading={!!busy} onClick={preview}>
        {busy === 'apply' ? 'Saving order contact fields' : report || plan ? 'Preview again' : 'Preview order contact recovery'}
      </s-button>)}
    <s-button slot="secondary-actions" onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
