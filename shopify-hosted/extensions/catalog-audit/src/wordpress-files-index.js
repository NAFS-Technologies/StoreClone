import {publicHttps} from '../../app-home/src/catalog.js';
import {fingerprint} from '../../app-home/src/values.js';

const PREFIX = 'filename:storeclone-*';
const PAGE_SIZE = 50;
const MAX_FILES = 25000;
const BOUND = `query StoreCloneWordPressFileUpper($filter:String!){
  shop{id name myshopifyDomain}
  files(first:1,sortKey:ID,reverse:true,query:$filter){nodes{id updatedAt} pageInfo{hasNextPage}}
}`;
const INDEX = `query StoreCloneWordPressFileIndex($first:Int!,$filter:String!){
  shop{id name myshopifyDomain}
  files(first:$first,sortKey:ID,query:$filter){
    nodes{
      id __typename updatedAt fileStatus alt
      ... on MediaImage {image{url} imageMimeType:mimeType}
      ... on GenericFile {url}
      ... on Model3d {filename}
      ... on Video {filename status originalSource{mimeType} sources{mimeType url}}
    }
    pageInfo{hasNextPage}
  }
}`;
const HASHED_NAME = /^storeclone-[a-f0-9]{32}\.[a-z0-9]+$/;

function numericId(file) {
  const digits = /^gid:\/\/shopify\/[A-Za-z][A-Za-z0-9]*\/([1-9]\d*)$/.exec(file?.id ?? '')?.[1];
  return digits ? BigInt(digits) : null;
}

export function urlFileName(url) {
  if (typeof url !== 'string') return '';
  try { return publicHttps(url).pathname.split('/').at(-1) || ''; }
  catch { return ''; }
}

function fileName(file) {
  if (file.__typename === 'Video' || file.__typename === 'Model3d') return file.filename || '';
  return urlFileName(file.__typename === 'MediaImage' ? file.image?.url : file.url);
}

const signature = file => JSON.stringify([file.id,file.updatedAt,fileName(file),file.fileStatus,file.status,file.alt,
  file.image?.url,file.imageMimeType,file.originalSource?.mimeType,file.sources]);
const pageSignature = page => fingerprint([page.hasNextPage,page.nodes.map(signature)]);

export async function readWordPressFileIndex(request, {stop = () => false, onProgress = () => {}, originalNames = false} = {}) {
  const result = {byName:new Map(), complete:false, opaque:0, originalNames};
  const prefix = originalNames ? '' : PREFIX;
  async function read(document, variables, first) {
    if (stop()) return null;
    let data;
    try { data = await request(document, variables); }
    catch (error) {
      if (stop() || error?.code === 'THROTTLED') return null;
      throw error;
    }
    if (stop()) return null;
    const {nodes, pageInfo} = data?.files ?? {};
    const more = pageInfo?.hasNextPage;
    if (!Array.isArray(nodes) || nodes.length > first || typeof more !== 'boolean' ||
        more && nodes.length !== first ||
        nodes.some(file => numericId(file) === null || typeof file.updatedAt !== 'string' ||
          !Number.isFinite(Date.parse(file.updatedAt))) ||
        new Set(nodes.map(file=>file.id)).size !== nodes.length) return null;
    return {nodes,hasNextPage:more};
  }

  const bound = await read(BOUND,{filter:prefix},1);
  if (!bound) return result;
  const [upper] = bound.nodes;
  const upperNumber = numericId(upper);
  const scope = (prefix ? prefix + ' AND ' : '') + 'id:<=' + upperNumber;
  const pages = [];
  const boundSignature = await pageSignature(bound);
  async function verify(allPages) {
    for (const [filter,proof] of allPages ? pages : pages.slice(0,1)) {
      const current = await read(INDEX,{first:PAGE_SIZE,filter},PAGE_SIZE);
      if (!current || await pageSignature(current) !== proof) return false;
    }
    const finalBound = await read(BOUND,{filter:prefix},1);
    return !!finalBound && await pageSignature(finalBound) === boundSignature && !stop();
  }
  async function checkedResult() {
    result.complete = await verify(false);
    if (result.complete) result.recheck = async () => {
      result.complete = result.complete && await verify(true);
      return result.complete;
    };
    return result;
  }
  if (!upper) return checkedResult();

  const seen = new Map();
  let lower = 0n;
  for (;;) {
    // Retain the boundary even when two concrete file types share a numeric ID.
    const filter = lower ? scope + ' AND id:>=' + lower : scope;
    const page = await read(INDEX,{first:PAGE_SIZE,filter},PAGE_SIZE);
    if (!page?.nodes.length) return result;
    let previous = lower, added = 0;
    for (const file of page.nodes) {
      const numeric = numericId(file);
      if (numeric < previous || numeric > upperNumber ||
          typeof file.__typename !== 'string' || !file.__typename) return result;
      previous = numeric;
      const revision = signature(file);
      if (seen.has(file.id)) {
        if (numeric !== lower || seen.get(file.id).revision !== revision) return result;
        continue;
      }
      if (seen.size === MAX_FILES) return result;
      seen.set(file.id,{revision, updatedAt:file.updatedAt});
      added++;
      const name = fileName(file);
      if (!name) result.opaque++;
      if (!name || !originalNames && !HASHED_NAME.test(name)) continue;
      if (!result.byName.has(name)) result.byName.set(name,[]);
      const {imageOriginalSource: _signedOriginal, ...indexed} = file;
      result.byName.get(name).push(indexed);
    }
    pages.push([filter,await pageSignature(page)]);
    onProgress({phase:'wordpress_files',done:seen.size,opaque:result.opaque});
    if (stop() || seen.size >= MAX_FILES && page.hasNextPage) return result;
    if (!page.hasNextPage) break;
    if (!added) return result;
    lower = previous;
  }
  if (seen.get(upper.id)?.updatedAt !== upper.updatedAt) return result;
  return checkedResult();
}
