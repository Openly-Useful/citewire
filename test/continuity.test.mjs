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
  assert.equal(continuity.snapshot(Array(100).fill(rows[2]),now),null);
  assert.equal(continuity.snapshot([{created_at:'invalid'}],now),null);
});
