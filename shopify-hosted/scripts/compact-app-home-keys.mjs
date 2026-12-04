import assert from 'node:assert/strict';
import {parse,tokenizer} from 'acorn';
import {decode,encode} from '@jridgewell/sourcemap-codec';

// Intern frequently repeated keys and expression strings.
const keys='children length handle includes collections inventoryItem current filter status entity hasNextPage products variants currentTarget stringify toLowerCase currencyCode disabled requiresShipping originalSource origin heading pageInfo myshopifyDomain currency updatedAt sourceId replace isSafeInteger isArray onClick position'.split(' ');
const sharedNames=[
 'interrupted s-text s-banner orders product s-link collection customer_merge s-paragraph function',
 'archive_started s-checkbox category_menu complete customers skipped primary small warning matched',
 'paused pending running secondary-actions s-page inline retryable variable configuration started',
 'labeled reviews review product_updates string s-section s-stack s-button orders_audit woocommerce',
 'value input state modified_after nodes descriptionHtml inventoryPolicy percentage metafields push',
 'modifiedAfter slice exceptions platform metafield handles collectionOnly target fingerprint quantity',
 'isFinite compareAtPrice selectedOptions some settings total selected title preserveCustomerDistricts auditMissing',
 'userErrors shippingAddress destination productType options test sourceProductCount source previousPageFingerprint omittedExceptions',
 'orderSourceFingerprint orderAuditFingerprint modifiedBefore reviewBaseline compareDigest description updateFields mergeCollections checked vendor',
 'date_modified_gmt inventoryQuantities appliesOncePerCustomer productVariants fromEntries processedAt customAttributes pageDependencyFingerprint',
 'defaultPhoneNumber getDerivedStateFromProps fields billingAddress addresses refund_archive label blogHandle contentType'
].join(' ').split(' ');
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ$_';
const parseOptions={ecmaVersion:'latest'};

function walk(node,visit,parent){
 if(!node||typeof node!=='object')return;
 if(Array.isArray(node)){for(const child of node)walk(child,visit,parent);return;}
 visit(node,parent);
 for(const child of Object.values(node))walk(child,visit,node);
}

function isStringExpression(node,parent){
 if(!parent||node.type!=='Literal'||typeof node.value!=='string')return false;
 return parent.type==='CallExpression'&&parent.arguments.includes(node)||
  parent.type==='ArrayExpression'||parent.type==='BinaryExpression'||parent.type==='ConditionalExpression'||
  parent.type==='Property'&&parent.value===node||parent.type==='AssignmentExpression'&&parent.right===node;
}

function compactMap(map,edits){
 const mapping=decode(map.mappings);
 let delta=0,index=0;
 for(const segment of mapping[0]){
  const col=segment[0];
  while(index<edits.length&&edits[index].end<=col){
   const {start,end,text}=edits[index++];
   delta+=text.length-(end-start);
  }
  const edit=edits[index];
  segment[0]=(edit&&edit.start<=col?edit.start:col)+delta;
 }
 mapping[0]=mapping[0].filter((segment,index)=>index===0||segment[0]!==mapping[0][index-1][0]);
 return {...map,mappings:encode(mapping)};
}

export function compactAppHomeKeys(code,map){
 // Keep the original bundle if the compiler changes its output shape.
 if(/[\r\n\u2028\u2029]/.test(code))return {code,map};
 const ast=parse(code,parseOptions),call=ast.body[0]?.expression;
 const body=call?.callee?.body;
 if(ast.body.length!==1||call?.type!=='CallExpression'||body?.type!=='BlockStatement')return {code,map};
 const tokens=[...tokenizer(code,parseOptions)],names=new Set(tokens.filter(t=>t.type.label==='name').map(t=>t.value));
 if(names.has('eval')||tokens.some(t=>t.type.label==='with'))return {code,map};
 const candidates=[...alphabet,...[...alphabet].flatMap(a=>[...alphabet].map(b=>a+b))].filter(name=>!names.has(name));
 const aliases=new Map([...keys,...sharedNames].map((key,index)=>[key,candidates[index]]));
 const offset=body.body.find(node=>!node.directive)?.start;
 if(offset===undefined)return {code,map};
 const updates=[];
 const replace=(start,end,text)=>updates.push({start,end,text});
 walk(ast,(node,parent)=>{
  if(node.type==='MemberExpression'&&!node.computed&&node.property.type==='Identifier'){
   const {name,start,end}=node.property,alias=aliases.get(name);
   if(alias&&code[start-1]==='.')replace(start-(code[start-2]==='?'?0:1),end,'['+alias+']');
  }else if(node.type==='Property'&&!node.computed&&!node.method&&node.kind==='init'&&node.key.type==='Identifier'){
   const {name,start,end}=node.key,alias=aliases.get(name);
   if(alias)replace(start,end,'['+alias+']'+(node.shorthand?':'+name:''));
  }else if(isStringExpression(node,parent)){
   const {value,start,end}=node,alias=aliases.get(value);
   if(alias){
    const before=/[$\w]/.test(code[start-1])?' ':'',after=/[$\w]/.test(code[end])?' ':'';
    replace(start,end,before+alias+after);
   }
  }
 });
 const declaration='const '+[...aliases].map(([key,alias])=>alias+'='+JSON.stringify(key)).join(',')+';';
 const edits=[{start:offset,end:offset,text:declaration},...updates.sort((a,b)=>a.start-b.start)];
 let cursor=0;
 const chunks=[];
 for(const {start,end,text} of edits){
  assert.ok(start>=cursor,'Property key edits overlap');
  chunks.push(code.slice(cursor,start),text);
  cursor=end;
 }
 chunks.push(code.slice(cursor));
 const packed=chunks.join('');

 // Reverse the generated references in the parsed bundle to prove its AST is unchanged.
 const roundTrip=parse(packed,parseOptions),bindings=roundTrip.body[0].expression.callee.body.body;
 const first=bindings.findIndex(node=>!node.directive);
 const [hoisted]=bindings.splice(first,1);
 const originals=new Map([...aliases].map(([key,alias])=>[alias,key]));
 assert.equal(hoisted.kind,'const');
 assert.deepEqual(hoisted.declarations.map(node=>[node.id.name,node.init.value]),[...originals]);
 walk(roundTrip,node=>{
  const field=node.type==='MemberExpression'?'property':node.type==='Property'?'key':null;
  if(field&&node.computed&&node[field].type==='Identifier'){
   const key=originals.get(node[field].name);
   if(key){node[field].name=key;node.computed=false;}
  }
  if(node.type==='Identifier'&&originals.has(node.name)){
   node.type='Literal';
   node.value=originals.get(node.name);
   delete node.name;
  }
 });
 const normalize=tree=>walk(tree,node=>{
  delete node.start;
  delete node.end;
  delete node.raw;
  // Explicit and shorthand bindings with the same key/value have the same semantics.
  if(node.type==='Property')delete node.shorthand;
 });
 normalize(ast);
 normalize(roundTrip);
 assert.deepEqual(roundTrip,ast,'Interned App Home strings changed the bundle AST');
 return {code:packed,map:compactMap(map,edits)};
}
