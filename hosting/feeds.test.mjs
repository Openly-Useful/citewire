import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshDownloads, summarize } from './feeds.mjs';
const day='2026-12-13',today='2026-12-14';
const point=(n,extra)=>({timestamp:day+'T00:00:00.000Z',vercel_request_count_count:n,...extra});
test('count each request once per method, suppress incomplete agent samples',()=>{
 const verified=[point(3,{botVerified:''}),point(1,{botVerified:'pass'})];
 const agents=[point(1,{clientUserAgent:'GPTBot/1.0'}),point(2,{clientUserAgent:'browser'}),point(1,{clientUserAgent:'Googlebot/2.1'})];
 assert.deepEqual(summarize(verified,agents,day,today),[{day,homepage:4,categorized:1,bots:{ai:1,other:1,unclassified:2}}]);
 assert.deepEqual(summarize(verified,agents.slice(1),day,today),[{day,homepage:4,categorized:1}]);
 assert.throws(()=>summarize([...verified,verified[0]],agents,day,today));
 assert.throws(()=>summarize(verified,agents,today,today));
});
test('download job checks package, date range, payload and skips a current snapshot',async()=>{
 let saved=[],requests=0;
 const ledger={feed:async()=>saved,saveFeed:async(kind,rows)=>{assert.equal(kind,'npm');saved=rows;}};
 const fetcher=async(url,opts)=>{
   requests++;
   assert.equal(url,'https://api.npmjs.org/downloads/range/2026-09-16:2026-12-13/citewire');
   assert.equal(opts.redirect,'error');
   return Response.json({package:'citewire',start:'2026-09-16',end:day,downloads:[{day,downloads:11}]});
 };
 await assert.rejects(refreshDownloads(ledger,today,async()=>Response.json({package:'other',downloads:[]})));
 await refreshDownloads(ledger,today,fetcher);
 await refreshDownloads(ledger,today,fetcher);
 assert.equal(requests,1);
 assert.deepEqual(saved,[{day,downloads:11}]);
});

test('a later slot can replace a provisional zero without inventing downloads',async()=>{
  let saved=[{day,downloads:0}],requests=0,writes=0;
  const ledger={feed:async()=>saved,saveFeed:async(kind,rows)=>{
    assert.equal(kind,'npm'); saved=rows; writes++;
  }};
  const fetcher=async()=>{
    requests++;
    return Response.json({package:'citewire',start:'2026-09-16',end:day,
      downloads:[{day,downloads:requests===1?0:17}]});
  };
  await refreshDownloads(ledger,today,fetcher);
  assert.equal(saved[0].downloads,0);
  assert.equal(writes,0);
  await refreshDownloads(ledger,today,fetcher);
  assert.equal(saved[0].downloads,17);
  await refreshDownloads(ledger,today,fetcher);
  assert.equal(requests,2);
  assert.equal(writes,1);
});

test('malformed backfill leaves a provisional zero untouched',async()=>{
  let writes=0;
  const ledger={feed:async()=>[{day,downloads:0}],saveFeed:async()=>{writes++}};
  await assert.rejects(refreshDownloads(ledger,today,async()=>Response.json({
    package:'citewire',start:'2026-09-16',end:day,downloads:[{day,downloads:-1}]})));
  assert.equal(writes,0);
});

test('a rolling refresh fills gaps, revises an earlier zero and protects the preceding positive day',async()=>{
  const current=[
    {day:'2026-12-09',downloads:2},
    {day:'2026-12-11',downloads:0},
    {day:'2026-12-12',downloads:12},
    {day,downloads:8}
  ];
  let saved;
  const ledger={feed:async()=>current,saveFeed:async(kind,rows)=>{
    assert.equal(kind,'npm');
    saved=rows;
  }};
  await refreshDownloads(ledger,today,async()=>Response.json({
    package:'citewire',start:'2026-09-16',end:day,downloads:[
      {day:'2026-12-09',downloads:0},
      {day:'2026-12-10',downloads:3},
      {day:'2026-12-11',downloads:7},
      {day:'2026-12-12',downloads:0},
      {day,downloads:0}
    ]
  }));
  assert.deepEqual(saved,[
    {day:'2026-12-09',downloads:0},
    {day:'2026-12-10',downloads:3},
    {day:'2026-12-11',downloads:7},
    {day:'2026-12-12',downloads:12},
    {day,downloads:8}
  ]);
});

test('a positive latest day does not hide a previous provisional zero',async()=>{
  let saved=[{day:'2026-12-12',downloads:0},{day,downloads:8}];
  const ledger={feed:async()=>saved,saveFeed:async(kind,rows)=>{saved=rows;}};
  const revised=[{day:'2026-12-12',downloads:17},{day,downloads:8}];
  await refreshDownloads(ledger,today,async()=>Response.json({
    package:'citewire',start:'2026-09-16',end:day,downloads:revised
  }));
  assert.deepEqual(saved,revised);
});
