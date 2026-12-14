import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/citewire.js', import.meta.url));
const filename = 'citewire.config.json';
const ping = '{"jsonrpc":"2.0","method":"ping","id":7}';

function sandbox(t) {
  const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'citewire menu '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = join(cwd, filename);
  function run(lines, args = ['menu'], tty = []) {
    // Exercise the real CLI. Control only the terminal flags and network boundary.
    const preload = [
      'globalThis.fetch = () => { console.error("NETWORK_ATTEMPT"); throw Error(); };',
      ...tty.map(stream => 'process.' + stream + '.isTTY = true;'),
    ].join('\n');
    const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), cli, ...args], {
      cwd, encoding: 'utf8', timeout: 5000, input: lines.map(line => line + '\n').join(''),
      env: { HOME: cwd, CITEWIRE_INSTALL_ID: 'dff63193-c8d0-40cd-b64b-27c30adb47f4' },
    });
    assert.ifError(child.error);
    const output = child.stdout + child.stderr;
    assert.doesNotMatch(output, /NETWORK_ATTEMPT|private marker|\bat file:/);
    return { ...child, output };
  }
  return { cwd, path, run };
}

test('only a bare two-sided terminal opens the menu automatically', t => {
  const { cwd, path, run } = sandbox(t);
  const both = ['stdin', 'stdout'];
  const interactive = run(['q'], [], both);
  assert.equal(interactive.status, 0);
  assert.match(interactive.output, /customize/i);
  assert.doesNotMatch(interactive.output, /jsonrpc/);
  assert.deepEqual(readdirSync(cwd), []);
  writeFileSync(path, '{}');
  for (const tty of [[], ['stdin'], ['stdout'], both]) {
    const result = run([ping], tty === both ? ['--config', filename] : [], tty);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout), { jsonrpc: '2.0', id: 7, result: {} });
  }
  assert.match(run([], ['--help']).stderr, /citewire menu/);
});

test('menu rejects server, setup and probe flags before prompting', t => {
  const { cwd, run } = sandbox(t);
  for (const flags of [['--report-usage'], ['--http'], ['--check-providers'], ['--providers', 'dblp'], ['--client', 'codex']]) {
    const result = run(['1', 'dblp', '', '', 'y'], ['menu', ...flags]);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(readdirSync(cwd), []);
});

test('customize validates choices and saves only reviewed providers at a private, safe path', t => {
  const { cwd, run } = sandbox(t);
  const result = run(['1', '?', '', '__proto__', '7,dblp', 'bad', 'codex', 'mcp.json',
    '${env:NAME}.json', 'papers and news.json', 'yes']);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /https:\/\/dblp.org/);
  assert.match(result.output, /\[mcp_servers\.citewire\]/);
  assert.match(result.output, /dblp.search/);
  assert.match(result.output, /usage reporting is off/i);
  assert.doesNotMatch(result.output, /--report-usage/);
  assert.deepEqual(readdirSync(cwd), ['papers and news.json']);
  const path = join(cwd, 'papers and news.json');
  assert.ok(result.output.includes(JSON.stringify(path)));
  assert.deepEqual(JSON.parse(readFileSync(path)), {
    providers: { europepmc: { enabled: true }, dblp: { enabled: true } },
  });
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0);
});

test('review shows the destination and choices but never saves on quit, EOF, Enter or refusal', t => {
  const { cwd, run } = sandbox(t);
  for (const end of [['q'], [], [''], ['n'], ['yesterday']]) {
    const result = run(['1', 'arxiv', 'cursor', 'draft.json', ...end]);
    assert.equal(result.status, 0);
    assert.match(result.output, /review[\s\S]*draft.json[\s\S]*arxiv[\s\S]*cursor[\s\S]*save/i);
    assert.deepEqual(readdirSync(cwd), []);
  }
});

test('editing a config saves a separate copy with unrelated settings intact and hidden', t => {
  const { cwd, run } = sandbox(t);
  const source = join(cwd, 'source.json');
  const settings = {
    instructions: 'private marker',
    community: { enabled: true },
    providers: { arxiv: { enabled: true, label: 'private marker' }, crossref: { enabled: false, mailto: 'a@example.org' } },
  };
  const original = JSON.stringify(settings);
  writeFileSync(source, original);
  const paths = ['source.json'];
  if (process.platform !== 'win32') {
    symlinkSync(source, join(cwd, 'link.json'));
    paths.push('link.json');
  }
  const result = run(['1', 'crossref', '', 'vscode', ...paths, 'copy.json', 'y'], ['menu', '--config', 'source.json']);
  assert.equal(result.status, 0, result.output);
  assert.equal(readFileSync(source, 'utf8'), original);
  assert.doesNotMatch(result.output, /a@example.org/);
  assert.match(result.output, /crossref.search/);
  assert.match(result.output, /get_health/);
  assert.doesNotMatch(result.output, /arxiv.search/);
  settings.providers.arxiv.enabled = false;
  settings.providers.crossref.enabled = true;
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'copy.json'))), settings);
});

test('Crossref requires a valid public address and excludes it from the review and snippet', t => {
  const { path, run } = sandbox(t);
  const result = run(['1', 'crossref', 'private marker', 'contact@example.org', 'claude', '', 'y']);
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /contact@example.org/);
  assert.equal(JSON.parse(readFileSync(path)).providers.crossref.mailto, 'contact@example.org');
});

test('doctor and snippet are offline, read-only menu actions', t => {
  const { path, cwd, run } = sandbox(t);
  const original = '{"community":{"enabled":true},"instructions":"private marker"}';
  writeFileSync(path, original);
  const doctor = run(['2']);
  assert.equal(doctor.status, 0);
  assert.match(doctor.output, /get_health/);
  assert.match(doctor.output, /offline check complete/i);
  const snippet = run(['3', '2']);
  assert.equal(snippet.status, 0);
  assert.match(snippet.output, /"mcpServers"/);
  assert.match(snippet.output, /"type": "stdio"/);
  assert.ok(snippet.output.includes(JSON.stringify(path)));
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.deepEqual(readdirSync(cwd), [filename]);
});

test('invalid or unrelated existing files cannot be silently edited or copied', t => {
  const { path, cwd, run } = sandbox(t);
  for (const original of ['{"private marker"', '{"providers":{"private marker":{"enabled":true}}}', '{"password":"private marker"}']) {
    writeFileSync(path, original);
    const result = run(['1', 'dblp', '', 'copy.json', 'y']);
    assert.equal(result.status, 1);
    assert.equal(readFileSync(path, 'utf8'), original);
    assert.deepEqual(readdirSync(cwd), [filename]);
  }
});

test('Community configurations can keep zero providers or disable the last one', t => {
  const { path, cwd, run } = sandbox(t);
  const config = { community: { enabled: true }, providers: { arxiv: { enabled: true } } };
  writeFileSync(path, JSON.stringify(config));
  const disabled = run(['1', 'none', '', 'disabled.json', 'y']);
  assert.equal(disabled.status, 0, disabled.output);
  config.providers.arxiv.enabled = false;
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'disabled.json'))), config);
  const kept = run(['1', '', '', '', 'y'], ['menu', '--config', 'disabled.json']);
  assert.equal(kept.status, 0, kept.output);
  assert.match(kept.output, /get_health/);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'disabled.new.json'))), config);
});
