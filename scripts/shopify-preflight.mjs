import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {parse as parseJS} from 'acorn';
import {buildClientSchema,getIntrospectionQuery,parse,validate} from 'graphql';
import {shopDomain} from '../src/security.mjs';

function visit(node,fn){
  if(!node||typeof node!=='object')return;
  if(Array.isArray(node)){for(const child of node)visit(child,fn);return;}
  if(typeof node.type==='string')fn(node);
  for(const value of Object.values(node))if(value&&typeof value==='object')visit(value,fn);
}
function resolve(node,lookup,seen=new Set()){
  if(!node)return undefined;
  if(node.type==='Literal'&&typeof node.value==='string')return node.value;
  if(node.type==='TemplateLiteral'&&node.expressions.length===0)return node.quasis[0].value.cooked;
  if(node.type==='BinaryExpression'&&node.operator==='+'){
    const left=resolve(node.left,lookup,seen),right=resolve(node.right,lookup,seen);
    return typeof left==='string'&&typeof right==='string'?left+right:undefined;
  }
  if(node.type==='Identifier'&&!seen.has(node.name)){
    const next=new Set(seen);next.add(node.name);
    return resolve(lookup(node.name),lookup,next);
  }
}
export function collectDocuments(sources){
  const modules=new Map(),exports=new Map();
  for(const [file,source] of Object.entries(sources)){
    const ast=parseJS(source,{ecmaVersion:'latest',sourceType:'module',locations:true});
    const constants=new Map();
    visit(ast,node=>{
      if(node.type==='VariableDeclarator'&&node.id.type==='Identifier'){
        const name=node.id.name;
        // A duplicated binding is ambiguous; fail closed if it is used as a document.
        constants.set(name,constants.has(name)?undefined:node.init);
      }
      if(node.type==='ExportNamedDeclaration'&&node.declaration?.type==='VariableDeclaration')
        for(const d of node.declaration.declarations)if(d.id.type==='Identifier')exports.set(d.id.name,d.init);
    });
    modules.set(file,{ast,constants});
  }
  const documents=[];
  for(const [file,{ast,constants}] of modules){
    const lookup=name=>constants.has(name)?constants.get(name):exports.get(name);
    visit(ast,node=>{
      if(node.type!=='CallExpression'||node.callee.type!=='MemberExpression'||node.callee.property.name!=='gql')return;
      const query=resolve(node.arguments[1],lookup);
      if(typeof query!=='string')throw Error('Cannot statically resolve GraphQL document at '+file+':'+node.loc.start.line);
      parse(query);
      documents.push({file,line:node.loc.start.line,query});
    });
  }
  if(!documents.length)throw Error('No application GraphQL documents found');
  return documents;
}
export function repositoryDocuments(root=new URL('../src/',import.meta.url)){
  const path=fileURLToPath(root);
  return collectDocuments(Object.fromEntries(readdirSync(path).filter(f=>f.endsWith('.mjs')).map(f=>[f,readFileSync(join(path,f),'utf8')])));
}
export function validateDocuments(schema,documents){
  return documents.flatMap(({file,line,query})=>validate(schema,parse(query)).map(e=>({file,line,message:e.message})));
}
export function requiredScopes(toml){
  const match=toml.match(/^\s*scopes\s*=\s*"([^"]+)"/m);
  if(!match)throw Error('Missing configured app scopes');
  return match[1].split(',').map(s=>s.trim()).filter(Boolean);
}
export function missingScopes(required,granted){
  const set=new Set(granted);
  return required.filter(scope=>!set.has(scope)&&!(scope.startsWith('read_')&&set.has('write_'+scope.slice(5))));
}
export function readConfig(env=process.env){
  const pair=['SOURCE','DESTINATION'].map(role=>{
    const domain=shopDomain(env['STORECLONE_TEST_'+role+'_SHOP']);
    const token=env['STORECLONE_TEST_'+role+'_TOKEN'];
    if(typeof token!=='string'||!token.trim())throw Error('Missing '+role.toLowerCase()+' Admin API token');
    return {role:role.toLowerCase(),domain,token};
  });
  if(pair[0].domain===pair[1].domain)throw Error('Source and destination must be distinct development shops');
  return pair;
}
export async function readOnlyGql(shop,query,{fetcher=fetch,version='2026-10'}={}){
  if(parse(query).definitions.some(d=>d.kind!=='OperationDefinition'||d.operation!=='query'))throw Error('Preflight accepts read-only queries only');
  const response=await fetcher('https://'+shopDomain(shop.domain)+'/admin/api/'+version+'/graphql.json',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{'Content-Type':'application/json','X-Shopify-Access-Token':shop.token},
    body:JSON.stringify({query})
  });
  if(!response.ok)throw Error('Shopify read failed: HTTP '+response.status);
  if(response.headers.get('x-shopify-api-version')!==version)throw Error('Unexpected Shopify API version (expected '+version+')');
  const body=await response.json();
  if(body.errors?.length||!body.data)throw Error('Shopify returned a GraphQL error or missing data');
  return body.data;
}
export async function checkShop(shop,documents,scopes,options={}){
  const identity=await readOnlyGql(shop,'query Preflight { shop { myshopifyDomain } currentAppInstallation { accessScopes { handle } } }',options);
  if(identity.shop?.myshopifyDomain?.toLowerCase()!==shop.domain)throw Error('Shop identity mismatch');
  const missing=missingScopes(scopes,identity.currentAppInstallation?.accessScopes?.map(s=>s.handle)??[]);
  const data=await readOnlyGql(shop,getIntrospectionQuery(),options);
  const errors=validateDocuments(buildClientSchema(data),documents);
  return {role:shop.role,apiVersion:options.version??'2026-10',documents:documents.length,missingScopes:missing,schemaErrors:errors,passed:!missing.length&&!errors.length};
}
async function main(){
  const shops=readConfig(),documents=repositoryDocuments(),scopes=requiredScopes(readFileSync(new URL('../shopify.app.toml',import.meta.url),'utf8'));
  for(const shop of shops){
    try{
      const result=await checkShop(shop,documents,scopes);
      console.log(JSON.stringify(result,null,2));
      if(!result.passed)process.exitCode=1;
    }catch{
      // Never emit response bodies, URLs, tokens, or untrusted remote error text.
      console.error(shop.role+': preflight failed (access, identity, API version, introspection or schema read).');
      process.exitCode=1;
    }
  }
  console.log('Read-only preflight only; live fixture migration and release gates are still required.');
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===process.argv[1]){
  main().catch(()=>{console.error('Preflight configuration or document collection failed. Check the documented environment variables.');process.exitCode=1});
}
