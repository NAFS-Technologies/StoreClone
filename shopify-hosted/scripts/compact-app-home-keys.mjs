import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
 'defaultPhoneNumber getDerivedStateFromProps fields billingAddress addresses refund_archive label blogHandle'
].join(' ').split(' ');
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ$_';
// Pool repeated expressions without changing their JavaScript types.
const constantsToPool=[['void 0','Ω'],['null','Δ'],['!0','Θ'],['!1','Λ']];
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

function internableKey(node,parent){
 if(node.type==='MemberExpression'&&!node.computed&&node.property.type==='Identifier')return node.property.name;
 if(node.type==='Property'&&!node.computed&&!node.method&&node.kind==='init'&&node.key.type==='Identifier')return node.key.name;
 if(isStringExpression(node,parent))return node.value;
}

function constantValue(node){
 if(node.type==='Literal'&&node.value===null)return 'null';
 if(node.type==='UnaryExpression'&&node.operator==='void'&&node.argument.type==='Literal'&&node.argument.value===0)return 'void 0';
 if(node.type==='UnaryExpression'&&node.operator==='!'&&node.argument.type==='Literal'&&(node.argument.value===0||node.argument.value===1))return '!'+node.argument.value;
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

function localeDictionary(locale,dictionary){
 const prefix='scd'+createHash('sha256').update(dictionary).digest('hex').slice(0,16);
 // Shopify validates each shipped translation against a 500-character limit.
 const chunks=dictionary.match(/.{1,500}/g);
 for(const [index,value] of chunks.entries()){
  const key=prefix+index;
  assert.ok(!Object.hasOwn(locale,key),'The generated extension dictionary key is already in use');
  locale[key]=value;
 }

 // Guard startup against a missing locale asset or a mismatched extension version.
 let hash=2166136261;
 for(let i=0;i<dictionary.length;i++)hash=Math.imul(hash^dictionary.charCodeAt(i),16777619);
 const load='Array.from({length:'+chunks.length+'},(_,i)=>globalThis.shopify.i18n.translate('+JSON.stringify(prefix)+'+i)).join("")';
 return '(s=>{let h=2166136261;for(let i=0;i<s.length;i++)h=Math.imul(h^s.charCodeAt(i),16777619);'+
  'if(h!=='+hash+'||s.length!=='+dictionary.length+')throw Error("Invalid extension assets");'+
  'return s})('+load+')';
}

export function compactAppHomeKeys(code,map,locale){
 // Keep the original bundle if the compiler changes its output shape.
 if(/[\r\n\u2028\u2029]/.test(code))return {code,map};
 const ast=parse(code,parseOptions),call=ast.body[0]?.expression;
 const body=call?.callee?.body;
 if(ast.body.length!==1||call?.type!=='CallExpression'||body?.type!=='BlockStatement')return {code,map};
 const tokens=[...tokenizer(code,parseOptions)],names=new Set(tokens.filter(t=>t.type.label==='name').map(t=>t.value));
 if(names.has('eval')||tokens.some(t=>t.type.label==='with'))return {code,map};
 const candidates=[...alphabet,...[...alphabet].flatMap(a=>[...alphabet].map(b=>a+b))].filter(name=>!names.has(name));
 const weights=new Map(locale?[]:[...keys,...sharedNames].map(key=>[key,0]));
 walk(ast,(node,parent)=>{
  const key=internableKey(node,parent);
  // Only use ASCII dictionary entries with no separators or locale interpolation.
  if(locale?key?.length>3&&key!=='__proto__'&&/^[$\w-]+$/.test(key):weights.has(key)){
   weights.set(key,(weights.get(key)??0)+key.length-3);
  }
 });
 // Keeping low-weight names literal reduces the Brotli payload.
 const aliases=new Map([...weights].filter(([,weight])=>weight>=(locale?48:50))
  // Give shorter aliases to the most frequent locale-backed names.
  .sort(([a,weightA],[b,weightB])=>locale
   ?weightB/(b.length-3)-weightA/(a.length-3)||(a<b?-1:a>b?1:0)
   :weightB-weightA)
  .map(([key],index)=>[key,candidates[index]]));
 if(!aliases.size)return {code,map};
 const offset=body.body.find(node=>!node.directive)?.start;
 if(offset===undefined)return {code,map};
 const constantAliases=new Map(constantsToPool.filter(([,alias])=>!names.has(alias)));
 const usedConstants=new Set();
 const updates=[];
 const replace=(start,end,text)=>updates.push({start,end,text});
 walk(ast,(node,parent)=>{
  const alias=aliases.get(internableKey(node,parent));
  if(!alias){
   if(parent?.type==='UnaryExpression'&&parent.operator==='delete')return;
   const value=constantValue(node),name=constantAliases.get(value);
   if(name){
    const {start,end}=node;
    const before=/[$\w]/.test(code[start-1])?' ':'',after=/[$\w]/.test(code[end])?' ':'';
    replace(start,end,before+name+after);
    usedConstants.add(value);
   }
   return;
  }
  if(node.type==='MemberExpression'){
   const {start,end}=node.property;
   if(code[start-1]==='.')replace(start-(code[start-2]==='?'?0:1),end,'['+alias+']');
  }else if(node.type==='Property'){
   const {name,start,end}=node.key;
   replace(start,end,'['+alias+']'+(node.shorthand?':'+name:''));
  }else{
   const {start,end}=node;
   const before=/[$\w]/.test(code[start-1])?' ':'',after=/[$\w]/.test(code[end])?' ':'';
   replace(start,end,before+alias+after);
  }
 });
 const aliasNames=[...aliases.values()],aliasKeys=[...aliases.keys()];
 const dictionary=aliasKeys.join('|');
 const lookup=locale?localeDictionary(locale,dictionary):JSON.stringify(dictionary);
 const declaration='const ['+aliasNames.join(',')+']='+lookup+'.split("|");';
 const constants=[...constantAliases].filter(([value])=>usedConstants.has(value));
 const constantsDeclaration=constants.length?'const '+constants.map(([value,name])=>name+'='+value).join(',')+';':'';
 const edits=[{start:offset,end:offset,text:declaration+constantsDeclaration},...updates.sort((a,b)=>a.start-b.start)];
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
 const [{id,init}]=hoisted.declarations;
 assert.deepEqual(id.elements.map(node=>node.name),aliasNames);
 assert.equal(init.callee.property.name,'split');
 assert.deepEqual(init.arguments.map(node=>node.value),['|']);
 assert.equal(packed.slice(init.callee.object.start,init.callee.object.end),lookup);
 assert.deepEqual(dictionary.split('|'),aliasKeys);
 const originalConstants=new Map();
 if(constants.length){
  const [declaration]=bindings.splice(first,1);
  assert.equal(declaration.kind,'const');
  assert.equal(declaration.declarations.length,constants.length);
  for(const [index,{id,init}] of declaration.declarations.entries()){
   const [value,name]=constants[index];
   assert.equal(id.name,name);
   assert.equal(constantValue(init),value);
   originalConstants.set(name,init);
  }
 }
 walk(roundTrip,node=>{
  if(node.type==='Identifier'&&originalConstants.has(node.name)){
   const original=originalConstants.get(node.name);
   delete node.name;
   Object.assign(node,original);
   return;
  }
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
