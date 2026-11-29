import {build} from 'esbuild';
import {gzipSync} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const base=new URL('../',import.meta.url);
const config=await readFile(new URL('extensions/app-home/shopify.extension.toml',base),'utf8');
assert.match(config,/target\s*=\s*"admin\.app\.home\.render"/);
for(const name of ['shopify.app.toml','shopify.app.gear-and-go.toml']){
 const app=await readFile(new URL(name,base),'utf8');
 assert.match(app,/embedded_app_direct_api_access\s*=\s*true/);
 assert.match(app,/direct_api_mode\s*=\s*"online"/);
 assert.match(app,/read_files/);
}
const result=await build({entryPoints:[fileURLToPath(new URL('extensions/app-home/src/AppHome.jsx',base))],bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',jsxImportSource:'preact',target:'es2022',minify:true,logLevel:'warning'});
const js=result.outputFiles[0].contents,compressed=gzipSync(js,{level:9}).length;
console.log('Hosted App Home bundle: '+js.length+' bytes minified, '+compressed+' bytes gzip (64 KiB Shopify limit).');
assert.ok(compressed<=64*1024,'Hosted bundle exceeds Shopify compressed limit');
console.log('PASS: offline extension compilation and compressed size check; authenticated Shopify CLI build/deploy remain separate.');
