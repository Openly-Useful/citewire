import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/citewire.js', import.meta.url));
const config = 'citewire.config.json';
const id = 'dff63193-c8d0-40cd-b64b-27c30adb47f4';

// Exercise the actual executable, config loader and stdio. Replace only the
// outbound network boundary, recording requests in a separate child stream.
function sandbox(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'citewire setup '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, config);
  const write = value => writeFileSync(path, JSON.stringify(value));
  function run(args, { input = '', env = {}, status = 200, script = cli } = {}) {
    const block = 'globalThis.fetch = async (url, opts) => {' +
      'console.error("REQUEST " + JSON.stringify({url,...opts,timeout:opts.signal instanceof AbortSignal}));' +
      'if (!' + status + ') throw new Error("private marker");' +
      'return new Response(null, {status:' + status + ',statusText:"private marker"}); };';
    const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(block), script, ...args],
      { cwd, input, encoding:'utf8', timeout:5000, env: { HOME:cwd, ...env } });
    assert.ifError(child.error);
    const posts = child.stderr.split('\n').filter(s => s.startsWith('REQUEST ')).map(s => JSON.parse(s.slice(8)));
    const stderr = child.stderr.split('\n').filter(s => !s.startsWith('REQUEST ')).join('\n');
    return { code:child.status, stdout:child.stdout, stderr, posts };
  }
  return { cwd, path, write, run };
}

test('init offers provider choices without creating files or activating a default', t => {
  const { cwd, run } = sandbox(t);
  const guide = run(['init']);
  assert.equal(guide.code, 0);
  assert.match(guide.stdout, /--providers/);
  assert.match(guide.stdout, /europepmc/);
  assert.match(guide.stdout, /terms/i);
  assert.deepEqual(guide.posts, []);
  const help = run(['--help']);
  assert.match(help.stderr, /--check-providers/);
  assert.match(help.stderr, /CITEWIRE_USAGE_MODE/);
  assert.equal(run(['init','--providers','dblp','--help']).code, 0);
  assert.deepEqual(readdirSync(cwd), []);
});

test('init creates only the requested providers with private permissions and never replaces a file or link', t => {
  const { cwd, path, run } = sandbox(t);
  const result = run(['init','--providers','europepmc,dblp']);
  assert.equal(result.code, 0);
  assert.deepEqual(result.posts, []);
  assert.deepEqual(readdirSync(cwd), [config]);
  const original = readFileSync(path, 'utf8');
  assert.deepEqual(JSON.parse(original), { providers:{ europepmc:{enabled:true}, dblp:{enabled:true} } });
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0);
  const again = run(['init','--providers','openalex']);
  assert.equal(again.code, 1);
  assert.match(again.stderr, /exists/i);
  if (process.platform !== 'win32') {
    const alias = join(cwd, 'alias.json');
    symlinkSync(path, alias);
    assert.equal(run(['init','--providers','arxiv','--config',alias]).code, 1);
  }
  assert.equal(readFileSync(path, 'utf8'), original);
});

test('ambiguous setup requests and invalid choices fail before creating files or contacting providers', t => {
  const { run, cwd } = sandbox(t);
  for (const args of [
    ['init','--providers','dblp,unknown'], ['init','--providers','__proto__'],
    ['init','--providers','dblp','--client','other'], ['init','--providers','crossref'],
    ['init','--providers','crossref','--mailto','private marker'], ['init','--providers','dblp','--mailto','a@b.org'],
    ['init','--providers','dblp','--providers','arxiv'], ['init','--providers','dblp','--config','--help'],
    ['init','--providers','dblp','--report-usage'], ['init','--providers','dblp','--check-providers'],
    ['init','--providers','dblp','--config','$' + '{env:NAME}.json','--client','cursor'],
    ['init','--providers','dblp','--config','mcp.json'],
    ['init','--providers','dblp','--config','config.toml'],
    ['init','--providers','dblp','--config','claude_desktop_config.json'],
    ['doctor','--http'], ['doctor','--providers','dblp'], ['doctor','--report-usage'], ['--check-providers'],
  ]) {
    const result = run(args);
    assert.equal(result.code, 2, args.join(' '));
    assert.deepEqual(result.posts, []);
    assert.doesNotMatch(result.stderr, /private marker|unknown argument: (?:init|doctor)/);
  }
  assert.deepEqual(readdirSync(cwd), []);
});

test('Crossref needs explicit contact information, stored privately and excluded from setup output', t => {
  const { run, path } = sandbox(t);
  const result = run(['init','--providers','crossref','--mailto','person@example.org','--client','claude']);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(readFileSync(path)), {providers:{crossref:{enabled:true,mailto:'person@example.org'}}});
  assert.doesNotMatch(result.stderr + result.stdout, /person@example.org/);
  assert.deepEqual(result.posts, []);
});

test('all client snippets use escaped absolute stdio arguments and launch without reporting', t => {
  const { run, cwd } = sandbox(t);
  const name = process.platform === 'win32' ? 'papers and news.json' : 'papers "and" \\ news.json';
  for (const client of ['claude','cursor','vscode','codex']) {
    const setup = client === 'claude' ? ['init','--providers','dblp'] : ['doctor'];
    const result = run([...setup,'--config',name,'--client',client]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.posts, []);
    let command, args;
    if (client === 'codex') {
      const lines = result.stdout.trim().split('\n');
      assert.equal(lines[0], '[mcp_servers.citewire]');
      command = JSON.parse(lines[1].match(/^command\s*=\s*(.+)$/)[1]);
      args = JSON.parse(lines[2].match(/^args\s*=\s*(.+)$/)[1]);
    } else {
      const server = JSON.parse(result.stdout).mcpServers.citewire;
      ({ command, args } = server);
      if (client !== 'claude') assert.equal(server.type, 'stdio');
      if (client === 'vscode') assert.ok(server.tools.includes('dblp.search'));
    }
    assert.equal(command, process.execPath);
    assert.deepEqual(args, [cli, '--config', join(cwd, name)]);
    const input = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}) + '\n';
    const start = run(args.slice(1), {input,script:args[0]});
    assert.equal(start.code, 0);
    assert.ok(JSON.parse(start.stdout).result.tools.some(tool => tool.name === 'dblp.search'));
    assert.deepEqual(start.posts, []);
  }
  assert.deepEqual(readdirSync(cwd), [name]);
});

test('doctor distinguishes missing, invalid, unknown provider, invalid contact and zero-tool configs privately', t => {
  const { cwd, run, path, write } = sandbox(t);
  function fails(pattern) {
    const result = run(['doctor','--check-providers']);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, pattern);
    assert.doesNotMatch(result.stderr, /private marker|\bat file:/);
    assert.deepEqual(result.posts, []);
  }
  fails(/init/);
  assert.deepEqual(readdirSync(cwd), []);
  writeFileSync(path, '{"private marker"');
  fails(/JSON/);
  write({ providers:{ dblp:{ enabled:'private marker' } } });
  fails(/invalid/i);
  write({ providers:{ dblp:{ enabled:true }, 'private marker':{ enabled:true } } });
  fails(/unknown provider/i);
  write({ providers:{ crossref:{enabled:true} } });
  fails(/mailto/);
  write({ providers:{ arxiv:{ enabled:false } } });
  fails(/no tools/i);
});

test('doctor lists actual tools offline and limits explicit checks to fixed endpoints of enabled providers', t => {
  const { run, write } = sandbox(t);
  write({ providers:{europepmc:{enabled:true,url:'https://untrusted.invalid'}, dblp:{enabled:true},
    arxiv:{enabled:false}}, platform:{name:'private marker',siteUrl:'https://site.invalid',apiBase:'https://api.invalid'} });
  const local = run(['doctor']);
  assert.equal(local.code, 0, local.stderr);
  assert.match(local.stdout, /dblp.search/);
  assert.match(local.stdout, /news.about/);
  assert.doesNotMatch(local.stdout, /private marker|arxiv.search/);
  assert.deepEqual(local.posts, []);
  const online = run(['doctor','--check-providers']);
  assert.equal(online.code, 0, online.stderr);
  assert.deepEqual(online.posts.map(p => p.url).sort(), [
    'https://dblp.org/search/publ/api', 'https://www.ebi.ac.uk/europepmc/webservices/rest/search',
  ]);
  for (const p of online.posts) {
    assert.equal(p.method, 'HEAD');
    assert.equal(p.redirect, 'error');
    assert.equal(p.credentials, 'omit');
    assert.equal(p.timeout, true);
    assert.equal(p.body, undefined);
  }
  assert.match(online.stdout,/europepmc.*200/);
  assert.match(online.stdout,/dblp.*200/);
});

test('doctor reports a skipped connectivity check clearly for local-only setups', t => {
  const { run, write } = sandbox(t);
  write({community:{enabled:true}});
  const local = run(['doctor','--check-providers']);
  assert.equal(local.code, 0);
  assert.match(local.stdout, /get_health/);
  assert.match(local.stdout, /no enabled providers|skipped/i);
  assert.deepEqual(local.posts, []);
});

test('CLI startup errors direct the operator to doctor without printing malformed config contents', t => {
  const { run, path } = sandbox(t);
  writeFileSync(path, 'private marker');
  const result = run(['--config',path]);
  assert.equal(result.code, 1);
  assert.doesNotMatch(result.stderr, /private marker/);
  assert.match(result.stderr, /doctor/);
});

test('provider diagnostic distinguishes rejected HEAD from outage and limits error disclosure', t => {
  const { run, write } = sandbox(t);
  write({ providers:{ arxiv:{ enabled:true } } });
  for (const [status,code,expected] of [[405,0,/405/],[429,1,/429/],[503,1,/503/],[0,1,/network/i]]) {
    const result = run(['doctor','--check-providers'], {status});
    assert.equal(result.code, code, result.stderr);
    assert.equal(result.posts.length, 1);
    assert.match(result.stdout + result.stderr, expected);
    assert.doesNotMatch(result.stdout + result.stderr, /private marker/);
  }
});

test('usage mode is sent only when the host opts into reporting and invalid input stays private', t => {
  const { run, write } = sandbox(t);
  write({community:{enabled:true}});
  const input = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_health'}}) + '\n';
  const env = { CITEWIRE_INSTALL_ID:id, CITEWIRE_USAGE_MODE:'private marker' };
  const ordinary = run([], { env, input });
  assert.equal(ordinary.code, 0);
  assert.deepEqual(ordinary.posts, []);
  const bad = run(['--report-usage'], { env, input });
  assert.equal(bad.code, 2);
  assert.match(bad.stderr,/CITEWIRE_USAGE_MODE/);
  assert.doesNotMatch(bad.stderr,/private marker/);
  assert.deepEqual(bad.posts, []);
  for (const mode of ['interactive','automated','mixed']) {
    const opted = run(['--report-usage'], { env:{ ...env,CITEWIRE_USAGE_MODE:mode }, input });
    assert.equal(opted.code,0);
    assert.equal(opted.posts.length, 1);
    assert.equal(JSON.parse(opted.posts[0].body).mode, mode);
  }
});
