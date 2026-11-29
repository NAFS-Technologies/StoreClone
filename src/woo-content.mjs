import sanitize from 'sanitize-html';
import {safeGet,publicUrl} from './security.mjs';
import {checked,pages} from './shopify.mjs';

const text=(x,n=255)=>typeof x==='string'?x.trim().slice(0,n):'';
const html=x=>sanitize(typeof x==='string'?x:'',{allowedTags:[...sanitize.defaults.allowedTags,'img','figure','figcaption'],allowedAttributes:{a:['href','title'],img:['src','alt','width','height']},allowedSchemes:['https','mailto'],allowProtocolRelative:false});
const plain=(x,n=255)=>sanitize(typeof x==='string'?x:'',{allowedTags:[],allowedAttributes:{}}).trim().slice(0,n);
const slug=x=>{const s=text(x).toLowerCase();if(!/^[a-z0-9][a-z0-9-]{0,254}$/.test(s))throw Error('Unsupported content handle');return s};
export function oldPath(url,source){
  try{const u=publicUrl(url),origin=publicUrl(source).origin;if(u.origin!==origin||u.search||u.hash||u.pathname==='/'||u.pathname.includes('//')||/^\/(?:admin|apps|cart|checkout|orders|services|shop|account|policies|tools|community)(?:\/|$)/i.test(u.pathname)||!/^\/[a-zA-Z0-9._~%/-]+$/.test(u.pathname))return null;return u.pathname.replace(/\/+$/,'')}catch{return null}
}
export function normalizeWordPress(item,entity,source,blogHandle){
  if(item.status!=='publish'||item.content?.protected===true)throw Error('Only public WordPress content is supported');
  const title=plain(item.title?.rendered),handle=slug(item.slug);
  if(!title)throw Error('Content has no title');
  const body=html(item.content?.rendered);
  if(!body||body.length>1_000_000)throw Error('Missing or oversized content');
  const input={title,handle,body,isPublished:false};
  const path=oldPath(item.link,source);
  if(entity==='posts'){
    input.author={name:'Imported WordPress author'};
    const summary=html(item.excerpt?.rendered);if(summary)input.summary=summary;
    return {input,blogHandle:slug(blogHandle),path};
  }
  return {input,path};
}
export async function wpRequest(connection,entity,params,{get=safeGet,authorize=()=>{}}={}){
  if(!['pages','posts'].includes(entity))throw Error('Unsupported WordPress entity');
  authorize();
  const url=new URL(connection.url+'/wp-json/wp/v2/'+entity);
  for(const [k,v] of Object.entries({...params,status:'publish',_fields:'id,slug,status,title,content,excerpt,link'}))url.searchParams.set(k,String(v));
  const response=await get(url.href,{redirects:0,responseHeaders:true});
  return {result:JSON.parse(response.body),total:response.total,totalPages:response.totalPages};
}
export async function destinationBlog(api,shop,handle){
  const blogs=await pages(async after=>(await api.gql(shop,'query WooBlogs($after:String){blogs(first:100,after:$after){nodes{id handle} pageInfo{hasNextPage endCursor}}}',{after})).blogs,1000);
  const matches=blogs.filter(b=>b.handle===handle);if(matches.length!==1)throw Error('Choose an existing Shopify blog handle');
  return matches[0];
}
export async function writeWordPress(api,shop,entity,payload,authorize){
  const {input,blogHandle}=payload;
  if(entity==='pages'){
    const data=await api.gql(shop,'query WooPage($q:String!){pages(first:2,query:$q){nodes{id handle} pageInfo{hasNextPage}}}',{q:'handle:'+input.handle});
    if(data.pages.nodes.some(p=>p.handle===input.handle))return 'skipped_existing';
    if(data.pages.nodes.length||data.pages.pageInfo.hasNextPage)throw Error('Ambiguous page handle');
    authorize();const r=checked(await api.gql(shop,'mutation WooPageCreate($page:PageCreateInput!){pageCreate(page:$page){page{id handle isPublished} userErrors{field message}}}',{page:input}),'pageCreate');
    if(!r.page?.id||r.page.isPublished!==false)throw Error('Page create not verified');
    return 'verified';
  }
  const blog=await destinationBlog(api,shop,blogHandle);
  const query='handle:'+input.handle+' blog_id:'+blog.id.split('/').at(-1);
  const data=await api.gql(shop,'query WooArticle($q:String!){articles(first:2,query:$q){nodes{id handle blog{id}} pageInfo{hasNextPage}}}',{q:query});
  if(data.articles.nodes.some(a=>a.handle===input.handle&&a.blog.id===blog.id))return 'skipped_existing';
  if(data.articles.nodes.length||data.articles.pageInfo.hasNextPage)throw Error('Ambiguous article handle');
  authorize();const r=checked(await api.gql(shop,'mutation WooArticleCreate($article:ArticleCreateInput!){articleCreate(article:$article){article{id handle isPublished} userErrors{field message}}}',{article:{...input,blogId:blog.id}}),'articleCreate');
  if(!r.article?.id||r.article.isPublished!==false)throw Error('Article create not verified');
  return 'verified';
}
export async function normalizeRedirect(api,db,shop,source,p){
  const path=oldPath(p.permalink,source);
  if(!path)throw Error('Source permalink cannot be safely redirected');
  const id=db.prepare('SELECT dest_id FROM mappings WHERE shop=? AND source=? AND source_id=?').get(shop,source,'woo:product:'+p.id)?.dest_id;
  if(!id)throw Error('No verified product mapping; import catalog first');
  const {product}=await api.gql(shop,'query WooRedirectProduct($id:ID!){product(id:$id){id handle status}}',{id});
  if(!product||product.status!=='ACTIVE')throw Error('Publish or review mapped product before creating a redirect');
  const target='/products/'+slug(product.handle);
  if(path===target)throw Error('Source and destination paths already match');
  return {input:{path,target},id};
}
export async function writeRedirect(api,shop,payload,authorize){
  const {product}=await api.gql(shop,'query WooRedirectTarget($id:ID!){product(id:$id){id handle status}}',{id:payload.id});
  if(!product||product.status!=='ACTIVE'||'/products/'+product.handle!==payload.input.target)throw Error('Redirect destination changed');
  // Read exact existing path; never overwrite an existing redirect.
  const {urlRedirects}=await api.gql(shop,'query WooRedirect($q:String!){urlRedirects(first:10,query:$q){nodes{id path target} pageInfo{hasNextPage}}}',{q:'path:"'+payload.input.path+'"'});
  const match=urlRedirects.nodes.find(r=>r.path===payload.input.path);
  if(match){if(match.target!==payload.input.target)throw Error('Redirect target conflict');return 'skipped_existing'}
  if(urlRedirects.pageInfo.hasNextPage)throw Error('Redirect match ambiguous');
  authorize();
  const r=checked(await api.gql(shop,'mutation WooRedirectCreate($input:UrlRedirectInput!){urlRedirectCreate(urlRedirect:$input){urlRedirect{id path target} userErrors{field message}}}',{input:payload.input}),'urlRedirectCreate');
  if(r.urlRedirect?.path!==payload.input.path||r.urlRedirect?.target!==payload.input.target)throw Error('Redirect was not verified');
  return 'verified';
}
export function portableWooMetadata(p){
  const fields=new Map((Array.isArray(p.meta_data)?p.meta_data:[]).filter(m=>typeof m?.key==='string'&&['string','number'].includes(typeof m.value)).map(m=>[m.key,String(m.value)]));
  const title=plain(fields.get('_yoast_wpseo_title')||fields.get('rank_math_title')||p.yoast_head_json?.title);
  const description=plain(fields.get('_yoast_wpseo_metadesc')||fields.get('rank_math_description')||p.yoast_head_json?.description,320);
  const seo=title||description?{title:title.includes('%%')?'':title.slice(0,70),description:description.includes('%%')?'':description.slice(0,320)}:undefined;
  const cost=fields.get('_wc_cog_cost')||fields.get('_alg_wc_cog_cost');
  const validCost=cost&&/^\d+(\.\d{1,2})?$/.test(cost)?cost:undefined;
  const short=html(p.short_description);
  const metafields=short?[{namespace:'woocommerce',key:'short_description',type:'multi_line_text_field',value:plain(short,20000)}]:[];
  // Only explicitly recognized portable metadata is copied. Never copy arbitrary plugin keys.
  return {seo,cost:validCost,metafields};
}
