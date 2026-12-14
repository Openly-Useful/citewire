import test from 'node:test';
import assert from 'node:assert/strict';
import { coverageTool } from '../preview/coverage.js';
import { createPreview } from '../preview/index.js';
import { createCitewire } from '../src/index.js';

const providers = { 'gdelt-doc': { enabled: true } };
const query = 'solar power';
const args = { query, end: '2024-02-14' };
// Let each fixture reach its own response, including after a rate limit.
let now = Date.parse('2024-03-01T08:00:00Z');
function host(t, fetch) {
  t.mock.method(Date, 'now', () => now);
  const server = createPreview({ providers, fetch });
  return async (input = args) => {
    now += 60000;
    return (await server.handle({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'citewire.coverage', arguments: input },
    })).result;
  };
}

const points = () => Array.from({ length: 14 }, (_, i) => ({
  date: '202402' + String(i + 1).padStart(2, '0') + 'T000000Z',
  value: i < 7 ? 1 : i === 7 ? 28 : 0,
  norm: i === 7 ? 800 : 100,
}));
const response = data => Response.json({ timeline: [{ series: 'private label', data }] });

test('coverage is gated by explicit GDELT DOC authorization and only runs on tool call', async () => {
  for (const enabled of [false, null, 1, 'true', undefined]) {
    assert.equal(coverageTool({ providers: { 'gdelt-doc': { enabled } } }), null);
  }
  assert.equal(coverageTool({}), null);
  assert.ok(!createCitewire({ providers }).tools.some(t => t.name === 'citewire.coverage'));
  let requests = 0;
  const server = createPreview({ providers, fetch: async () => { requests++; } });
  const { result } = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const published = result.tools.find(tool => tool.name === 'citewire.coverage');
  assert.ok(published);
  assert.equal(published.annotations.openWorldHint, true);
  assert.equal(published.annotations.readOnlyHint, true);
  assert.equal(requests, 0);
});

test('one request restricts exact publisher domains, sums raw counts and normalizes against all monitored articles', async t => {
  const calls = [];
  const run = host(t, async (url, options) => {
    calls.push([new URL(url), options]);
    return response(points().reverse());
  });
  const reply = await run({ ...args, domains: ['Alpha.example', 'beta.example'] });
  assert.equal(reply.isError, false);
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url.origin + url.pathname, 'https://api.gdeltproject.org/api/v2/doc/doc');
  assert.equal(url.searchParams.get('query'), '"solar power" (domainis:alpha.example OR domainis:beta.example)');
  assert.equal(url.searchParams.get('mode').toLowerCase(), 'timelinevolraw');
  assert.equal(url.searchParams.get('format'), 'json');
  assert.equal(url.searchParams.get('startdatetime'), '20240201000000');
  assert.equal(url.searchParams.get('enddatetime'), '20240214235959');
  assert.equal(url.searchParams.has('timelinesmooth'), false);
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.ok(options.signal instanceof AbortSignal);
  const r = reply.structuredContent;
  assert.deepEqual(JSON.parse(reply.content[0].text), r);
  assert.doesNotMatch(JSON.stringify(reply), /private label/);
  assert.equal(r.provider, 'gdelt-doc');
  assert.match(r.attribution.name, /GDELT/);
  assert.equal(r.partial, false);
  assert.equal(r.daily.length, 14);
  assert.equal(r.daily[0].day, '2024-02-01');
  assert.equal(r.daily[7].sharePct, 3.5);
  assert.equal(r.daily[8].sharePct, 0);
  assert.equal(r.current.matched, 28);
  assert.equal(r.current.monitored, 1400);
  assert.equal(r.current.sharePct, 2);
  assert.equal(r.previous.sharePct, 1);
  assert.deepEqual(r.change, { matched: 21, matchedPct: 300, sharePoints: 1 });
});

test('missing days and days without a denominator suppress comparisons while observed zeros remain valid', async t => {
  const rows = points();
  const run = host(t, async () => response(rows));
  for (const point of rows.slice(0, 7)) point.value = 0;
  const zero = (await run()).structuredContent;
  assert.equal(zero.previous.matched, 0);
  assert.equal(zero.change.matchedPct, null);
  assert.equal(zero.change.sharePoints, 2);
  rows[8].norm = 0;
  rows.pop();
  const gap = (await run()).structuredContent;
  assert.equal(gap.partial, true);
  assert.equal(gap.current.observedDays, 5);
  assert.equal(gap.current.matched, null);
  assert.equal(gap.daily[8].sharePct, null);
  assert.equal(gap.daily[8].monitored, 0);
  assert.equal(gap.daily[13].matched, null);
  assert.equal(gap.daily[13].monitored, null);
  assert.equal(gap.change, null);
  rows.length = 0;
  const empty = (await run()).structuredContent;
  assert.equal(empty.current.observedDays, 0);
  assert.equal(empty.current.sharePct, null);
  assert.equal(empty.change, null);
});

test('default UTC end excludes today, and invalid windows, query syntax or domains never reach the provider', async t => {
  const calls = [];
  const run = host(t, async url => {
    calls.push(new URL(url));
    return Response.json({ timeline: [] });
  });
  const r = await run({ query, days: 30, domains: ['alpha.example'] });
  assert.equal(r.structuredContent.daily.length, 60);
  assert.equal(calls[0].searchParams.get('query'), '"solar power" domainis:alpha.example');
  assert.equal(calls[0].searchParams.get('enddatetime'), '20240229235959');
  assert.equal(calls[0].searchParams.get('startdatetime'), '20240101000000');
  for (const patch of [
    { query: '' }, { query: '  ' }, { query: 'x'.repeat(121) }, { query: '" OR domain:other' },
    { query: 'bad\nquery' }, { query: ['private'] }, { end: '2024-02-30' }, { end: '2024-03-01' },
    { end: '2023-12-10' }, { end: null }, { days: 2 }, { days: '7' }, { endpoint: 'https://private' },
    { domains: [] }, { domains: ['example.com', 'EXAMPLE.com'] }, { domains: ['site.example/a'] },
    { domains: ['127.0.0.1'] }, { domains: ['bad.example OR other'] }, { domains: ['-bad.example'] },
    { domains: ['a.test', 'b.test', 'c.test', 'd.test', 'e.test'] },
  ]) {
    assert.equal((await run({ ...args, ...patch })).isError, true, JSON.stringify(patch));
  }
  assert.equal(calls.length, 1);
});

test('bad dates, duplicate days and invalid raw values are never published as coverage', async t => {
  let bad;
  const run = host(t, async () => response([points()[0], bad]));
  for (const patch of [
    { date: '20240230T000000Z' }, { date: '20240202T030000Z' }, { date: '20240131T000000Z' },
    { date: '20240201T000000Z' }, { value: -1 }, { value: 101 }, { norm: -1 },
    { value: 0.4 }, { norm: 'private' }, { norm: null }, { norm: Number.MAX_SAFE_INTEGER },
  ]) {
    bad = { ...points()[1], ...patch };
    const reply = await run();
    assert.equal(reply.isError, true, JSON.stringify(patch));
    assert.doesNotMatch(JSON.stringify(reply), /private|solar power|https:/);
  }
});

test('provider errors and excessive decoded bodies return safe failure details without retries', async t => {
  let upstream, requests = 0;
  const run = host(t, async () => { requests++; return upstream(); });
  upstream = () => new Response('private', { status: 429, statusText: 'private', headers: { 'Retry-After': '30' } });
  const failure = await run();
  assert.equal(failure.isError, true);
  assert.match(failure.content[0].text, /429.*30/);
  assert.doesNotMatch(JSON.stringify(failure), /private|solar power|https:/);
  assert.equal(requests, 1);
  for (upstream of [
    () => new Response('private', { status: 302, headers: { location: 'https://private' } }),
    () => new Response('{"private"'), () => Response.json({}),
    () => Response.json({ timeline: [{ data: [] }, { data: [] }] }),
    () => Response.json({ timeline: [], extra: 'x'.repeat(256 * 1024) }),
    () => { throw new Error('private'); },
    () => { throw new DOMException('private', 'TimeoutError'); },
  ]) {
    const reply = await run();
    assert.equal(reply.isError, true);
    assert.doesNotMatch(JSON.stringify(reply), /private|solar power|https:/);
  }
});
