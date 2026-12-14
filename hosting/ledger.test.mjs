import test from 'node:test';
import assert from 'node:assert/strict';
import { openHostedLedger } from './ledger.mjs';
import { buildReport } from '../apps/insights/dashboard/report.js';
import { shift } from '../apps/insights/ledger.js';

const secret = 'a'.repeat(64);
const day = '2026-12-14';
const usage = {
  kind: 'usage', id: 'dbcfb3a6-d701-46c3-8b3f-af822b20542c', tool: 'citewire.search',
  client: 'codex', mode: 'interactive', outcome: 'success'
};
const visit = { kind: 'visit', id: usage.id, source: 'github' };

function fixture() {
  const blobs = new Map();
  let tick = 0;
  let instant = new Date(day);
  const clock = () => instant;
  function set(date, hour = 0) { instant = new Date(Date.parse(date) + hour * 3600000); }
  class BlobPreconditionFailedError extends Error {}
  const store = {
    BlobPreconditionFailedError,
    async get(path, options) {
      assert.equal(options.access, 'private');
      assert.equal(options.useCache, false);
      assert.equal(options.headers['accept-encoding'], 'identity');
      const file = blobs.get(path);
      if (!file) return null;
      const { body, ...blob } = file;
      return { statusCode: 200, stream: new Response(body).body, blob: { ...blob, size: Buffer.byteLength(body) } };
    },
    async put(pathname, body, options) {
      assert.equal(options.access, 'private');
      assert.equal(options.addRandomSuffix, false);
      assert.equal(options.ttlDays, !pathname.endsWith('/settings.json') ? 90 : undefined);
      if (options.ifMatch) {
        if (blobs.get(pathname)?.etag !== options.ifMatch) throw new BlobPreconditionFailedError();
      } else {
        assert.equal(options.allowOverwrite, false);
        if (blobs.has(pathname)) throw Error('Already exists');
      }
      const blob = { etag: String(++tick), pathname };
      blobs.set(pathname, { body, ...blob });
      return blob;
    },
    async list({ prefix, cursor = 0 }) {
      const rows = [...blobs.values()].filter(b => b.pathname.startsWith(prefix)).reverse();
      const more = rows.length > +cursor + 2;
      return { blobs: rows.slice(+cursor, +cursor + 2), hasMore: more, cursor: more ? String(+cursor + 2) : undefined };
    },
    async del(path, options) {
      if (blobs.get(path)?.etag !== options?.ifMatch) throw new BlobPreconditionFailedError();
      blobs.delete(path);
    }
  };
  const open = (overrides = {}) => openHostedLedger({ store, secret, clock, ...overrides });
  return { open, ledger: open(), store, set, clock, blobs };
}

test('only validated event dimensions reach storage, with separate browser and installation IDs', async () => {
  const { ledger, blobs, set } = fixture();
  await assert.rejects(ledger.record({ ...usage, query: 'private' }, day), { status: 400 });
  assert.equal(blobs.size, 0);
  await ledger.record(visit, day);
  await ledger.record(usage, day);
  const disk = JSON.stringify([...blobs]);
  assert(!disk.includes(usage.id) && !disk.includes(secret) && !disk.includes('private'));
  set('2026-12-15');
  const input = await ledger.reportInput('2026-12-15', day);
  assert.notEqual(input.events[0].id, input.events[1].id);
  assert.match(input.events[1].id, /^[0-9a-f]{64}$/);
  const report = buildReport(input.events, input);
  assert.equal(report.current.researchInstallations, 1);
  assert.equal(report.current.visitors, 1);
  assert.equal(report.current.partial, 1);
  assert.equal(report.current.missing, 6);
});

test('parallel cold starts, concurrent updates and observations retain all acknowledged events', async () => {
  const { open, ledger, clock, set } = fixture();
  await Promise.all([ledger.record(usage, day), open().record(visit, day), open().observe(clock())]);
  await Promise.all([open().record(usage, day), open().record(usage, day), open().record(usage, day)]);
  for (let h = 1; h < 24; h++) { set(day, h); await ledger.observe(clock()); }
  set('2026-12-15');
  const input = await open().reportInput('2026-12-15', day);
  assert.equal(input.events.length, 5);
  assert.equal(input.coverage[day], 'full');
  assert.equal(buildReport(input.events, input).current.researchCalls, 4);
});

test('private reports reject swapped keys, damaged blobs and missing versions without overwrites', async () => {
  const { ledger, blobs, open, set } = fixture();
  assert.throws(() => open({ secret: '' }));
  assert.throws(() => open({ prefix: '../other' }));
  await ledger.record(usage, day);
  set('2026-12-15');
  await assert.rejects(open({ secret: 'b'.repeat(64) }).record(usage, '2026-12-15'), { status: 503 });
  const file = [...blobs.values()].find(row => row.pathname.includes(day));
  const etag = file.etag;
  file.etag = '';
  await assert.rejects(ledger.reportInput('2026-12-15', day), { status: 503 });
  file.etag = etag;
  file.body = file.body.replace('interactive', 'automated');
  await assert.rejects(ledger.reportInput('2026-12-15', day), { status: 503 });
  set(day);
  await assert.rejects(ledger.record(visit, day), { status: 503 });
  assert.equal(file.etag, etag);
});

test('old successes count once, missing days stay unknown and purge respects retention and namespace', async () => {
  const { set, open, ledger, blobs, clock } = fixture();
  const smoke = open({ prefix: 'smoke' });
  const days = [-91, -90, -89, -45, -2, -1].map(n => shift(day, n));
  for (const d of days) {
    set(d);
    await ledger.record(usage, d);
    await smoke.record(visit, d);
  }
  set(day);
  await ledger.observe(clock());
  const input = await ledger.reportInput(day, days.at(-1));
  assert.equal(input.firstSuccessDays.size, 1);
  assert.equal([...input.firstSuccessDays.values()][0], days[2]);
  assert.equal(input.since, days[2]);
  assert.equal(input.events.length, 2);
  const report = buildReport(input.events, input);
  assert.equal(report.current.firstSuccess, 0);
  assert.equal(report.current.repeatResearch, 1);
  assert.equal(report.current.missing, 5);
  assert.equal(report.current.visitors, 0);
  await ledger.purge(day);
  const paths = [...blobs.keys()];
  assert.equal(paths.filter(p => p.includes(days[2])).length, 2);
  for (const expired of days.slice(0, 2)) {
    const remaining = paths.filter(p => p.includes(expired));
    assert.equal(remaining.length, 1);
    assert.match(remaining[0], /^smoke\//);
  }
  await assert.rejects(ledger.purge('2026-12-15'));
});

test('a cap or limited signal rules out full-day coverage and failed writes cannot create success', async () => {
  const { ledger, store, set, clock } = fixture();
  for (let h = 0; h < 24; h++) { set(day, h); await ledger.observe(clock(), h === 1); }
  store.put = async () => { throw Error('private failure'); };
  await assert.rejects(ledger.record(usage, day), { status: 503 });
  set('2026-12-15');
  const input = await ledger.reportInput('2026-12-15', day);
  assert.equal(input.events.length, 0);
  assert.equal(input.coverage[day], 'partial');
});

test('reports fail closed across a UTC rollover or a listed file vanishing', async () => {
  const { ledger, store, set } = fixture();
  await ledger.record(usage, day);
  set('2026-12-15');
  const get = store.get;
  store.get = async (...args) => { set('2026-12-16'); return get(...args); };
  await assert.rejects(ledger.reportInput('2026-12-15', day), { status: 503 });
  store.get = async (path, opts) => path.includes(day) ? null : get(path, opts);
  await assert.rejects(ledger.reportInput('2026-12-16', day), { status: 503 });
});

test('a race for the final daily slot cannot exceed 5000, and the next UTC day resets the cap', async () => {
  const { createHmac } = await import('node:crypto');
  const { ledger, open, blobs, set } = fixture();
  await ledger.record(usage, day);
  const file = [...blobs.values()].find(row => row.pathname.includes(day));
  // Prepare a signed near-capacity fixture without rewriting 2 GB in the test.
  const { data } = JSON.parse(file.body);
  data.events = Array(4999).fill(data.events[0]);
  const mac = createHmac('sha256', secret).update(file.pathname + '\n' + JSON.stringify(data)).digest('hex');
  file.body = JSON.stringify({ data, mac });
  const results = await Promise.allSettled([ledger.record(visit, day), open().record(visit, day)]);
  const errors = results.filter(result => result.status === 'rejected');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].reason.status, 429);
  assert.equal(errors[0].reason.resetAt, Date.parse('2026-12-15'));
  set('2026-12-15');
  await ledger.record(usage, '2026-12-15');
  const input = await ledger.reportInput('2026-12-15', day);
  assert.equal(input.events.length, 5000);
  assert.equal(input.coverage[day], 'partial');
});

test('a repeated row at a page boundary cannot double-count a day', async () => {
  const { ledger, store, set } = fixture();
  await ledger.record(usage, day);
  const list = store.list;
  store.list = async opts => {
    const page = await list(opts);
    return { ...page, blobs: page.blobs.concat(page.blobs) };
  };
  set('2026-12-15');
  const input = await ledger.reportInput('2026-12-15', day);
  assert.equal(input.events.length, 1);
});

test('missing store history stays empty before collection and storage errors do not disclose details', async () => {
  const { ledger, store, blobs } = fixture();
  const empty = await ledger.reportInput(day, '2026-12-13');
  assert.equal(blobs.size, 0);
  assert.equal(buildReport(empty.events, empty).current.missing, 7);
  store.get = async () => { throw new Error('sensitive'); };
  await assert.rejects(ledger.record(usage, day), error => error.status === 503 && !error.message.includes('sensitive'));
});

test('a transient read can recover once, an ambiguous write cannot be counted twice',async()=>{
  const {store,ledger}=fixture();
  await ledger.record(usage,day);
  store.BlobServiceNotAvailable=class extends Error {};
  const get=store.get,put=store.put;
  let reads=0, writes=0;
  store.get=async (...args)=>{
    if (!reads++) throw new store.BlobServiceNotAvailable();
    return get(...args);
  };
  await ledger.record(usage,day);
  assert.equal(reads,2);
  store.put=async(...args)=>{writes++;await put(...args);throw new store.BlobServiceNotAvailable()};
  await assert.rejects(ledger.record(usage,day),{status:503});
  assert.equal(writes,1);
  assert.equal((await ledger.reportInput(day,day)).events.length,3);
});

test('conditional appends keep working above the private store compression threshold',async()=>{
  const {store,ledger,blobs}=fixture();
  const get=store.get;
  store.get=async(name,options)=>{
    const page=await get(name,options);
    if(page?.blob.size>1024 && options.headers?.['accept-encoding']!=='identity') page.blob.etag='W/'+page.blob.etag;
    return page;
  };
  for(let i=0;i<25;i++)await ledger.record(usage,day);
  assert.ok(blobs.get('citewire/v1/day/'+day+'.json').body.length>1024);
  assert.equal((await ledger.reportInput(day,day)).events.length,25);
});

test('separate signed feeds retain completed UTC days and reject invalid imports',async()=>{
  const {ledger,blobs,set}=fixture();
  assert.equal(typeof ledger.saveFeed,'function');
  const rows=[{day:'2026-12-13',homepage:2,categorized:1}];
  await ledger.saveFeed('traffic',rows);
  await ledger.saveFeed('npm',[{day:'2026-12-13',downloads:43}]);
  assert.deepEqual(await ledger.feed('traffic'),rows);
  await assert.rejects(ledger.saveFeed('traffic',[{...rows[0],day}]));
  await assert.rejects(ledger.saveFeed('traffic',[{...rows[0],userAgent:'secret'}]));
  await assert.rejects(ledger.saveFeed('../x',rows));
  assert.deepEqual(await ledger.feed('traffic'),rows);
  assert.equal((await ledger.feed('npm'))[0].downloads,43);
  set('2026-12-16');
  await ledger.saveFeed('traffic',[{day:'2026-12-15',homepage:3,categorized:0}]);
  assert.equal((await ledger.feed('traffic')).length,2);
  assert.equal(blobs.size,2);
  set('2027-03-16');
  assert.deepEqual(await ledger.feed('traffic'),[]);
});

test('homepage counters retain only categories and stop at incomplete UTC dates', async()=>{
 const {open,set,clock,blobs}=fixture();
 const pages=open({prefix:'homepage'});
 assert.equal(typeof pages.countRequest,'function');
 await pages.observe(clock());
 await assert.rejects(pages.countRequest('raw request header',day));
 await Promise.all(['ai','other','unclassified','unclassified'].map(k=>pages.countRequest(k,day)));
 for(let hour=1;hour<24;hour++){set(day,hour);await pages.observe(clock());}
 set('2026-12-15');
 await pages.observe(clock());
 assert.equal((await pages.completed(day)).homepage,4);
 assert.deepEqual(await pages.completed(day),{day,homepage:4,categorized:null,bots:{ai:1,other:1,unclassified:2}});
 assert.equal(await pages.completed('2026-12-15'),null);
 set('2026-12-16');
 assert.equal(await pages.completed('2026-12-15'),null);
 assert.ok(!JSON.stringify([...blobs]).includes('raw request header'));
});

test('hourly checks expose partial progress only in the private status', async()=>{
 const {open}=fixture();
 const pages=open({prefix:'homepage'});
 await pages.countRequest('ai',day);
 assert.deepEqual(await pages.progress(day),{ai:1,other:0,unclassified:0,limited:false});
 assert.equal(await pages.completed(day),null);
});
