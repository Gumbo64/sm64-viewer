import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBytes } from './fetchBytes.js';

function mockDownloads(t, ...attempts) {
  const delays = [];
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => {
    delays.push(ms);
    resolve();
  });
  const request = t.mock.method(globalThis, 'fetch', async () => {
    const next = attempts.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, 'unexpected additional request');
    return next;
  });
  return { delays, request };
}

function bytes(length, headers = {}) {
  return new Response(Uint8Array.of(4, 2), {
    headers: length == null ? headers : { ...headers, 'Content-Length': length },
  });
}

test('a failed fetch, rejected body and short buffer all retry the entire download', async t => {
  const bodyFailure = {
    status: 200, headers: new Headers(),
    async arrayBuffer() { throw new TypeError('Content-Length header of network response exceeds response Body.'); },
  };
  const { delays, request } = mockDownloads(t, new TypeError('Failed to fetch'), bodyFailure, bytes(8), bytes(2));
  const url = '/api/st-for/clip.m64?frame=42';
  assert.deepEqual(new Uint8Array(await fetchBytes(url)), Uint8Array.of(4, 2));
  assert.deepEqual(delays, [150, 350, 700]);
  assert.equal(request.mock.callCount(), 4);
  for (const call of request.mock.calls) assert.deepEqual(call.arguments, [url, { cache: 'no-store' }]);
});

test('a fourth transient failure propagates without a fifth attempt', async t => {
  const { delays, request } = mockDownloads(t, new Response(null, { status: 503 }),
    new Response(null, { status: 206 }), new DOMException('NetworkError', 'NetworkError'), bytes(3));
  await assert.rejects(fetchBytes('test.st'), /Incomplete download.*2 of 3/);
  assert.deepEqual(delays, [150, 350, 700]);
  assert.equal(request.mock.callCount(), 4);
});

test('permanent HTTP failures and unplayable transitions do not retry', async t => {
  const { delays } = mockDownloads(t, new Response(null, { status: 404 }),
    new Response(null, { status: 422 }), bytes(2, { 'X-SM64-State': 'transition' }));
  await assert.rejects(fetchBytes('/m64/gone'), /HTTP 404/);
  await assert.rejects(fetchBytes('/st/invalid'), /HTTP 422/);
  await assert.rejects(fetchBytes('/st/transition'), /between areas/);
  assert.deepEqual(delays, []);
});

test('only movies, states and APIs bypass cache, including URLs with queries', async t => {
  const live = ['/m64/token', '/st/token', '/api/state', 'run.M64#game', 'https://host/dir/snap.st?a=1'];
  const assets = ['/sm64-viewer/assets/index-A3v-2dfR.js?clip=x.m64', 'image.png', 'engine.wasm'];
  const { request } = mockDownloads(t, ...[...live, ...assets].map(() => bytes(null)));
  for (const url of [...live, ...assets]) await fetchBytes(url);
  for (const call of request.mock.calls) {
    const [url, init] = call.arguments;
    assert.equal(init?.cache, live.includes(url) ? 'no-store' : undefined);
  }
});

test('length checks respect wire encoding and still catch identity mismatches', async t => {
  const { delays } = mockDownloads(t, bytes(3, { 'Content-Encoding': 'identity' }), bytes(17, { 'Content-Encoding': 'gzip' }));
  assert.equal((await fetchBytes('engine.wasm')).byteLength, 2);
  assert.deepEqual(delays, [150]);
});
