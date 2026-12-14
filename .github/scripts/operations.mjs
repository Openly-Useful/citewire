// Read-only public observations. No dashboard, user reports or model credentials.
import { pathToFileURL } from 'node:url';
const repository = 'Openly-Useful/citewire';
const identity = 'io.github.' + repository;
const api = 'https://api.github.com/repos/' + repository;
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function cycle(now) {
  const local = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short', day: 'numeric'
  }).formatToParts(now);
  const field = name => local.find(part => part.type === name).value;
  if (field('weekday') !== 'Tue') return ['daily'];
  return Number(field('day')) <= 7 ? ['daily','weekly','monthly'] : ['daily','weekly'];
}

function versionOf(release) {
  if (typeof release?.tag_name !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)
      || release.prerelease !== false || release.draft !== false) throw Error('release');
  return release.tag_name.slice(1);
}

export function evaluate({repo,release,npm,mcp,commit,main,ci,issues,pulls}) {
  if (repo?.id !== 1335526820 || repo.full_name !== repository || repo.private !== false
      || repo.default_branch !== 'main') throw Error('repository');
  const version = versionOf(release);
  if (!sha(commit) || npm?.gitHead !== commit || npm.name !== 'citewire' ||
      npm.version !== version || npm.mcpName !== identity) throw Error('npm');
  const meta = mcp?._meta?.['io.modelcontextprotocol.registry/official'];
  if (meta?.status !== 'active' || meta.isLatest !== true || mcp.server?.name !== identity ||
      mcp.server.version !== version || !mcp.server.packages?.some(p =>
        p.registryType === 'npm' && p.identifier === 'citewire' &&
        p.version === version && p.transport?.type === 'stdio')) throw Error('registry');
  if (!sha(main) || ci?.head_sha !== main || ci.conclusion !== 'success') throw Error('CI');
  if (!Array.isArray(issues) || !Array.isArray(pulls)) throw Error('triage');
  return {version,issues:issues.filter(row => !row.pull_request).length,pulls:pulls.length,
    truncated:issues.length === 100 || pulls.length === 100};
}

export async function observe(token) {
  const read = async (url,headers={}) => {
    const r = await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
    if (!r.ok) throw Error('read');
    return r.json();
  };
  const gh = suffix => read(api + suffix,token ? {authorization:'Bearer ' + token} : {});
  const [repo,release,npm,mcp,head,runs,issues,pulls] = await Promise.all([
    gh(''),gh('/releases/latest'),read('https://registry.npmjs.org/citewire/latest'),
    read('https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Openly-Useful%2Fcitewire/versions/latest'),
    gh('/commits/main'),gh('/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=1'),
    gh('/issues?state=open&per_page=100'),gh('/pulls?state=open&per_page=100')
  ]);
  const ref = (await gh('/git/ref/tags/v' + versionOf(release))).object;
  if (!sha(ref.sha)) throw Error('ref');
  const target = ref.type === 'tag' ? (await gh('/git/tags/' + ref.sha)).object : ref;
  if (target.type !== 'commit') throw Error('target');
  return evaluate({repo,release,npm,mcp,commit:target.sha,main:head.sha,
    ci:runs.workflow_runs[0],issues,pulls});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await observe(process.env.GH_TOKEN);
    console.log(JSON.stringify({at:new Date().toISOString(),checks:cycle(new Date()),...result}));
  } catch (error) {
    const reason = ['release','repository','npm','registry','CI','triage','ref','target'].includes(error.message)
      ? error.message : 'source unavailable';
    console.error('Public checks incomplete: ' + reason);
    process.exitCode = 1;
  }
}
