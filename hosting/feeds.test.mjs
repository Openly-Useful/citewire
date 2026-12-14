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
