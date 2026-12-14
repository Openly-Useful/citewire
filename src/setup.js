// Local setup never starts a transport, edits a client's settings or enables reporting.
import { statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCitewire, loadConfig } from './index.js';
import { PROVIDERS } from './providers/index.js';
import { scheduleArxivRequest } from './providers/arxiv-limiter.js';
import { scheduleDblpRequest } from './providers/dblp-limiter.js';
import { citewireUserAgent } from './providers/util.js';

export const clients = {
  claude: 'Claude Desktop (claude_desktop_config.json)',
  cursor: 'Cursor (.cursor/mcp.json)',
  vscode: 'VS Code Copilot (mcp-config.json or workspace .mcp.json)',
  codex: 'Codex (config.toml)',
};
const settings = ['claude_desktop_config.json', 'mcp.json', '.mcp.json', 'mcp-config.json', 'config.toml'];
const keys = PROVIDERS.map(provider => provider.key);
const executable = fileURLToPath(new URL('../bin/citewire.js', import.meta.url));

// Do not use platform URLs, configuration fields, secrets or user queries for probes.
const endpoints = Object.freeze({
  'gdelt-doc': 'https://api.gdeltproject.org/api/v2/doc/doc',
  'gdelt-context': 'https://api.gdeltproject.org/api/v2/context/context',
  arxiv: 'https://export.arxiv.org/api/query',
  openalex: 'https://api.openalex.org/works',
  crossref: 'https://api.crossref.org/works',
  semanticscholar: 'https://api.semanticscholar.org/graph/v1/paper/search',
  europepmc: 'https://www.ebi.ac.uk/europepmc/webservices/rest/search',
  dblp: 'https://dblp.org/search/publ/api',
  hackernews: 'https://hacker-news.firebaseio.com/v0/topstories.json',
  devto: 'https://dev.to/api/articles',
});

function guide() {
  console.log('1. Review the terms of the providers you want to use.');
  for (const provider of PROVIDERS) {
    console.log('   ' + provider.key.padEnd(17) + provider.title + '\n                    ' + provider.docsUrl);
  }
  console.log('\n2. Choose providers and a client. This example enables Europe PMC and dblp.');
  console.log('   citewire init --providers europepmc,dblp --client claude');
  console.log('   Clients: ' + Object.keys(clients).join(', ') + '. Crossref also needs --mailto EMAIL.');
  console.log('3. Run citewire doctor, then merge the snippet into your client settings and restart the client.');
  console.log('No files created. No providers enabled. Usage reporting is off.');
}

function snippet(client, path, tools) {
  const command = process.execPath;
  const args = [executable, '--config', path];
  if (client === 'codex') {
    // JSON quoting also escapes TOML basic strings, including Windows backslashes.
    return '[mcp_servers.citewire]\ncommand = ' + JSON.stringify(command) + '\nargs = ' + JSON.stringify(args);
  }
  const server = { command, args };
  if (client !== 'claude') server.type = 'stdio';
  if (client === 'vscode') server.tools = tools;
  return JSON.stringify({ mcpServers: { citewire: server } }, null, 2);
}

async function probe(key) {
  if (!Object.hasOwn(endpoints, key)) return { ok: false, message: 'No diagnostic endpoint is available.' };
  async function request() {
    const response = await fetch(endpoints[key], {
      method: 'HEAD', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'User-Agent': citewireUserAgent() }, signal: AbortSignal.timeout(3500),
    });
    await response.body?.cancel();
    const status = response.status;
    if (response.ok) return { ok: true, message: 'HTTP ' + status + ' reachable' };
    // Several search APIs require GET or a query. An explicit rejection of an
    // empty HEAD is sufficient to confirm connectivity, never search health.
    if ([400, 405, 422].includes(status)) return { ok: true, message: 'HTTP ' + status + ' reachable, probe rejected' };
    const hint = status === 429 ? 'Respect the provider rate limit and try later.' : 'Check provider availability and access.';
    return { ok: false, message: 'HTTP ' + status + '. ' + hint };
  }
  try {
    if (key === 'arxiv') return await scheduleArxivRequest(request);
    if (key === 'dblp') return await scheduleDblpRequest(request);
    return await request();
  } catch {
    return { ok: false, message: 'Check network access. The probe failed, timed out or encountered a redirect.' };
  }
}

export function validEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function fail(message, code = 1) {
  console.error('citewire: ' + message);
  return code;
}

export function isClientSettings(path) {
  return settings.includes(basename(path).toLowerCase());
}

export function safeSnippetPath(path) {
  return ![path, executable, process.execPath].some(value => /\$\{|[\x00-\x1f\x7f]/.test(value));
}

export function readSetupConfig(path) {
  try {
    if (!statSync(path).isFile()) return { error: 'Choose a regular JSON file with --config.' };
  } catch {
    return { error: 'Cannot find or access the config. Check --config or run citewire init to create one.' };
  }
  let config;
  try {
    config = loadConfig(path);
  } catch {
    return { error: 'Invalid or unreadable config. Check JSON syntax and that each provider has a boolean enabled field.' };
  }
  if (Object.keys(config.providers ?? {}).some(key => !keys.includes(key))) {
    return { error: 'Unknown provider in config. Match provider keys to ' + keys.join(', ') + '.' };
  }
  return { config };
}

export function createConfigFile(path, config) {
  try {
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code === 'EEXIST') return 'Config already exists. Use citewire doctor or select another --config path.';
    return 'Cannot create config. Choose a writable directory and a new filename with --config.';
  }
}

export async function runSetup(opts) {
  const init = opts.command === 'init';
  const path = resolve(opts.config ?? 'citewire.config.json');
  if (opts.client && !Object.hasOwn(clients, opts.client)) {
    return fail('Choose --client ' + Object.keys(clients).join(', ') + '.', 2);
  }
  // Some clients resolve variable references even inside quoted JSON strings.
  if (opts.client && !safeSnippetPath(path)) {
    return fail('Choose paths without variable references or control characters for client snippets.', 2);
  }

  let config;
  if (init) {
    if (!opts.providers && !opts.mailto) {
      guide();
      return 0;
    }
    const selected = opts.providers?.split(',').map(key => key.trim()) ?? [];
    if (selected.some(key => !keys.includes(key))) {
      return fail('Unknown provider. Choose --providers from ' + keys.join(', ') + '.', 2);
    }
    if (selected.includes('crossref') ? !validEmail(opts.mailto) : opts.mailto !== undefined) {
      return fail('Supply --mailto with a valid contact email only when enabling Crossref.', 2);
    }
    if (isClientSettings(path)) {
      return fail('Choose a new CiteWire configuration file, separate from your client settings.', 2);
    }
    config = { providers: Object.fromEntries(selected.map(key => [key, { enabled: true }])) };
    if (opts.mailto) config.providers.crossref.mailto = opts.mailto;
  } else {
    const loaded = readSetupConfig(path);
    if (loaded.error) return fail(loaded.error);
    config = loaded.config;
    const crossref = config.providers?.crossref;
    if (crossref?.enabled && !validEmail(crossref.mailto)) {
      return fail('Set providers.crossref.mailto to a valid contact email or disable Crossref.');
    }
  }

  let tools;
  try {
    tools = createCitewire(config).tools.map(tool => tool.name);
  } catch {
    return fail('Cannot build the tool list. Check configuration and provider settings.');
  }
  if (!tools.length) return fail('No tools enabled. Review provider terms and enable a provider or configure Community.');
  const enabled = keys.filter(key => config.providers?.[key]?.enabled);
  const report = opts.client ? console.error : console.log;
  if (init) {
    const error = createConfigFile(path, config);
    if (error) return fail(error);
    report('Created ' + JSON.stringify(path) + '. Run citewire doctor with the same config to check it.');
  }
  report('Node ' + process.version + '. Usage reporting is off during setup.');
  report('Enabled providers: ' + (enabled.join(', ') || 'none'));
  report('Available tools (' + tools.length + '): ' + tools.join(', '));
  if (opts.checkProviders && !enabled.length) {
    report('Connectivity check skipped. There are no enabled providers.');
  } else if (opts.checkProviders) {
    report('Checking connectivity only. This does not verify search results, terms or platform access.');
    let ok = true;
    for (const key of enabled) {
      const status = await probe(key);
      report(key + ': ' + status.message);
      if (!status.ok) ok = false;
    }
    if (!ok) return 1;
  } else if (!init) {
    report('Offline check complete. Add --check-providers to test provider connectivity.');
  }
  if (opts.client) {
    report('Merge this entry into ' + clients[opts.client] + ' and restart the client. Keep this Node and CiteWire installation available.');
    console.log(snippet(opts.client, path, tools));
  } else {
    report('Add --client to citewire doctor to print a setup snippet for ' + Object.keys(clients).join(', ') + '.');
  }
  return 0;
}
