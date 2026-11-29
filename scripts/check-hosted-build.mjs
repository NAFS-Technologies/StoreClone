import {createRequire} from 'node:module';
import {gzipSync} from 'node:zlib';
import {resolve} from 'node:path';
const require=createRequire(resolve('package.json'));
const {build}=require('esbuild');
const result=await build({entryPoints:['extensions/app-home/src/AppHome.jsx'],bundle:true,write:false,minify:true,format:'esm',platform:'browser',target:'es2020',jsx:'automatic',jsxImportSource:'preact',logLevel:'warning'});
const size=gzipSync(result.outputFiles[0].contents).length;
if(size>65536)throw Error('Hosted app gzip bundle exceeds 64 KiB: '+size);
console.log('Hosted Preact bundle compiled; gzip bytes: '+size);
