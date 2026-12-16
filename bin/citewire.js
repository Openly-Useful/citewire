#!/usr/bin/env node
// citewire CLI — guides setup, checks configs or runs an MCP server.
//
//   citewire [--config <path>] [--http [port]] [--report-usage]
//
// A bare interactive invocation opens setup. stdio is the default transport (Claude Desktop/Code launch it this way).
// --http starts a local HTTP server, optionally on a given port.

import { existsSync } from 'node:fs';
import { createCitewire, loadConfig } from '../src/index.js';
import { isUsageId, USAGE_MODES } from '../src/usage.js';
import { runSetup } from '../src/setup.js';
import { runStdio } from '../src/transports/stdio.js';
import { runHttp } from '../src/transports/http.js';

const USAGE = `citewire — MCP server for free news sources and free article APIs

Usage:
  citewire          Open the setup menu in a terminal. Piped input or output uses MCP stdio.
  citewire menu [--config <path>]
  citewire collection --help   Manage local research collections
  citewire init [--providers <keys>] [--config <path>] [--client <id>] [--mailto <email>]
  citewire doctor [--config <path>] [--client <id>] [--check-providers]
  citewire [--config <path>] [--http [port]] [--report-usage]

Setup:
  menu              Customize providers, check a config offline or print a client snippet.
                    Review before saving. Changes to an existing config go into a new file.
  init              List providers and setup steps. No files are created until you select providers.
  --providers       Comma-separated provider keys, e.g. europepmc,dblp. Review terms before enabling.
                    Create a new CiteWire JSON file. Existing files are never overwritten.
  --mailto          Your public contact email. Required only for Crossref and stored in your config.
  --client          Print a snippet for claude (Claude Desktop), cursor, vscode (Copilot) or codex.
                    No client settings are changed. Use doctor to regenerate a snippet.
  doctor            Check config and tool discovery offline. Usage reporting is off during setup.
  --check-providers Send one HTTPS HEAD request per enabled provider. No searches or credentials.

Options:
  --config <path>   Path to a config JSON file (default: ./citewire.config.json if present)
  --http [port]     Serve over HTTP instead of stdio (default port 8722)
  --report-usage    Opt in to usage reports to https://citewire.org/api/usage.
                    Requires CITEWIRE_INSTALL_ID (random UUIDv4).
                    Sends installation ID, client category, usage mode, tool and outcome.
                    Optional CITEWIRE_USAGE_MODE values are interactive, automated or mixed.
                    Omit this flag to disable. No searches or results are sent.
  --help, -h        Show this help
`;

function parseArgs(argv) {
  if (!argv.length && process.stdin.isTTY && process.stdout.isTTY) return { command: 'menu' };
  const command = ['init', 'doctor', 'menu'].includes(argv[0]) ? argv.shift() : 'serve';
  const opts = { command };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--config' || (['init', 'doctor'].includes(command) && arg === '--client') ||
        (command === 'init' && (arg === '--providers' || arg === '--mailto'))) {
      const name = arg.slice(2);
      if (Object.hasOwn(opts, name)) throw new Error(`Specify ${arg} only once.`);
      const value = argv[++i];
      if (!value?.trim() || value.startsWith('-')) throw new Error(`${arg} requires a value.`);
      opts[name] = value;
    } else if (command === 'doctor' && arg === '--check-providers') {
      opts.checkProviders = true;
    } else if (command === 'serve' && arg === '--report-usage') {
      opts.reportUsage = true;
    } else if (command === 'serve' && arg === '--http') {
      opts.http = true;
      // An optional numeric port may follow --http.
      const next = argv[i + 1];
      if (next !== undefined && /^\d+$/.test(next)) {
        opts.port = Number(next);
        i++;
      }
    } else {
      throw new Error(`Unsupported argument for ${command}. See the options below.`);
    }
  }
  return opts;
}

async function main() {
  if (process.argv[2] === 'collection') {
    const { runCollection } = await import('../src/collection-cli.js');
    process.exitCode = await runCollection(process.argv.slice(3));
    return;
  }
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`citewire: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }

  if (opts.help) {
    process.stderr.write(USAGE);
    return;
  }

  if (opts.command === 'menu') {
    const { runMenu } = await import('../src/menu.js');
    process.exitCode = await runMenu(opts);
    return;
  }

  if (opts.command !== 'serve') {
    process.exitCode = await runSetup(opts);
    return;
  }

  // Resolve config: explicit --config, else the conventional file if it exists,
  // else an empty config.
  let config = {};
  const path = opts.config || (existsSync('./citewire.config.json') ? './citewire.config.json' : null);
  if (path) {
    try {
      config = await loadConfig(path);
    } catch {
      // JSON parser errors may include the original text, including credentials.
      process.stderr.write('citewire: Cannot load config. Run citewire doctor with the same --config path.\n');
      process.exitCode = 1;
      return;
    }
  }

  let usage;
  if (opts.reportUsage === true) {
    if (!isUsageId(process.env.CITEWIRE_INSTALL_ID)) {
      process.stderr.write('citewire: --report-usage requires a random UUIDv4 in CITEWIRE_INSTALL_ID.\n');
      process.exit(2);
    }
    const mode = process.env.CITEWIRE_USAGE_MODE;
    if (mode !== undefined && (!USAGE_MODES.includes(mode) || mode === 'unknown')) {
      process.stderr.write('citewire: CITEWIRE_USAGE_MODE must be interactive, automated or mixed. Omit it if unknown.\n');
      process.exitCode = 2;
      return;
    }
    usage = { enabled: true, id: process.env.CITEWIRE_INSTALL_ID, client: process.env.CITEWIRE_CLIENT, mode };
  }
  const server = createCitewire(config, { usage });

  if (opts.http) {
    await runHttp(server, opts.port !== undefined ? { port: opts.port } : {});
  } else {
    runStdio(server);
  }
}

main().catch((err) => {
  process.stderr.write(`citewire: ${err && err.stack ? err.stack : err}\n`);
  process.exit(1);
});
