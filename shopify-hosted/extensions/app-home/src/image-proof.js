import {publicHttps} from './catalog.js';

const MAX_BYTES = 20_000_000;

async function imageDigest(url, fetcher, expectedSize) {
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
      size += value.byteLength;
      if (size > limit) return null;
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (size === 0 || (expectedSize !== undefined && size !== expectedSize)) return null;
  const bytes = await new Blob(chunks).arrayBuffer();
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function compareOriginalImage(sourceUrl, originalSource, fetcher = fetch) {
  try {
    const {url, fileSize} = originalSource ?? {};
    if (typeof sourceUrl !== 'string' || typeof url !== 'string' ||
        !Number.isSafeInteger(fileSize) || fileSize < 1 || fileSize > MAX_BYTES) return 'unverified';
    const source = publicHttps(sourceUrl), original = publicHttps(url);
    if (source.hash || original.hash) return 'unverified';

    const sourceDigest = await imageDigest(source.href, fetcher);
    if (!sourceDigest) return 'unverified';
    const originalDigest = await imageDigest(original.href, fetcher, fileSize);
    if (!originalDigest) return 'unverified';
    return sourceDigest.every((byte, index) => byte === originalDigest[index]) ? 'matched' : 'different';
  } catch {
    return 'unverified';
  }
}

async function readProof(value, fetcher, expectedSize) {
  try {
    if (typeof value !== 'string') return null;
    const url = publicHttps(value);
    if (url.hash) return null;
    const digest = await imageDigest(url.href, fetcher, expectedSize);
    return digest ? {hash:Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')} : null;
  } catch {
    return null;
  }
}

export const readImageProof = (url, fetcher) => readProof(url, fetcher);

export function readOriginalImageProof(original, fetcher) {
  const size = original?.fileSize;
  return Number.isSafeInteger(size) && size > 0 && size <= MAX_BYTES
    ? readProof(original.url, fetcher, size) : null;
}
