import assert from 'node:assert/strict';
import test from 'node:test';
import * as ops from '../.github/scripts/operations.mjs';

const sha='a'.repeat(40), id='io.github.Openly-Useful/citewire';
const base={
  repo:{id:1335526820,full_name:'Openly-Useful/citewire',private:false,default_branch:'main'},
  release:{tag_name:'v0.3.1',draft:false,prerelease:false},
  npm:{name:'citewire',version:'0.3.1',mcpName:id,gitHead:sha},
  mcp:{server:{name:id,version:'0.3.1',packages:[{registryType:'npm',identifier:'citewire',version:'0.3.1',transport:{type:'stdio'}}]},
    _meta:{'io.modelcontextprotocol.registry/official':{status:'active',isLatest:true}}},
  commit:sha, main:sha, ci:{head_sha:sha,conclusion:'success'},
  issues:[{number:1},{number:2,pull_request:{}}], pulls:[{number:2}],
};
test('public checks bind the release tag to npm, independently of later changes on main',()=>{
  assert.deepEqual(ops.evaluate({...base,main:'b'.repeat(40),ci:{head_sha:'b'.repeat(40),conclusion:'success'}}),
    {version:'0.3.1',issues:1,pulls:1,truncated:false});
  for(const wrong of [{commit:'b'.repeat(40)},{npm:{...base.npm,version:'0.3.2'}},{repo:{...base.repo,private:true}},
    {mcp:{...base.mcp,_meta:{}}},{ci:{...base.ci,conclusion:null}},{main:'c'.repeat(40)},{issues:null}]){
    assert.throws(()=>ops.evaluate({...base,...wrong}));
  }
});
test('never echo public issue text or attacker-controlled workflow commands',()=>{
  const row={title:'::error::untrusted',body:'private',number:1};
  const result=ops.evaluate({...base,issues:Array(100).fill(row)});
  assert.equal(result.truncated,true);
  assert.doesNotMatch(JSON.stringify(result),/untrusted|private/);
});
test('weekly and business review dates follow Eastern time across DST',()=>{
  assert.deepEqual(ops.cycle(new Date('2026-12-15T14:15:00Z')),['daily','weekly']);
  assert.deepEqual(ops.cycle(new Date('2027-01-05T14:15:00Z')),['daily','weekly','monthly']);
  assert.deepEqual(ops.cycle(new Date('2027-07-06T03:30:00Z')),['daily']);
  assert.deepEqual(ops.cycle(new Date('2027-07-06T13:15:00Z')),['daily','weekly','monthly']);
});
