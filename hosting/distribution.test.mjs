import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../apps/insights/dashboard/reach.js';
import {buildReport} from '../apps/insights/dashboard/report.js';
import {renderDashboard} from '../apps/insights/dashboard/render.js';
import * as server from '../apps/insights/server.js';

const days=Array.from({length:30},(_,i)=>new Date(Date.UTC(2026,10,14+i)).toISOString().slice(0,10));
const today='2026-12-14';
const site=days.map(day=>({day,homepage:10,categorized:3,bots:{ai:1,other:3,unclassified:6}}));
const npm=days.map(day=>({day,downloads:4}));
const report=()=>buildReport([],{since:today,end:'2026-12-13',coverage:{}});
test('server exports its actual page assets and awaits a hosted ledger',async()=>{
 assert.equal(typeof server.loadSite,'function');
 assert.equal(typeof server.serve,'function');
 assert.match(String(server.loadSite().get('/')[1]),/id="cw-measure"/);
});
test('missing download days do not hide observed traffic or count as zero',()=>{
 assert.equal(typeof api.distribution,'function');
 const r=report();
 r.reach=api.distribution(site,npm.slice(0,29),r);
 assert.equal(r.reach.current.homepage,70);
 assert.equal(r.reach.current.categorized,21);
 assert.equal(r.reach.current.downloads,null);
 assert.equal(r.reach.previous.downloads,28);
 assert.equal(r.reach.month.downloads,null);
 assert.deepEqual(r.reach.month.bots,{ai:30,other:90,unclassified:180});
 assert.equal(r.current.missing,7);
 assert.match(renderDashboard(r),/Homepage requests by user agent/);
});
test('no false zeros on an incomplete traffic import, no duplicate dates or raw fields',()=>{
 assert.equal(typeof api.distribution,'function');
 const r=api.distribution(site.slice(1),npm,report());
 assert.equal(r.month.homepage,null);
 assert.equal(r.month.downloads,120);
 assert.throws(()=>api.distribution([...site,site[0]],npm,report()));
 assert.throws(()=>api.distribution([{...site[0],ip:'omitted'}],npm,report()));
 assert.throws(()=>api.distribution([], [{...npm[0],downloads:-1}],report()));
});

test('signature counts remain available independently of Vercel verification',()=>{
 const traffic=site.map((row,i)=>i===29?{...row,categorized:null}:row);
 const result=api.distribution(traffic,npm,report());
 assert.equal(result.current.categorized,null);
 assert.equal(result.previous.categorized,21);
 assert.equal(result.month.homepage,300);
 assert.equal(result.current.bots.other,21);
});
