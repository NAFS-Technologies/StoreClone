import {adminQuery} from '../../app-home/src/admin.js';
import {publicHttps, wooUploadSource} from '../../app-home/src/catalog.js';
import {mediaInput} from '../../app-home/src/fidelity.js';
import {readImageProof, readOriginalImageProof} from '../../app-home/src/image-proof.js';
import {positiveId} from '../../app-home/src/values.js';
import {wooApiOrigin} from '../../app-home/src/woo-origin.js';
import {readWordPressFileIndex, urlFileName} from './wordpress-files-index.js';

const PAGE_SIZE = 100;
const PAGE_INTERVAL = 250;
const PAGE_RETRY_DELAY = 750;
const FILE_BATCH = 20;
const FILE_INTERVAL = 500;
const REDUCED_FILE_INTERVAL = 1000;
export const MAX_ATTACHMENT_IDS = 25;
const SHOP_QUERY = `query StoreCloneWordPressMediaShop{shop{id name myshopifyDomain}}`;
const IMAGE_ORIGINAL = `query StoreCloneWordPressImageOriginal($id:ID!){
  shop{id name myshopifyDomain}
  node(id:$id){
    ... on MediaImage{
      id __typename updatedAt fileStatus alt image{url} imageMimeType:mimeType imageOriginalSource:originalSource{url fileSize}
    }
  }
}`;
const FILES = `query StoreCloneWordPressFiles(
  $q0:String,$on0:Boolean!=false,
  $q1:String,$on1:Boolean!=false,
  $q2:String,$on2:Boolean!=false,
  $q3:String,$on3:Boolean!=false,
  $q4:String,$on4:Boolean!=false,
  $q5:String,$on5:Boolean!=false,
  $q6:String,$on6:Boolean!=false,
  $q7:String,$on7:Boolean!=false,
  $q8:String,$on8:Boolean!=false,
  $q9:String,$on9:Boolean!=false,
  $q10:String,$on10:Boolean!=false,
  $q11:String,$on11:Boolean!=false,
  $q12:String,$on12:Boolean!=false,
  $q13:String,$on13:Boolean!=false,
  $q14:String,$on14:Boolean!=false,
  $q15:String,$on15:Boolean!=false,
  $q16:String,$on16:Boolean!=false,
  $q17:String,$on17:Boolean!=false,
  $q18:String,$on18:Boolean!=false,
  $q19:String,$on19:Boolean!=false
) {
  shop{id name myshopifyDomain}
  f0:files(first:2,query:$q0) @include(if:$on0){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f1:files(first:2,query:$q1) @include(if:$on1){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f2:files(first:2,query:$q2) @include(if:$on2){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f3:files(first:2,query:$q3) @include(if:$on3){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f4:files(first:2,query:$q4) @include(if:$on4){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f5:files(first:2,query:$q5) @include(if:$on5){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f6:files(first:2,query:$q6) @include(if:$on6){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f7:files(first:2,query:$q7) @include(if:$on7){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f8:files(first:2,query:$q8) @include(if:$on8){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f9:files(first:2,query:$q9) @include(if:$on9){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f10:files(first:2,query:$q10) @include(if:$on10){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f11:files(first:2,query:$q11) @include(if:$on11){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f12:files(first:2,query:$q12) @include(if:$on12){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f13:files(first:2,query:$q13) @include(if:$on13){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f14:files(first:2,query:$q14) @include(if:$on14){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f15:files(first:2,query:$q15) @include(if:$on15){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f16:files(first:2,query:$q16) @include(if:$on16){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f17:files(first:2,query:$q17) @include(if:$on17){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f18:files(first:2,query:$q18) @include(if:$on18){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f19:files(first:2,query:$q19) @include(if:$on19){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
}
fragment WordPressAuditFile on File {
  id __typename updatedAt fileStatus alt
  ... on MediaImage {image{url} imageMimeType:mimeType}
  ... on GenericFile {url}
  ... on Video {filename status originalSource{mimeType} sources{mimeType url}}
}`;
const FILES_SMALL = `query StoreCloneWordPressFiles(
  $q0:String,$on0:Boolean!=false,
  $q1:String,$on1:Boolean!=false,
  $q2:String,$on2:Boolean!=false,
  $q3:String,$on3:Boolean!=false,
  $q4:String,$on4:Boolean!=false
) {
  shop{id name myshopifyDomain}
  f0:files(first:2,query:$q0) @include(if:$on0){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f1:files(first:2,query:$q1) @include(if:$on1){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f2:files(first:2,query:$q2) @include(if:$on2){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f3:files(first:2,query:$q3) @include(if:$on3){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
  f4:files(first:2,query:$q4) @include(if:$on4){nodes{...WordPressAuditFile} pageInfo{hasNextPage}}
}
fragment WordPressAuditFile on File {
  id __typename updatedAt fileStatus alt
  ... on MediaImage {image{url} imageMimeType:mimeType}
  ... on GenericFile {url}
  ... on Video {filename status originalSource{mimeType} sources{mimeType url}}
}`;

function wholeCount(value) {
  return /^(0|[1-9]\d*)$/.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

async function readAttachmentPage(fetcher, endpoint, page, lastId, previousCount) {
  let response;
  try {
    response = await fetcher(endpoint, {credentials:'omit', redirect:'error', signal:AbortSignal.timeout(30000)});
  } catch {
    return {reason:'The WordPress public media page could not be reached.'};
  }
  if (!response.ok) return {status:response.status, reason:'WordPress public media returned HTTP ' + response.status + '.'};

  const observedCount = wholeCount(response.headers.get('X-WP-Total'));
  const pages = wholeCount(response.headers.get('X-WP-TotalPages'));
  if (observedCount === null || observedCount > 1000000 || pages !== Math.ceil(observedCount / PAGE_SIZE)) {
    return {reason:'WordPress did not provide consistent public media pagination headers.'};
  }
  if (observedCount < previousCount) return {observedCount, reason:'The WordPress public attachment count decreased during the audit.'};

  let attachments;
  try { attachments = await response.json(); }
  catch { return {observedCount, reason:'WordPress did not return a readable public media page.'}; }
  const expected = Math.min(PAGE_SIZE, Math.max(0, observedCount - (page - 1) * PAGE_SIZE));
  if (!Array.isArray(attachments) || attachments.length > expected) {
    return {observedCount, reason:'WordPress did not return a complete public media page.'};
  }
  for (const attachment of attachments) {
    if (!positiveId(attachment?.id) || attachment.id <= lastId ||
        !['image','file'].includes(attachment.media_type) || typeof attachment.mime_type !== 'string' ||
        !/^[^\s/]+\/[^\s/]+$/.test(attachment.mime_type)) {
      return {observedCount, reason:'WordPress returned repeated, unordered or incomplete public media records.'};
    }
    lastId = attachment.id;
  }
  const shortfall = expected - attachments.length;
  return {attachments, observedCount, status:response.status, shortfall,
    reason:shortfall ? 'WordPress did not return a complete public media page.' : ''};
}

function httpsUrl(value) {
  if (typeof value !== 'string') return null;
  try { return publicHttps(value); }
  catch { return null; }
}

function fileName(file) {
  if (typeof file?.filename === 'string') return file.filename;
  return urlFileName(file?.__typename === 'MediaImage' ? file.image?.url : file?.url);
}

const sameImage = (before, after) => after?.id === before.id && after.__typename === 'MediaImage' &&
  typeof before.updatedAt === 'string' && Number.isFinite(Date.parse(before.updatedAt)) &&
  after.updatedAt === before.updatedAt && after.fileStatus === before.fileStatus && after.alt === before.alt &&
  after.imageMimeType === before.imageMimeType && after.image?.url === before.image?.url;

const changedImage = (byteReason = 'native_image_changed') => ({
  association_match:'destination_changed', match:'review',
  reason:'The Shopify image changed during the audit.', byte_identity_reason:byteReason,
});
const unverifiedOriginal = {
  reason:'The Shopify image original could not be rechecked.', byte_identity_reason:'native_original_lookup_unverified',
};

async function auditImageBytes(sourceUrl, original, fetcher, verifyNative, stopped) {
  if (!httpsUrl(original?.url) || !positiveId(original.fileSize)) return {byte_identity_reason:'native_original_metadata_unavailable'};
  const sourceHash = (await readImageProof(sourceUrl, fetcher))?.hash;
  const unreadable = {byte_identity_reason:sourceHash ? 'native_original_unreadable' : 'source_original_unreadable'};
  if (!sourceHash && !verifyNative) return unreadable;
  stopped();
  const nativeHash = (await readOriginalImageProof(original, fetcher))?.hash;
  if (!nativeHash) return unreadable;
  const verdict = sourceHash ? {
    byte_identity_match:sourceHash === nativeHash ? 'matched' : 'different', byte_identity_reason:'',
  } : unreadable;
  if (!verifyNative) return verdict;

  stopped();
  const repeated = (await readOriginalImageProof(original, fetcher))?.hash;
  if (!repeated) return unreadable;
  if (repeated !== nativeHash) return changedImage('native_original_changed');
  const issue = await verifyNative();
  if (issue) return issue;
  return {...verdict, destination_original_sha256:nativeHash, destination_original_bytes:original.fileSize};
}

function unverifiedFile(row, reason) {
  Object.assign(row, {
    destination_file_id:'', destination_file_type:'', destination_mime_type:'', destination_file_status:'', destination_video_status:'',
    destination_candidates:'', destination_has_more:'', association_match:'unverified', type_match:'unverified',
    mime_match:'unverified', alt_match:'unverified', status_match:'unverified',
    playable_match:row.source_type === 'VIDEO' ? 'unverified' : 'not_applicable',
    byte_identity_match:'unverified', byte_identity_reason:'destination_lookup_unverified', match:'review', reason,
  });
}

function fileVerdicts(row, input, connection) {
  const {nodes} = connection ?? {};
  const more = connection?.pageInfo?.hasNextPage;
  if (!Array.isArray(nodes) || nodes.length > 2 || typeof more !== 'boolean' || more && nodes.length !== 2 ||
      nodes.some(file => !/^gid:\/\/shopify\/[A-Za-z][A-Za-z0-9]*\/[1-9]\d*$/.test(file?.id ?? '') ||
        !/^[A-Za-z][A-Za-z0-9]*$/.test(file.__typename ?? '')) ||
      new Set(nodes.map(file => file.id)).size !== nodes.length) {
    throw Error('Shopify returned incomplete WordPress media lookup results.');
  }
  row.destination_candidates = nodes.length;
  row.destination_has_more = more;
  const exact = nodes.filter(file => fileName(file) === input.filename);
  if (nodes.length === 0) return {...row, association_match:'missing', match:'missing'};
  if (nodes.length > 1 || more) {
    return {...row, association_match:exact.length > 1 ? 'duplicate' : 'ambiguous'};
  }
  const [file] = nodes;
  const name = fileName(file);
  if (name && name !== input.filename) return {...row, association_match:'unexpected_file'};

  const video = input.contentType === 'VIDEO';
  const nativeType = file.__typename === (video ? 'Video' : 'MediaImage');
  const reportedMime = (video ? file.originalSource?.mimeType : file.imageMimeType) ?? '';
  const correctStatus = file.fileStatus === 'READY' && (file.__typename !== 'Video' || file.status === 'READY');
  const hasMp4 = Array.isArray(file.sources) && file.sources.some(source => source.mimeType === 'video/mp4' && httpsUrl(source.url));
  const exactAlt = Object.hasOwn(file, 'alt') && (file.alt ?? '') === input.alt;
  const association = exact.length ? 'matched' : 'unverified';
  const metadataMatched = association === 'matched' && nativeType && correctStatus && exactAlt &&
    (!video || reportedMime === input.mimeType && hasMp4);
  return {
    ...row,
    destination_file_id:file.id,
    destination_file_type:file.__typename,
    destination_mime_type:reportedMime,
    destination_file_status:file.fileStatus ?? '',
    destination_video_status:file.status ?? '',
    association_match:association,
    type_match:nativeType ? 'matched' : 'review',
    mime_match:!reportedMime ? 'unverified' : reportedMime === row.source_mime_type ? 'matched' : 'review',
    alt_match:!Object.hasOwn(file, 'alt') ? 'unverified' : exactAlt ? 'matched' : 'review',
    status_match:!file.fileStatus || file.__typename === 'Video' && !file.status ? 'unverified' : correctStatus ? 'matched' : 'review',
    playable_match:!video ? 'not_applicable' : hasMp4 && correctStatus ? 'rendition_available' : 'review',
    match:metadataMatched ? 'metadata_matched' : 'review'
  };
}

export async function readWordPressMediaAudit(sourceUrl, expectedDomain, {
  query = adminQuery, fetcher = fetch, stop = () => false, onProgress = () => {}, loadFileIndex = readWordPressFileIndex,
  attachmentIds, apiUrl
} = {}) {
  if (attachmentIds !== undefined && (!Array.isArray(attachmentIds) || !attachmentIds.length ||
      attachmentIds.length > MAX_ATTACHMENT_IDS || !attachmentIds.every(positiveId) ||
      new Set(attachmentIds).size !== attachmentIds.length)) throw Error(`Enter up to ${MAX_ATTACHMENT_IDS} different WordPress attachment IDs.`);
  const selected = attachmentIds && new Set(attachmentIds);
  const unseen = selected && new Set(selected);
  const url = httpsUrl(sourceUrl);
  if (!url || url.search || url.hash || !/^(?:\/[A-Za-z0-9_.~-]+)*\/?$/.test(url.pathname)) {
    throw Error('Select a public HTTPS WordPress site for the media audit.');
  }
  const source = url.origin + url.pathname.replace(/\/+$/, '');
  const wooSource = {url:source, apiUrl}, api = wooApiOrigin(wooSource);
  const domain = typeof expectedDomain === 'string' ? expectedDomain.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) {
    throw Error('Select a Shopify shop before auditing WordPress media.');
  }
  let shop;
  const stopped = () => { if (stop()) throw Error('WordPress media audit stopped.'); };
  async function waitUntil(next) {
    stopped();
    const delay = next - Date.now();
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    stopped();
  }
  async function request(operation, variables) {
    stopped();
    const data = await query(operation, variables);
    stopped();
    const current = data?.shop;
    if (current?.myshopifyDomain !== domain || !/^gid:\/\/shopify\/Shop\/[1-9]\d*$/.test(current.id ?? '') ||
        shop && shop.id !== current.id) throw Error('Shopify destination changed during the WordPress media audit.');
    shop = current;
    return data;
  }
  await request(SHOP_QUERY);

  const media = [];
  const counts = {publicAttachments:0, media:0, supported:0, unsupported:0, metadataMatched:0, missing:0, review:0,
    destinationChecked:0, destinationUnverified:0};
  const census = {initialCount:0, observedCount:0, stoppedPage:null, reason:''};
  const omittedPages = [];
  let fileIndex = selected ? null : undefined;
  async function retainFileVerdict({position,input}, connection, originalName = '', originalNamesChecked = false) {
    if (originalName) input = {...input, filename:originalName};
    const audit = fileVerdicts(media[position], input, connection);
    if (audit.destination_file_type === 'MediaImage' && audit.type_match === 'matched' && audit.status_match === 'matched') {
      const readOriginal = async () => {
        try { return (await request(IMAGE_ORIGINAL,{id:audit.destination_file_id})).node; }
        catch (error) {
          stopped();
          if (error?.code !== 'THROTTLED') throw error;
        }
      };
      const original = await readOriginal();
      if (original === undefined) Object.assign(audit, unverifiedOriginal);
      else if (!sameImage(connection.nodes[0],original)) Object.assign(audit, changedImage());
      else {
        const originalSource = original.imageOriginalSource;
        const verifyNative = selected && audit.association_match === 'matched' ? async () => {
          const latest = await readOriginal();
          if (latest === undefined) return unverifiedOriginal;
          if (!sameImage(original,latest) || latest.imageOriginalSource?.fileSize !== originalSource.fileSize ||
              !httpsUrl(latest.imageOriginalSource?.url)) return changedImage();
        } : null;
        const sourceUrl = wooUploadSource(new URL(input.originalSource), wooSource);
        Object.assign(audit, await auditImageBytes(sourceUrl, originalSource, fetcher, verifyNative, stopped));
      }
      stopped();
    }
    if (audit.match === 'missing' && !originalNamesChecked) {
      audit.association_match = 'expected_filename_missing';
      audit.match = 'review';
      audit.reason = 'The expected StoreClone filename was absent. Original-name legacy files were not checked.';
    }
    if (audit.mime_match === 'review' || audit.byte_identity_match === 'different') audit.match = 'review';
    if (originalName && audit.association_match === 'matched') {
      audit.association_match = audit.byte_identity_match === 'matched' ? 'original_bytes_matched' : 'original_name_candidate';
      if (audit.association_match === 'original_name_candidate') audit.match = 'review';
    }
    media[position] = audit;
    counts[audit.match === 'metadata_matched' ? 'metadataMatched' : audit.match]++;
  }
  let lastId = 0, previousCount = 0, nextRead = 0, nextFileRead = 0, fileBatch = FILE_BATCH;
  async function readPage(page) {
    const endpoint = new URL(api + '/wp-json/wp/v2/media');
    endpoint.search = new URLSearchParams({
      context:'view', page:String(page), per_page:String(PAGE_SIZE), orderby:'id', order:'asc',
      _fields:'id,media_type,mime_type,source_url,alt_text'
    });
    if (selected) endpoint.searchParams.set('include', [...selected].join(','));
    await waitUntil(nextRead);
    nextRead = Date.now() + PAGE_INTERVAL;
    const result = await readAttachmentPage(fetcher, endpoint.href, page, lastId, previousCount);
    stopped();
    return result;
  }
  for (let page = 1; page <= Math.max(1, Math.ceil(census.initialCount / PAGE_SIZE)); page++) {
    let result = await readPage(page);
    let observedCount = result.observedCount;
    if (result.reason && result.status !== 429) {
      const first = result;
      nextRead = Date.now() + PAGE_RETRY_DELAY;
      result = await readPage(page);
      observedCount = result.observedCount ?? observedCount;
      if (first.status === 200 && result.status === 200 && first.shortfall && result.shortfall) {
        const stable = first.observedCount === result.observedCount && first.shortfall === result.shortfall &&
          first.attachments.every((attachment, index) => attachment.id === result.attachments[index].id);
        result.reason = stable ? '' : 'The WordPress short media page changed during its recheck.';
      }
    }
    if (result.reason) {
      if (page === 1) throw Error(result.reason);
      census.stoppedPage = page;
      census.reason = result.reason;
      census.observedCount = observedCount ?? previousCount;
      break;
    }
    previousCount = result.observedCount;
    if (page === 1) census.initialCount = previousCount;
    census.observedCount = previousCount;
    if (previousCount > census.initialCount) {
      census.reason = 'The WordPress public attachment count grew during the audit. The scan was limited to its starting range.';
    }
    const offset = (page - 1) * PAGE_SIZE;
    const startingWindow = Math.min(PAGE_SIZE, census.initialCount - offset);
    const hasAppendedRows = Math.min(PAGE_SIZE, previousCount - offset) > startingWindow;
    // Missing rows can shift a final short page across the starting bound.
    const limit = hasAppendedRows ? Math.max(0, startingWindow - result.shortfall) : startingWindow;
    const attachments = result.attachments.slice(0, limit);
    if (selected && (result.observedCount > selected.size || attachments.some(row => !selected.has(row.id)))) {
      throw Error('WordPress returned attachments outside the selected IDs.');
    }
    if (attachments.length < startingWindow) omittedPages.push({page, omittedPositions:startingWindow - attachments.length});
    const pending = [];
    for (const attachment of attachments) {
      lastId = attachment.id;
      unseen?.delete(attachment.id);
      const video = attachment.mime_type.startsWith('video/');
      if (!video && attachment.media_type !== 'image' && !attachment.mime_type.startsWith('image/')) continue;
      const row = {
        source_id:attachment.id, source_type:video ? 'VIDEO' : 'IMAGE', source_mime_type:attachment.mime_type,
        source_url:'', expected_filename:'', destination_file_id:'', destination_file_type:'', destination_mime_type:'',
        destination_file_status:'', destination_video_status:'', destination_candidates:0, destination_has_more:false,
        association_match:'unsupported_source', type_match:'unverified', mime_match:'unverified', alt_match:'unverified',
        status_match:'unverified', playable_match:video ? 'unverified' : 'not_applicable', byte_identity_match:'unverified',
        byte_identity_reason:video ? 'video_byte_comparison_unavailable' : 'no_verified_native_image',
        match:'review'
      };
      const position = media.push(row) - 1;
      let input;
      try { input = await mediaInput(attachment, source); }
      catch { counts.unsupported++; counts.review++; continue; }
      row.source_url = input.originalSource;
      row.expected_filename = input.filename;
      counts.supported++;
      pending.push({position,input});
    }
    if (pending.length && fileIndex === undefined) {
      try {
        fileIndex = await loadFileIndex(request, {stop, onProgress, originalNames:true});
        if (fileIndex?.originalNames && (!fileIndex.complete || fileIndex.opaque)) {
          fileIndex = await loadFileIndex(request, {stop, onProgress});
        }
      }
      catch (error) {
        if (error?.code !== 'THROTTLED') throw error;
        fileIndex = null;
      }
    }
    if (fileIndex?.complete && fileIndex.opaque === 0) {
      for (const row of pending) {
        let matches = fileIndex.byName.get(row.input.filename);
        const originalName = !matches?.length && fileIndex.originalNames && urlFileName(row.input.originalSource);
        if (originalName) matches = fileIndex.byName.get(originalName);
        matches ||= [];
        await retainFileVerdict(row, {nodes:matches.slice(0,2), pageInfo:{hasNextPage:matches.length>2}},
          matches.length ? originalName : '', fileIndex.originalNames === true);
      }
      counts.destinationChecked += pending.length;
      pending.length = 0;
    }
    for (let offset = 0; offset < pending.length;) {
      const batch = pending.slice(offset, offset + fileBatch);
      const sourceNames = batch.map(({input}) => selected ? urlFileName(input.originalSource) : '');
      const variables = Object.fromEntries(batch.flatMap(({input}, index) => [
        ['q' + index, [...new Set([input.filename, sourceNames[index]].filter(Boolean))].map(name => 'filename:' + JSON.stringify(name)).join(' OR ')],
        ['on' + index, true],
      ]));
      let data;
      await waitUntil(nextFileRead);
      nextFileRead = Date.now() + (fileBatch === FILE_BATCH ? FILE_INTERVAL : REDUCED_FILE_INTERVAL);
      try {
        data = await request(batch.length <= 5 ? FILES_SMALL : FILES, variables);
      } catch (error) {
        stopped();
        if (error?.code !== 'THROTTLED') throw error;
        if (fileBatch === FILE_BATCH && batch.length > 1) {
          fileBatch = Math.min(5, Math.floor(batch.length / 2));
          nextFileRead = Date.now() + REDUCED_FILE_INTERVAL;
          continue;
        }
        census.stoppedPage = page;
        census.reason = 'Shopify rate limits stopped the file lookups. Files without a completed lookup need review.';
        counts.destinationUnverified = pending.length - offset;
        counts.review += counts.destinationUnverified;
        for (const {position} of pending.slice(offset)) {
          unverifiedFile(media[position], 'Shopify rate limits prevented the file lookup.');
        }
        break;
      }
      for (const [index,row] of batch.entries()) {
        const result = data['f' + index], name = sourceNames[index];
        const originalName = name && name !== row.input.filename && result?.nodes?.length === 1 && fileName(result.nodes[0]) === name ? name : '';
        await retainFileVerdict(row, result, originalName, Boolean(name));
      }
      counts.destinationChecked += batch.length;
      offset += batch.length;
    }
    counts.publicAttachments += attachments.length;
    onProgress({phase:'wordpress_media', done:counts.publicAttachments, total:census.initialCount,
      destinationChecked:counts.destinationChecked, destinationUnverified:counts.destinationUnverified});
    if (census.stoppedPage !== null) break;
  }
  let indexed = !!fileIndex?.complete && fileIndex.opaque === 0;
  if (indexed && fileIndex.recheck) {
    try { indexed = await fileIndex.recheck(); }
    catch (error) {
      if (error?.code !== 'THROTTLED') throw error;
      indexed = false;
    }
    if (!indexed) {
      const reason = 'The Shopify Files index could not be reverified. File comparisons need review.';
      census.reason = [census.reason, reason].filter(Boolean).join(' ');
      for (const row of media) if (row.expected_filename) {
        if (!row.destination_file_id) unverifiedFile(row, reason);
        else Object.assign(row,{association_match:'unverified',byte_identity_match:'unverified',byte_identity_reason:'destination_index_changed',match:'review',reason});
      }
      counts.destinationChecked = counts.metadataMatched = counts.missing = 0;
      counts.destinationUnverified = counts.supported;
      counts.review = counts.supported + counts.unsupported;
    }
  }
  if (omittedPages.length) {
    census.omittedPages = omittedPages;
    census.omittedPositions = omittedPages.reduce((count, page) => count + page.omittedPositions, 0);
    const reason = `WordPress media left ${census.omittedPositions} starting attachment positions unverified across ${omittedPages.length} short ${omittedPages.length === 1 ? 'page' : 'pages'}.`;
    census.reason = [census.reason, reason].filter(Boolean).join(' ');
  }
  await request(SHOP_QUERY);
  counts.media = media.length;
  const mediaSelection = selected ? {requested:selected.size, unavailable:unseen.size} : null;
  if (unseen?.size) {
    for (const id of unseen) media.push({source_id:id, association_match:'source_unavailable', byte_identity_match:'unverified',
      byte_identity_reason:'source_attachment_unavailable', match:'review'});
    media.sort((a,b) => a.source_id - b.source_id);
  }
  if (selected) for (const row of media) {
    row.destination_original_sha256 ??= '';
    row.destination_original_bytes ??= '';
  }
  return {source, shop, counts, media, indexed, censusComplete:!census.reason, census, mediaSelection};
}
