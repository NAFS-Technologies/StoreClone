import {publicHttps} from './catalog.js';

const MAX_BYTES = 20_000_000;

async function imageBlob(url, fetcher, expectedSize) {
  const response = await fetcher(url, {
    method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30_000),
  });
  const body = response?.body;
  if (!body || response.status !== 200 || response.redirected || response.headers?.has('content-range') ||
      Number(response.headers?.get('content-length')) > MAX_BYTES) {
    if (body) void body.cancel().catch(() => {});
    return null;
  }

  const limit = expectedSize ?? MAX_BYTES;
  const chunks = [];
  let size = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength === 0) return null;
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (size === 0 || (expectedSize !== undefined && size !== expectedSize)) return null;
  return new Blob(chunks);
}

function imageUrl(value) {
  try {
    if (typeof value !== 'string') return null;
    const url = publicHttps(value);
    return url.hash ? null : url.href;
  } catch { return null; }
}

const originalUrl = original => Number.isSafeInteger(original?.fileSize) && original.fileSize > 0 &&
  original.fileSize <= MAX_BYTES ? imageUrl(original.url) : null;

async function readImage(url,fetcher,expectedSize) {
  try {
    const blob = url && await imageBlob(url,fetcher,expectedSize);
    if (!blob) return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()));
    return {blob,hash:Array.from(digest,value=>value.toString(16).padStart(2,'0')).join('')};
  } catch { return null; }
}

export const readImageProof = (url,fetcher) => readImage(imageUrl(url),fetcher);
export const readOriginalImageProof = (original,fetcher) => readImage(originalUrl(original),fetcher,original?.fileSize);
export async function originalImageMatches(hash,original,fetcher) {
  return !!hash && (await readOriginalImageProof(original,fetcher))?.hash === hash;
}

export async function unchangedImage(url,hash,original,fetcher) {
  return !!hash && (await readImageProof(url,fetcher))?.hash === hash && originalImageMatches(hash,original,fetcher);
}

export async function compareOriginalImage(sourceUrl,originalSource,fetcher=fetch,approvedHash) {
  const original = originalUrl(originalSource);
  if (!original) return 'unverified';
  const sourceHash = (await readImageProof(sourceUrl,fetcher))?.hash;
  if (!sourceHash) return 'unverified';
  if (approvedHash && sourceHash !== approvedHash) return 'different';
  const originalHash = (await readImage(original,fetcher,originalSource.fileSize))?.hash;
  return !originalHash ? 'unverified' : sourceHash === originalHash ? 'matched' : 'different';
}
