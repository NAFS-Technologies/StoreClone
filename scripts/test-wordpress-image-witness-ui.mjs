import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {basename,dirname} from 'node:path';
import {build} from '../shopify-hosted/node_modules/esbuild/lib/main.js';
import {chromium} from 'playwright';

const entry = fileURLToPath(new URL('../shopify-hosted/extensions/wordpress-image-witness/src/WordPressImageWitnessAction.jsx', import.meta.url));
const bridge = {
  name: 'image-witness-ui-fixture',
  setup(builder) {
    builder.onResolve({filter: /^\.\/wordpress-image-witness\.js$/}, () => ({path: 'witness', namespace: 'fake-witness'}));
    builder.onLoad({filter: /.*/, namespace: 'fake-witness'}, () => ({loader: 'js', contents: `
      const approved = new WeakSet();
      window.witnessPreviews = [];
      window.witnessWrites = [];
      export function parseWordPressImageWitnessCsv(csv) {
        if (!csv.startsWith('id,url,bytes,sha256\\n')) throw Error('Invalid CSV');
      }
      export async function previewWordPressImageWitness(source, csv, {files}) {
        parseWordPressImageWitnessCsv(csv);
        if (source !== 'https://wordpress.example.com' || !Array.isArray(files) || files.some(file => !(file instanceof File)))
          throw Error('Invalid UI preview input');
        const fileBytes = await Promise.all(files.map(async file => [...new Uint8Array(await file.arrayBuffer())]));
        window.witnessPreviews.push(fileBytes);
        const saved = window.witnessWrites.includes(23);
        const ready = !saved && fileBytes.some(bytes => bytes.join(',') === '55,112,3,210');
        const counts = {ready:Number(ready), alreadyPresent:saved ? 2 : 1, held:Number(!saved && !ready)};
        const rows = [{id:21,status:'already_present'},{id:23,status:saved ? 'already_present' : ready ? 'ready' : 'held'}];
        const preview = {shop:{myshopifyDomain:'destination.myshopify.com'}, rows, counts, aliasCoverage:'Only known filenames were checked.'};
        if (ready) approved.add(preview);
        return preview;
      }
      export async function applyWordPressImageWitness(preview, {ids,confirmed,progress}) {
        if (!approved.delete(preview) || !confirmed || ids.join() !== '23') throw Error('Save was not approved');
        window.witnessWrites.push(23);
        progress(1,1);
        return {results:[{id:23,status:'created'}], counts:{created:1,alreadyPresent:0,held:0,notAttempted:0}};
      }
    `}));
  },
};
const {outputFiles: [bundle]} = await build({
  stdin:{contents:'import init from '+JSON.stringify('./'+basename(entry))+';shopify.extend("admin.product-index.action.render",init);',resolveDir:dirname(entry)},
  bundle:true, write:false, platform:'browser', jsx:'automatic', jsxImportSource:'preact', plugins:[bridge],
});
const server = createServer((request,response) => {
  if (request.url === '/bundle.js') {
    response.writeHead(200, {'Content-Type':'text/javascript'});
    response.end(bundle.contents);
    return;
  }
  response.writeHead(200, {'Content-Type':'text/html'});
  response.end('<!doctype html><body><script type="module" src="/bundle.js"></script></body>');
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
let browser;
try {
  browser = await chromium.launch({headless:true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {})});
  const page = await browser.newPage();
  await page.addInitScript(() => {
    for (const element of ['s-admin-action','s-stack','s-section','s-text','s-text-field','s-text-area','s-drop-zone','s-button','s-checkbox','s-banner','s-spinner']) {
      customElements.define(element, class extends HTMLElement {
        get value() { return this.getAttribute('value') || ''; }
        set value(value) { this.setAttribute('value',value); if (!value && element==='s-drop-zone') this.files=[]; }
        get checked() { return this.hasAttribute('checked'); }
        set checked(value) { this.toggleAttribute('checked',Boolean(value)); }
        get disabled() { return this.hasAttribute('disabled'); }
        set disabled(value) { this.toggleAttribute('disabled',Boolean(value)); }
      });
    }
    window.shopify = {extend(target,render) {
      if (target !== 'admin.product-index.action.render') throw Error('Unexpected extension target');
      return render();
    }};
    const realFetch = window.fetch;
    window.fetch = (url,options) => {
      if (!String(url).startsWith('shopify:admin/')) return realFetch(url,options);
      const {query} = JSON.parse(options.body);
      if (query.startsWith('query HostedIdentity')) return Promise.resolve(Response.json({data:{
        shop:{name:'Destination',myshopifyDomain:'destination.myshopify.com'},
      }}));
      if (query.startsWith('query ReadAppField')) return Promise.resolve(Response.json({data:{
        currentAppInstallation:{id:'gid://shopify/AppInstallation/1',metafield:null},
      }}));
      throw Error('Unexpected Shopify request');
    };
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  const field = (label,value) => page.locator('[label="'+label+'"]').evaluate((el,v) => {
    if (typeof v==='boolean') el.checked=v;
    else el.value=v;
    el.dispatchEvent(new Event(typeof v==='boolean'?'change':'input',{bubbles:true,composed:true}));
  },value);
  const button = name => page.getByText(name,{exact:true});
  const action = name => button(name).evaluate(el => {
    if (el.disabled) throw Error('Button is disabled');
    el.click();
  });
  const files = page.locator('s-drop-zone[label="Local image files"]');
  const addFile = bytes => files.evaluate((el,data) => {
    el.files = [new File([new Blob([new Uint8Array(data)])],'renamed-copy.webp',{type:'image/webp'})];
    el.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  },bytes);
  const waitFor = message => page.getByText(message,{exact:true}).waitFor({state:'attached'});
  const confirm = 'I confirm the ready images and this Shopify destination';
  const save = 'Save missing images';

  await waitFor('Destination · destination.myshopify.com');
  assert.equal(await page.locator('s-text-field[type="password"]').count(),0);
  await field('WordPress source URL','https://wordpress.example.com');
  await field('Image witness CSV','id,url,bytes,sha256\n21,https://wordpress.example.com/one.webp,4,'+'0'.repeat(64));
  await action('Preview selected images');
  await waitFor('0 ready · 1 already in Shopify · 1 for review');
  assert.equal(await button(save).count(),0);
  await addFile([55,112,3,210]);
  await action('Preview selected images');
  await waitFor('1 ready · 1 already in Shopify · 0 for review');
  assert.equal(await button(save).evaluate(el=>el.disabled),true);
  await field(confirm,true);
  await addFile([10,20,30,40]);
  assert.equal(await button(save).count(),0);
  await action('Preview selected images');
  await waitFor('0 ready · 1 already in Shopify · 1 for review');

  await addFile([55,112,3,210]);
  await action('Preview selected images');
  await waitFor('1 ready · 1 already in Shopify · 0 for review');
  await field(confirm,true);
  await action('Clear local files');
  assert.equal(await button(save).count(),0);
  assert.equal(await files.evaluate(el=>el.files.length),0);
  assert.deepEqual(await page.evaluate(()=>window.witnessWrites),[]);
  await addFile([55,112,3,210]);
  await action('Preview selected images');
  await waitFor('1 ready · 1 already in Shopify · 0 for review');
  assert.equal(await button(save).evaluate(el=>el.disabled),true);
  await field(confirm,true);
  await action(save);
  await waitFor('1 saved · 0 already in Shopify · 0 for review · 0 not attempted');
  await action('Clear local files');
  await action('Preview selected images');
  await waitFor('0 ready · 2 already in Shopify · 0 for review');
  assert.deepEqual(await page.evaluate(()=>window.witnessWrites),[23]);
  assert.deepEqual(await page.evaluate(()=>window.witnessPreviews),[[],[[55,112,3,210]],[[10,20,30,40]],[[55,112,3,210]],[[55,112,3,210]],[]]);
  console.log('PASS: WordPress image witness file changes, confirmation, and read-only replay.');
} finally {
  try { await browser?.close(); }
  finally { await new Promise(resolve=>server.close(resolve)); }
}
