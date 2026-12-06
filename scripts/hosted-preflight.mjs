import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseExpressionAt} from 'acorn';
import {parse} from 'graphql';
import {checkShop,requiredScopes,readOnlyGql} from './shopify-preflight.mjs';

const DYNAMIC={
 HistoryContentCreate:[
  'mutation HistoryContentCreate($input:PageCreateInput!){pageCreate(page:$input){page{id isPublished} userErrors{field}}}',
  'mutation HistoryContentCreate($input:ArticleCreateInput!){articleCreate(article:$input){article{id isPublished} userErrors{field}}}'
 ]
};
export function hostedDocuments(root){
 const roots=root?[root]:['app-home','customer-audit','customer-district-backfill','targeted-product-links','additional-data-action','catalog-audit','order-audit','order-contact-recovery','discount-audit','wordpress-image-witness'].map(handle=>new URL('../shopify-hosted/extensions/'+handle+'/src/',import.meta.url));
 const documents=[],seen=new Set();
 for(const directory of roots)for(const file of readdirSync(directory).filter(f=>/\.(?:js|jsx)$/.test(f))){
  const source=readFileSync(new URL(file,directory),'utf8');
  for(const match of source.matchAll(/['"\x60](?:query|mutation)\s+([A-Za-z]\w*)/g)){
   const start=match.index,delimiter=source[start];let end=start+1;
   for(;end<source.length;end++){
    if(source[end]==='\\'){end++;continue}
    if(source[end]===delimiter)break;
   }
   if(end>=source.length)throw Error('Unterminated GraphQL source in '+file);
   const literal=source.slice(start,end+1),node=parseExpressionAt(literal,0,{ecmaVersion:'latest'});
   const staticQuery=node.type==='Literal'?node.value:node.type==='TemplateLiteral'&&!node.expressions.length?node.quasis[0].value.cooked:null;
   const queries=DYNAMIC[match[1]]||[staticQuery];
   for(const query of queries){
    if(typeof query!=='string')throw Error('Unresolved GraphQL document '+match[1]+' in '+file);
    parse(query);
    if(seen.has(query))continue;
    seen.add(query);documents.push({file,line:source.slice(0,start).split('\n').length,query});
   }
  }
 }
 if(documents.length<30)throw Error('Unexpectedly few hosted GraphQL documents.');
 return documents;
}
export function hostedConfig(env=process.env){
 const domain=String(env.STORECLONE_HOSTED_TEST_SHOP||'').trim().toLowerCase();
 const token=env.STORECLONE_HOSTED_TEST_TOKEN;
 if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)||typeof token!=='string'||!token.trim())throw Error('Configure an authorized development-store domain and Admin API token.');
 return {role:'hosted-development',domain,token};
}
export async function verifyDevelopmentShop(config,options={}){
 const {shop}=await readOnlyGql(config,'query HostedDevelopmentGuard{shop{myshopifyDomain plan{partnerDevelopment}}}',options);
 if(shop?.myshopifyDomain?.toLowerCase()!==config.domain||shop.plan?.partnerDevelopment!==true)throw Error('Select an authorized Shopify partner development store.');
 return true;
}
async function main(){
 const documents=hostedDocuments();
 if(process.argv.includes('--syntax-only')){console.log('Parsed '+documents.length+' hosted GraphQL documents; no network or mutations.');return;}
 const config=hostedConfig(),scopes=requiredScopes(readFileSync(new URL('../shopify-hosted/shopify.app.toml',import.meta.url),'utf8'));
 await verifyDevelopmentShop(config);
 const result=await checkShop(config,documents,scopes);
 console.log(JSON.stringify(result,null,2));
 if(!result.passed)process.exitCode=1;
 console.log('Schema and scope validation only. Hosted installation, direct API access, writes and merchant UI still need development-store testing.');
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1])main().catch(()=>{console.error('Hosted preflight failed. Check the development-store credentials, API access and configured scopes.');process.exitCode=1;});
