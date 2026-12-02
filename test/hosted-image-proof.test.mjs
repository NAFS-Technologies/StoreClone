import assert from 'node:assert/strict';
import test from 'node:test';
import {compareOriginalImage} from '../shopify-hosted/extensions/app-home/src/image-proof.js';

const source = 'https://wordpress.example.com/uploads/image.webp';
const original = {url: 'https://storage.example.net/original.webp?signature=ephemeral', fileSize: 3};
const bytes = (...values) => new Response(Uint8Array.from(values));

test('compares hashes of both full originals and uses credential-free fresh GETs', async () => {
  for (const [target, expected] of [[[1, 2, 3], 'matched'], [[1, 2, 4], 'different']]) {
    const calls = [];
    const result = await compareOriginalImage(source, original, async (url, {signal, ...options}) => {
      calls.push(url);
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(options, {method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'});
      return url === source ? bytes(1, 2, 3) : bytes(...target);
    });
    assert.equal(result, expected);
    assert.deepEqual(calls, [source, original.url]);
  }
});

test('keeps inaccessible, partial, or incorrectly sized originals unverified', async t => {
  for (const [label, target] of [
    ['CORS or network error', () => {throw Error('Could not fetch the signed original: ' + original.url);}],
    ['partial response', () => new Response(Uint8Array.of(1, 2, 3), {status: 206})],
    ['shorter than native size', () => bytes(1, 2)],
    ['larger than native size', () => bytes(1, 2, 3, 4)],
  ]) await t.test(label, async () => {
    const result = await compareOriginalImage(source, original, async url => url === source ? bytes(1, 2, 3) : target());
    assert.equal(result, 'unverified');
  });
  let requests = 0;
  const noFetch = () => {requests++;};
  assert.equal(await compareOriginalImage(source, {...original, fileSize: 20_000_001}, noFetch), 'unverified');
  assert.equal(await compareOriginalImage(source, {...original, fileSize: null}, noFetch), 'unverified');
  assert.equal(await compareOriginalImage('http://wordpress.example.com/image.webp', original, noFetch), 'unverified');
  assert.equal(requests, 0);
});

test('cancels a response that exceeds 20 MB even with a smaller Content-Length', async () => {
  const chunk = new Uint8Array(1_000_000);
  let cancelled = false, requests = 0;
  const stream = new ReadableStream({
    pull(controller) {controller.enqueue(chunk);},
    cancel() {cancelled = true;},
  });
  const result = await compareOriginalImage(source, original, async () => {
    requests++;
    return new Response(stream, {headers: {'Content-Length': '1'}});
  });
  assert.equal(result, 'unverified');
  assert.equal(cancelled, true);
  assert.equal(requests, 1);
});
