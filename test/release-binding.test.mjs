import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bind} from '../.github/scripts/release-binding.mjs';
import {history,reviewWindow} from '../.github/scripts/product-review.mjs';
const base='a'.repeat(40),sha='b'.repeat(40),tree='d'.repeat(40),id=1335526820;
const env={GITHUB_REPOSITORY:'Openly-Useful/citewire',GITHUB_REPOSITORY_ID:String(id),
 GITHUB_REPOSITORY_OWNER_ID:'316745629',GITHUB_REF:'refs/heads/main',GITHUB_REF_PROTECTED:'true',
 GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,
 GITHUB_EVENT_NAME:'workflow_dispatch',CITEWIRE_BINDING_BASE:base};
const repo={id,full_name:env.GITHUB_REPOSITORY,private:false};
function fixture(changes={}){
  const github={path:'.github',mode:'040000',type:'tree',sha:tree};
  const ci={head_sha:sha,head_branch:'main',workflow_id:335304091,repository:repo,event:'push',
    path:'.github/workflows/ci.yml',status:'completed',conclusion:'success',run_attempt:1};
  const pull={merged_at:'2026-12-26T05:00:00Z',state:'closed',merge_commit_sha:sha,
    base:{ref:'main',repo},head:{repo}};
  const routes={
   ['/git/trees/'+sha]:{truncated:false,tree:[github]},
   ['/git/trees/'+base]:{truncated:false,tree:[{...github}]},
   ['/compare/'+base+'...'+sha+'?per_page=1']:{status:'ahead',merge_base_commit:{sha:base}},
   ['/commits/'+sha+'/pulls?per_page=100']:[pull],
   ['/actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=1']:{total_count:1,workflow_runs:[ci]},
   '/branches/main':{name:'main',protected:true,commit:{sha}}
  };
  return Object.assign(routes,changes);
}
const attempt=(routes,overrides={})=>bind({...env,...overrides},async path=>{
  assert.ok(Object.hasOwn(routes,path),path);
  return routes[path];
});
test('accept a protected PR merge only with unchanged workflow tree and exact successful main CI',async()=>{
  assert.equal(await attempt(fixture()),sha);
  assert.equal(await attempt(fixture(),{CITEWIRE_BINDING_BASE:sha}),sha);
  for(const patch of [{GITHUB_REF_PROTECTED:'false'},{GITHUB_REPOSITORY_ID:'20'},
    {GITHUB_REPOSITORY_OWNER_ID:'44'},{GITHUB_REF:'refs/heads/topic'},{GITHUB_RUN_ATTEMPT:'2'},
    {CITEWIRE_BINDING_BASE:''},{GITHUB_SHA:'main'},{GITHUB_EVENT_NAME:'pull_request'}]){
    await assert.rejects(attempt(fixture(),patch));
  }
});
test('hold on drift, incomplete proof, fork, moved main, replaced gate or rerun',async()=>{
  for(const mutate of [
    ({a})=>a.tree[0].sha=sha,({a})=>a.truncated=true,({a})=>a.tree=[],
    ({baseTree})=>baseTree.tree=[],({cmp})=>cmp.merge_base_commit.sha=sha,({cmp})=>cmp.status='diverged',
    ({pull})=>pull.base.ref='dev',({pull})=>pull.head.repo={id:1},({pull})=>pull.merged_at=null,
    ({pull})=>pull.merge_commit_sha=base,({ci})=>ci.total_count=2,
    ({ci})=>ci.workflow_runs[0].conclusion='failure',({ci})=>ci.workflow_runs[0].head_sha=base,
    ({ci})=>ci.workflow_runs[0].workflow_id=5,({ci})=>ci.workflow_runs[0].run_attempt=2,
    ({head})=>head.protected=false,({head})=>head.commit.sha=base
  ]){
    const r=structuredClone(fixture());
    const [a,baseTree,cmp,pulls,ci,head]=Object.values(r);
    mutate({a,baseTree,cmp,pull:pulls[0],ci,head});
    await assert.rejects(attempt(r),String(mutate));
  }
});
test('reuse dates only for the accepted revision and original authorization',()=>{
  const grant={sha:base,firstDay:'2026-12-26',from:1,until:2,slots:1};
  const ctx={APPROVED_WINDOW_HEAD:base,CITEWIRE_REVIEW_HEAD:sha,GITHUB_SHA:sha,REVIEW_WINDOW:JSON.stringify(grant)};
  assert.deepEqual(reviewWindow(ctx),{...grant,sha});
  for(const patch of [{APPROVED_WINDOW_HEAD:sha},{CITEWIRE_REVIEW_HEAD:base},{APPROVED_WINDOW_HEAD:''},{REVIEW_WINDOW:'{}'}])
    assert.equal(reviewWindow({...ctx,...patch}),null);
});
test('reusable job history counts previous writes instead of repeating weekly work',async()=>{
 const item={id:23,head_branch:'main',event:'workflow_dispatch',display_title:'CiteWire daily 2026-12-26',created_at:'2026-12-26T14:30:00Z'};
 for(const name of ['product-review','bound / product-review']){
   const done=await history([item],{id:24},Date.parse('2026-12-27T14:30Z'),async()=>({
     total_count:1,jobs:[{name,steps:[{name:'Store and verify review',conclusion:'success'}]}]}));
   assert.ok(done.includes('daily/2026-12-26'));
 }
});
