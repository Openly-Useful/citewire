import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForNpm } from '../.github/scripts/wait-for-npm.mjs';

const expected = {
  name: 'citewire',
  version: '1.2.3',
  mcpName: 'io.github.Openly-Useful/citewire',
  gitHead: 'ac9fae90da2932995c90168618a3fa14163ff241',
};
const metadata = 'https://registry.npmjs.org/citewire/1.2.3';
const tarball = 'https://registry.npmjs.org/citewire/-/citewire-1.2.3.tgz';
const manifest = {
  ...expected,
  dist: {
    tarball,
    integrity: 'sha512-ankyVPRLMIZQUebF1PS7rjJ5dDIPesYPhNEx9Ht7RQvo2i3U2MkljV7Bu5zEm809ncy1Im9LOIknQl/IXWVB3g==',
  },
};

function registry(getResponse) {
  const delays = [];
  const urls = [];
  const done = waitForNpm(expected, {
    async fetchImpl(url, options) {
      assert.equal(options.method ?? 'GET', 'GET');
      assert.equal(options.redirect, 'manual');
      assert.ok(options.signal instanceof AbortSignal);
      urls.push(url);
      return getResponse(url, urls.length, delays.reduce((a, b) => a + b, 0));
    },
    async sleep(ms) {
      delays.push(ms);
      assert.ok(delays.length < 100, 'polling must stop');
    },
    log() {},
  });
  return { done, delays, urls };
}

test('npm may take over seven minutes to expose the version and then its tarball', async () => {
  let tarballRequests = 0;
  const run = registry((url, attempt, elapsed) => {
    if (elapsed < 420_000) return new Response(null, { status: 404 });
    if (url === metadata) return Response.json(manifest);
    if (++tarballRequests === 1) return new Response(null, { status: 404 });
    return new Response('fixture tarball');
  });
  await run.done;
  assert.ok(run.delays.reduce((a, b) => a + b, 0) > 420_000);
  assert.ok(run.delays[0] < run.delays.at(-1));
  assert.equal(tarballRequests, 2);
  assert.ok(run.urls.every(url => url === metadata || url === tarball));
  assert.equal(run.urls.at(-1), tarball);
});

test('npm retries read timeouts, rate limits and server errors and accepts omitted gitHead', async () => {
  const run = registry((url, attempt) => {
    if (attempt === 1) throw new DOMException('request timeout', 'TimeoutError');
    if (attempt === 2) return new Response(null, { status: 429 });
    if (attempt === 3) return new Response(null, { status: 503 });
    if (attempt === 4) throw new TypeError('fetch failed');
    if (attempt === 5) return new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException('body timeout', 'AbortError')); },
    }));
    if (url === metadata) return Response.json({ ...manifest, gitHead: undefined });
    return new Response('fixture tarball');
  });
  await run.done;
  assert.deepEqual(run.urls, [metadata, metadata, metadata, metadata, metadata, metadata, tarball]);
});

test('a version that stays invisible stops polling with MCP-only recovery guidance', async () => {
  const run = registry(() => new Response(null, { status: 404 }));
  await assert.rejects(run.done, /404.*publish_npm=false.*publish_mcp_registry=true/);
  const elapsed = run.delays.reduce((a, b) => a + b, 0);
  assert.ok(elapsed >= 420_000 && elapsed < 900_000);
  assert.equal(run.urls.length, run.delays.length + 1);
});

for (const [key, value] of [
  ['name', 'different-package'],
  ['version', '1.2.4'],
  ['mcpName', 'io.github.openly-useful/citewire'],
  ['mcpName', undefined],
  ['gitHead', 'abcd'],
  ['dist', { ...manifest.dist, tarball: 'https://other.example/file' }],
]) {
  test(`${value === undefined ? 'missing' : 'mismatched'} npm ${key} stops before downloading`, async () => {
    const run = registry(() => Response.json({ ...manifest, [key]: value }));
    await assert.rejects(run.done, new RegExp(key));
    assert.deepEqual(run.urls, [metadata]);
    assert.deepEqual(run.delays, []);
  });
}

test('a permanent npm access error stops immediately', async () => {
  const run = registry(() => new Response(null, { status: 403 }));
  await assert.rejects(run.done, /403/);
  assert.deepEqual(run.delays, []);
});

test('a wrong tarball stops before MCP submission', async () => {
  const run = registry(url => url === metadata ? Response.json(manifest) : new Response('wrong'));
  await assert.rejects(run.done, /integrity/);
  assert.deepEqual(run.urls, [metadata, tarball]);
  assert.deepEqual(run.delays, []);
});
