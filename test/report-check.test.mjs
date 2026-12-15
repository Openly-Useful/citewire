import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyReport,compareWindows} from '../.github/scripts/report-check.mjs';

const now = Date.parse('2027-01-05T14:15Z');
const week = {end:'2027-01-04',days:7,covered:7,partial:0,missing:0,repeatResearch:1,
  researchInstallations:4,researchCalls:6,calls:8,searches:3,searchSuccess:2};
const before = {...week,end:'2026-12-28',repeatResearch:2};
const row = {homepage:10,downloads:23,categorized:null,bots:{ai:1,other:2,unclassified:7}};
const report = {end:week.end,since:'2026-12-14',current:week,previous:before,reach:{
  through:{traffic:week.end,npm:week.end},failed:[],current:row,previous:row,month:row}};
const status = {mode:'production',day:'2027-01-05',sample:'partial',homepage:{limited:false}};
test('compare complete installations only, distinguish unavailable rates and detect inconsistent data',()=>{
  assert.deepEqual(compareWindows(report,week.end),{current:0.25,previous:0.5,delta:-0.25});
  for (const patch of [{covered:6,partial:1},{researchInstallations:0,repeatResearch:0}]) {
    const data={...report,current:{...week,...patch}};
    assert.deepEqual(compareWindows(data,week.end),{current:null,previous:0.5,delta:null});
  }
  for (const patch of [{repeatResearch:5},{covered:6},{searchSuccess:4},{researchInstallations:-1}])
    assert.throws(()=>compareWindows({...report,current:{...week,...patch}},week.end));
});
function fixture({data=report,health=status,anonymous=401,cache='no-store',http=200}={}) {
  const calls=[];
  const request=async(url,options)=>{
    calls.push([url,options]);
    const signed=!!options.headers.authorization;
    return new Response(JSON.stringify(url.endsWith('status')?health:data),
      {status:signed?http:anonymous,headers:{'cache-control':cache}});
  };
  return {calls,check:()=>verifyReport({now,key:'synthetic',request})};
}
test('only authenticate against fixed protected routes, without redirects or private output',async()=>{
  const {calls,check}=fixture();
  assert.equal(await check(),true);
  assert.deepEqual(calls.map(([url,opt])=>[url,opt.redirect,!!opt.headers.authorization]),[
    ['https://citewire.org/weekly','error',false],['https://citewire.org/weekly.json','error',false],
    ['https://citewire.org/api/status','error',false],['https://citewire.org/weekly.json','error',true],
    ['https://citewire.org/api/status','error',true]]);
  for(const anonymous of [200,302,404]){
    const bad=fixture({anonymous});
    await assert.rejects(bad.check());
    assert.ok(!bad.calls.some(([,options])=>options.headers.authorization));
  }
});
test('reject stale inputs, invalid bot subtotals, nonproduction data, caching and denied access',async()=>{
  for (const change of [{cache:'public'},{http:401},{health:{...status,mode:'smoke'}},
    {health:{...status,sample:'missing'}},{data:{...report,end:before.end}},
    {data:{...report,reach:{...report.reach,through:{npm:week.end,traffic:before.end}}}},
    {data:{...report,reach:{...report.reach,current:{...row,homepage:11}}}}])
    await assert.rejects(fixture(change).check());
});
test('permit an incomplete launch day, never a stale feed for a subsequent day',async()=>{
  const initial={...report,since:week.end,current:{...week,partial:1,missing:6,covered:0},
    reach:{...report.reach,current:{...row,homepage:null,bots:null},through:{traffic:'2027-01-03',npm:week.end}}};
  assert.equal(await fixture({data:initial}).check(),true);
  await assert.rejects(fixture({data:{...initial,since:'2027-01-03'}}).check());
});
test('after Tuesday read the last closed Monday separately and reject an incorrect historical window',async()=>{
  const later = Date.parse('2027-01-06T14:15Z');
  const current = {...report,end:'2027-01-05',current:{...week,end:'2027-01-05'},previous:{...before,end:'2026-12-29'},
    reach:{...report.reach,through:{traffic:'2027-01-05',npm:'2027-01-05'}}};
  for (const historical of [report,current]){
    const urls=[];
    const request=async(url,options)=>{
      urls.push(url);
      const data=url.endsWith('status')?{...status,day:'2027-01-06'}:url.includes('?')?historical:current;
      return new Response(JSON.stringify(data),{status:options.headers.authorization?200:401,headers:{'cache-control':'private, no-store'}});
    };
    const result=verifyReport({now:later,key:'fixture',request});
    if (historical===report) assert.equal(await result,true);
    else await assert.rejects(result);
    assert.equal(urls.at(-1),'https://citewire.org/weekly.json?end=2027-01-04');
  }
});
