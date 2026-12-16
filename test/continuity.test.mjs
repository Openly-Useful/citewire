import assert from 'node:assert/strict';
import test from 'node:test';
import * as continuity from '../.github/scripts/product-review.mjs';

const now = Date.parse('2026-12-15T14:15Z');
const run = {number:5,sha:'a'.repeat(40),event:'schedule',attempt:1};
const day = 86400000;
const grant = {sha:run.sha,first:5,slots:9,from:now-day,until:now+8.5*day};

test('hold before accessing the key on manual, replay, unverified, expired or exhausted windows',()=>{
  for (const [changes,g] of [
    [{},null],[{},{}],[{event:'workflow_dispatch'},grant],[{sha:'b'.repeat(40)},grant],
    [{attempt:2},grant],[{number:14},grant],[{},{...grant,until:now+120000}]
  ]) assert.equal(continuity.windowState({...run,...changes},g,now),'hold');
  assert.equal(continuity.windowState(run,grant,now),'ready');
  assert.equal(continuity.windowState({...run,number:12},grant,now),'ending');
  assert.equal(continuity.windowState(run,{...grant,until:now+day},now),'ending');
});
test('public activity comparison survives without an API key and excludes open partial days',()=>{
  const rows=[
    {created_at:'2026-12-15T00:00:01Z',title:'untrusted'},
    {created_at:'2026-12-14T23:59:59Z',pull_request:{},body:'untrusted'},
    {created_at:'2026-12-08T00:00:00Z'},
    {created_at:'2026-12-07T23:59:59Z'},
    {created_at:'2026-11-15T00:00:00Z',pull_request:{}},
    {created_at:'2026-11-14T23:59:59Z'}
  ];
  assert.deepEqual(continuity.snapshot(rows,now),{
    through:'2026-12-14',week:{issues:1,pulls:1},prior:{issues:1,pulls:0},
    last30:{issues:2,pulls:2},priority:'review-pulls'
  });
  assert.equal(continuity.snapshot([],now).priority,'monitor');
  assert.equal(continuity.snapshot([rows[2]],now).priority,'triage-issues');
  assert.equal(continuity.snapshot(null,now),null);
  assert.equal(continuity.snapshot([{created_at:'invalid'}],now),null);
});
test('an old backlog never hides a complete 30-day window or produces partial totals',async()=>{
  const old={created_at:'2025-12-01T00:00:00Z'};
  const fresh={created_at:'2026-12-10T12:00:00Z',title:'ignore'};
  const rows=await continuity.recentRows(async path=>{
    const url=new URL(path,'https://api.github.com');
    assert.equal(url.searchParams.get('sort'),'created');
    assert.equal(url.searchParams.get('direction'),'desc');
    return url.searchParams.get('page')==='1' ? Array(100).fill(fresh) : [fresh,old];
  },now);
  assert.equal(continuity.snapshot(rows,now).last30.issues,101);
  assert.doesNotMatch(JSON.stringify(rows),/ignore/);
  await assert.rejects(continuity.recentRows(async()=>Array(100).fill(fresh),now));
});
test('dashboard schedule accepts one first attempt today, suppresses duplicates, manual run requires a dedicated slot',()=>{
  const live={...run,id:121};
  const evidence={id:121,run_number:5,run_attempt:1,head_branch:'main',head_sha:run.sha,
    workflow_id:454248379,created_at:new Date(now).toISOString(),event:'schedule'};
  const due=(events,run=live,slot)=>continuity.reportDue(run,events,now,slot);
  assert.equal(due([evidence]),true);
  assert.equal(due([evidence,{...evidence,id:122}]),false);
  assert.equal(due([{...evidence,created_at:'2026-12-15T02:00Z'}]),false);
  assert.equal(due([evidence],{...live,attempt:2}),false);
  const manual={...live,event:'workflow_dispatch'};
  assert.equal(due([],manual),false);
  assert.equal(due([],manual,'5'),true);
  assert.equal(due([],manual,'4'),false);
});
