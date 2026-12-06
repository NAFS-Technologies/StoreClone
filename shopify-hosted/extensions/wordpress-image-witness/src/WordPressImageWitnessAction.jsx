import {render} from 'preact';
import {useEffect, useRef, useState} from 'preact/hooks';
import {adminQuery} from '../../app-home/src/admin.js';
import {readState, unfinished} from '../../app-home/src/state.js';
import {applyWordPressImageWitness, parseWordPressImageWitnessCsv, previewWordPressImageWitness} from './wordpress-image-witness.js';

const labels = {
  ready: 'Ready to save',
  already_present: 'Already in Shopify',
  held: 'Needs review',
  created: 'Saved and verified',
  not_attempted: 'Not attempted',
};

export default async () => render(<WordPressImageWitnessAction/>, document.body);

function WordPressImageWitnessAction() {
  const [context, setContext] = useState(null), [error, setError] = useState('');
  const [source, setSource] = useState(''), [csv, setCsv] = useState('');
  const [files, setFiles] = useState([]), [fileError, setFileError] = useState('');
  const [inputError, setInputError] = useState(''), [busy, setBusy] = useState('');
  const [result, setResult] = useState(null), [confirmed, setConfirmed] = useState(false);
  const running = useRef(''), stop = useRef(false), dropZone = useRef(null);
  const preview = result?.rows && result;
  const locked = !context || context.disabled || !!busy;

  useEffect(() => {
    let active = true;
    Promise.all([
      adminQuery('query HostedIdentity{shop{name myshopifyDomain}}'),
      readState(adminQuery),
    ]).then(([{shop}, {value}]) => {
      if (!shop?.myshopifyDomain) throw Error();
      if (active) setContext({shop, disabled: unfinished(value.active)});
    }).catch(() => { if (active) setError('Could not verify the Shopify destination. Reopen this action.'); });
    return () => { active = false; stop.current = true; };
  }, []);

  function invalidate() {
    setResult(null);
    setConfirmed(false);
    setError('');
  }

  function edit(set, event) {
    set(event.currentTarget.value);
    setInputError('');
    invalidate();
  }

  function selectFiles(next, problem = '') {
    if (next.length > 25) problem = 'Select up to 25 local images.';
    if (problem || !next.length) dropZone.current.value = '';
    setFiles(problem ? [] : next);
    setFileError(problem);
    invalidate();
  }

  async function work(mode, action) {
    if (locked || running.current) return;
    running.current = mode;
    stop.current = false;
    setBusy(mode === 'preview' ? 'Checking selected images' : 'Rechecking the ready images');
    invalidate();
    try { await action(() => stop.current); }
    catch {
      if (!stop.current) setError(mode === 'preview'
        ? 'Could not preview images. Check the source URL, selected files, and Shopify file access.'
        : 'Save unverified. Preview the same images again.');
    } finally {
      running.current = '';
      setBusy('');
    }
  }

  function review() {
    try { parseWordPressImageWitnessCsv(csv); }
    catch { setInputError('Check the CSV header and rows. Enter 1 to 25 distinct image witnesses.'); return; }
    setInputError('');
    void work('preview', async stopped => {
      const plan = await previewWordPressImageWitness(source.trim(), csv, {files, stop: stopped});
      if (plan.shop.myshopifyDomain !== context.shop.myshopifyDomain) throw Error('Destination changed');
      if (!stopped()) setResult(plan);
    });
  }

  function save() {
    if (!confirmed || !preview?.counts.ready) return;
    void work('save', async stopped => {
      const ids = preview.rows.filter(row => row.status === 'ready').map(row => row.id);
      setResult(await applyWordPressImageWitness(preview, {ids, confirmed: true, stop: stopped,
        progress: (done, total) => setBusy(`${done} of ${total} ready images checked`)}));
    });
  }

  const counts = result?.counts;
  return <s-admin-action heading="WordPress image witness">
    <s-stack gap="base">
      {error && <s-banner tone="critical">{error}</s-banner>}
      {!context && !error && <s-spinner accessibilityLabel="Checking Shopify destination"/>}
      {context && <>
        <s-text type="strong">{context.shop.name} · {context.shop.myshopifyDomain}</s-text>
        {context.disabled && <s-banner tone="warning">Finish the active catalog migration before checking images.</s-banner>}
        <s-text-field label="WordPress source URL" details="Enter the public HTTPS site URL."
          value={source} disabled={locked} onInput={event => edit(setSource, event)}/>
        <s-text-area label="Image witness CSV" details="Paste the id,url,bytes,sha256 header and up to 25 image rows."
          value={csv} rows={4} error={inputError} disabled={locked} onInput={event => edit(setCsv, event)}/>
        <s-text>For missing images, select local files from your snapshot. StoreClone checks their byte lengths and SHA-256 hashes before staging them for Shopify.</s-text>
        <s-drop-zone ref={dropZone} label="Local image files" accept="image/jpeg,image/png,image/webp,image/gif"
          multiple disabled={locked} error={fileError}
          onChange={event => selectFiles(Array.from(event.currentTarget.files ?? []))}
          onDropRejected={() => selectFiles([], 'Select JPEG, PNG, WebP, or GIF files.')}/>
        {files.length > 0 && <s-stack direction="inline" gap="small">
          <s-text>{files.length} local {files.length === 1 ? 'file' : 'files'} selected</s-text>
          <s-button disabled={locked} onClick={() => selectFiles([])}>Clear local files</s-button>
        </s-stack>}
        <s-button variant={preview?.counts.ready ? 'secondary' : 'primary'}
          disabled={locked || !source.trim() || !csv.trim()} onClick={review}>Preview selected images</s-button>
      </>}
      {result && <s-section heading={preview ? 'Review selected images' : 'Image save results'}>
        <s-stack gap="small">
          <s-text>{preview ? `${counts.ready} ready` : `${counts.created} saved`} · {counts.alreadyPresent} already in Shopify · {counts.held} for review{!preview && ` · ${counts.notAttempted} not attempted`}</s-text>
          {preview && <s-text>{preview.aliasCoverage}</s-text>}
          {(result.rows || result.results).map(row => <s-text key={row.id}>
            WordPress attachment {row.id} · {labels[row.status]}{row.reason && ` · ${row.reason}`}
          </s-text>)}
          {preview?.counts.ready > 0 && <>
            <s-checkbox label="I confirm the ready images and this Shopify destination" checked={confirmed} disabled={locked}
              onChange={event => setConfirmed(event.currentTarget.checked)}/>
            <s-button variant="primary" disabled={locked || !confirmed} onClick={save}>Save missing images</s-button>
          </>}
        </s-stack>
      </s-section>}
      {busy && <>
        <s-text>{busy}</s-text>
        <s-button onClick={() => { stop.current = true; }}>Stop after current image</s-button>
      </>}
    </s-stack>
    <s-button slot="secondary-actions" disabled={running.current === 'save'} onClick={() => { stop.current = true; globalThis.shopify.close(); }}>Close</s-button>
  </s-admin-action>;
}
