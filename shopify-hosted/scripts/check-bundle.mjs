import {build} from 'esbuild';
import {brotliCompressSync,constants} from 'node:zlib';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const base=new URL('../',import.meta.url);
const locale=await readFile(new URL('extensions/app-home/locales/en.default.json',base));
const messages=JSON.parse(locale.toString('utf8'));
const localeBytes=Math.max(locale.length,Buffer.byteLength(JSON.stringify(JSON.stringify(messages))));
assert.ok(localeBytes<=30*1024,'English locale exceeds Shopify’s 30 KB budget ('+localeBytes+' bytes)');
const sourceRoot=new URL('extensions/app-home/src/',base);
const keys=new Set();
for(const name of (await readdir(sourceRoot)).filter(f=>/\.(?:js|jsx)$/.test(f))){
 const source=await readFile(new URL(name,sourceRoot),'utf8');
 for(const [,key] of source.matchAll(/\btranslate\(['"]([\w.]+)['"]/g)){
  assert.ok(typeof messages[key]==='string'&&messages[key].trim(),'Missing native locale message: '+key);keys.add(key);
 }
}
assert.ok(keys.size>100,'Expected native locale messages to be loaded separately from the bundle');
const config=await readFile(new URL('extensions/app-home/shopify.extension.toml',base),'utf8');
assert.match(config,/target\s*=\s*"admin\.app\.home\.render"/);
for(const name of ['shopify.app.toml','shopify.app.gear-and-go.toml']){
 const app=await readFile(new URL(name,base),'utf8');
 assert.match(app,/embedded_app_direct_api_access\s*=\s*true/);
 assert.match(app,/direct_api_mode\s*=\s*"offline"/);
 assert.match(app,/read_files/);
 for(const scope of ["write_customers","write_orders","read_all_orders","write_discounts","write_content","write_online_store_navigation"])assert.ok(app.includes(scope),scope+" missing");
 assert.match(app,/\[product\.metafields\.app\.storeclone_source_identity\]/);
 assert.match(app,/\[collection\.metafields\.app\.storeclone_source_identity\]/);
 assert.equal((app.match(/access\.admin\s*=\s*"merchant_read"/g)||[]).length,2);
}
const dist=new URL('extensions/app-home/dist/',base);
const outfile=fileURLToPath(new URL('app-home.js',dist));
// Register the same Remote DOM target as Shopify CLI. Building for the Admin
// runtime avoids transpiling modern syntax into helpers that exceed the limit.
const result=await build({
 stdin:{contents:'import init from "./AppHome.jsx";shopify.extend("admin.app.home.render",(...args)=>init(...args));',resolveDir:fileURLToPath(sourceRoot),sourcefile:'app-home-entry.js'},
 outfile,bundle:true,write:false,format:'iife',platform:'browser',jsx:'automatic',jsxImportSource:'preact',target:'es2022',minify:true,metafile:true,sourcemap:'linked',logLevel:'warning'
});
// Match Shopify CLI's bundle compression and quality.
const js=result.outputFiles.find(file=>file.path===outfile).contents,compressed=brotliCompressSync(js,{params:{[constants.BROTLI_PARAM_QUALITY]:11}}).length;
console.log('Hosted App Home bundle: '+js.length+' bytes minified, '+compressed+' bytes Brotli (64 KiB Shopify limit).');
console.log(keys.size+' native locale messages validated ('+localeBytes+' bytes); '+(64*1024-compressed)+' bytes of bundle headroom.');
assert.ok(compressed<=64*1024,'Hosted bundle exceeds Shopify compressed limit');
if(process.argv.includes('--emit')){
 await mkdir(dist,{recursive:true});
 await Promise.all([...result.outputFiles.map(file=>writeFile(file.path,file.contents)),writeFile(new URL('app-home.metafile.json',dist),JSON.stringify(result.metafile))]);
}
console.log('PASS: hosted bundle compilation and compressed size check.');
