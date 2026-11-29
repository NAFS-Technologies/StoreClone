import {render} from 'preact';
import {useMemo, useRef, useState} from 'preact/hooks';
import {prepareImport} from './catalog.js';
import {importCatalog, readDestination} from './admin.js';

const ROWS_PER_PAGE = 25;

export default async () => render(<StoreClone />, document.body);

function StoreClone() {
  const [source, setSource] = useState('');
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
    setBusy('preview');
    try {
      const input = source.trim();
      const url = /^https?:\/\//i.test(input) ? input : `https://${input}`;
      setPlan(await prepareImport(url, Number(percentage), readDestination));
    } catch (failure) {
      const message = failure instanceof TypeError ? 'Could not read the source. Check the URL and confirm the storefront allows public catalog access.' : failure.message;
      setError(message);
    } finally {
      running.current = false;
      setBusy('');
    }
  }

  async function runImport() {
    if (running.current || busy || !plan || !permission || !currency || results) return;
    running.current = true;
    setBusy('import');
    setError('');
    setProgress([0, plan.products.length + plan.collections.length]);
    try {
      setResults(await importCatalog(plan, (done, total) => setProgress([done, total])));
    } catch (failure) {
      setError(failure.message);
      setPlan(null);
    } finally {
      running.current = false;
      setProgress(null);
      setBusy('');
    }
  }

  return (
    <s-page heading="StoreClone" inlineSize="large">
      <s-section heading="Source catalog">
        <s-stack gap="base">
          <s-text-field
            label="Shopify storefront or collection URL"
            placeholder="https://example.com"
            value={source}
            disabled={Boolean(busy)}
            onInput={event => {setSource(event.currentTarget.value); reset();}}
          />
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
            <s-button variant={plan ? 'secondary' : 'primary'} onClick={preview} loading={busy === 'preview'} disabled={!source.trim() || Boolean(busy)}>
              Preview import
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>
      {busy === 'preview' && <s-banner>Reading the source catalog and checking destination handles.</s-banner>}
      {error && <s-banner tone="critical">{error}</s-banner>}
      {plan && !results && (
        <Preview
          plan={plan} busy={busy} progress={progress}
          permission={permission} setPermission={setPermission}
          currency={currency} setCurrency={setCurrency} onImport={runImport}
        />
      )}
      {results && <Results results={results} />}
    </s-page>
  );
}

function Preview({plan, busy, progress, permission, setPermission, currency, setCurrency, onImport}) {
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
          Selected {plan.products.length} of {plan.sourceProductCount} source products. Inventory tracking starts disabled on new variants.
        </s-paragraph>
        {plan.warnings.length > 0 && (
          <s-banner tone="warning" heading={`${plan.warnings.length} scan notices`}>
            <s-stack gap="small">
              {plan.warnings.slice(0, 5).map((warning, index) => <s-text key={index}>{warning}</s-text>)}
              {plan.warnings.length > 5 && <s-text>Further notices concern omitted source images.</s-text>}
            </s-stack>
          </s-banner>
        )}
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
        <s-checkbox label={`I verified the source prices for ${plan.target.currency}. Prices import as shown without conversion.`} checked={currency} disabled={Boolean(busy)} onChange={event => setCurrency(event.currentTarget.checked)} />
        <s-stack direction="inline" gap="base">
          <s-button variant="primary" loading={busy === 'import'} disabled={Boolean(busy) || !permission || !currency || products + collections === 0} onClick={onImport}>
            Import catalog
          </s-button>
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

function Results({results}) {
  const created = results.filter(item => item.status === 'created').length;
  const review = results.filter(item => item.status === 'review').length;
  return (
    <s-section heading="Import results">
      <s-stack gap="base">
        <s-banner tone={review ? 'warning' : 'success'}>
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
