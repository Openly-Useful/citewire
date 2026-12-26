// Read public GitHub metadata only. This script and its caller are pinned
// independently of the release. The runner cannot change its trust root.
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const repository='Openly-Useful/citewire',id=1335526820;
const revision=s=>typeof s==='string' && /^[0-9a-f]{40}$/.test(s);
const owned=r=>r?.id===id && r.full_name===repository && r.private===false;
function check(ok){if(!ok)throw Error('Unverified release');}

export async function bind(env,read){
  const sha=env.GITHUB_SHA,base=env.CITEWIRE_BINDING_BASE;
  check(env.GITHUB_ACTIONS==='true' && env.RUNNER_ENVIRONMENT==='github-hosted' &&
    env.GITHUB_REPOSITORY===repository && env.GITHUB_REPOSITORY_ID===String(id) &&
    env.GITHUB_REPOSITORY_OWNER_ID==='316745629' && env.GITHUB_REF==='refs/heads/main' &&
    env.GITHUB_REF_PROTECTED==='true' && env.GITHUB_RUN_ATTEMPT==='1' &&
    ['workflow_dispatch','workflow_run'].includes(env.GITHUB_EVENT_NAME) && revision(sha) && revision(base));
  const directory=async ref=>{
    const data=await read('/git/trees/'+ref);
    check(data.truncated===false);
    const rows=data.tree.filter(x=>x.path==='.github');
    check(rows.length===1 && rows[0].type==='tree' && rows[0].mode==='040000' && revision(rows[0].sha));
    return rows[0].sha;
  };
  if(sha!==base){
    const ancestry=await read('/compare/'+base+'...'+sha+'?per_page=1');
    check(ancestry.status==='ahead' && ancestry.merge_base_commit.sha===base);
    check(await directory(base)===await directory(sha));
  }
  const pulls=await read('/commits/'+sha+'/pulls?per_page=100');
  check(Array.isArray(pulls) && pulls.length===1);
  const [pr]=pulls;
  check(pr.state==='closed' && Number.isFinite(Date.parse(pr.merged_at)) && pr.merge_commit_sha===sha &&
    pr.base.ref==='main' && owned(pr.base.repo) && owned(pr.head.repo));
  const data=await read('/actions/workflows/ci.yml/runs?head_sha='+sha+'&branch=main&event=push&per_page=1');
  check(data.total_count===1 && data.workflow_runs.length===1);
  const [ci]=data.workflow_runs;
  check(ci.workflow_id===335304091 && ci.path==='.github/workflows/ci.yml' && ci.event==='push' &&
    ci.head_branch==='main' && ci.head_sha===sha && owned(ci.repository) && ci.status==='completed' &&
    ci.conclusion==='success' && ci.run_attempt===1);
  const head=await read('/branches/main');
  check(head.name==='main' && head.protected===true && head.commit.sha===sha);
  return sha;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try {
    const sha=await bind(process.env,async path=>{
      const res=await fetch('https://api.github.com/repos/'+repository+path,{
        headers:{authorization:'Bearer '+process.env.GH_TOKEN},redirect:'error',signal:AbortSignal.timeout(10000)});
      check(res.ok);
      return res.json();
    });
    appendFileSync(process.env.GITHUB_OUTPUT,'sha='+sha+'\n');
  }catch{
    console.error('Release binding unverified. Check main, merged PR, CI and workflow tree.');
    process.exitCode=1;
  }
}
