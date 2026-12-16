// Interactive setup is separate from the JSON-RPC transport. Only the final
// confirmation can create a file. The existing init/doctor checks still apply.
import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createCitewire } from './index.js';
import { PROVIDERS } from './providers/index.js';
import {
  clients, createConfigFile, isClientSettings, readSetupConfig, runSetup, safeSnippetPath, validEmail,
} from './setup.js';

const cancel = Symbol('cancel');
const keys = PROVIDERS.map(provider => provider.key);

function choice(value, options) {
  const key = value.trim().toLowerCase();
  if (options.includes(key)) return key;
  if (/^[1-9]\d*$/.test(key)) return options[Number(key) - 1];
}

async function chooseClient(ask, optional) {
  const ids = Object.keys(clients);
  console.log('\nClient snippet');
  ids.forEach((id, index) => console.log('  ' + (index + 1) + '  ' + id.padEnd(8) + clients[id]));
  while (true) {
    const answer = await ask(optional ? 'Client number or key [Enter to skip] > ' : 'Client number or key > ');
    if (!answer && optional) return;
    const client = choice(answer, ids);
    if (client) return client;
    console.log('Choose ' + ids.join(', ') + ' or a number from the list.');
  }
}

async function chooseProviders(ask, config) {
  const providers = config.providers ??= {};
  const current = keys.filter(key => providers[key]?.enabled);
  const allowNone = config.community?.enabled || config.platform;
  const canKeep = current.length || allowNone;
  console.log('\nReview each provider’s terms before enabling it. Type ? for links.');
  PROVIDERS.forEach(({ key, title }, i) => {
    console.log(String(i + 1).padStart(2) + '  ' + key.padEnd(16) + ' ' + title);
  });
  console.log('Currently enabled: ' + (current.join(', ') || 'none'));
  console.log('Enter all providers to keep enabled, e.g. 7,8 or europepmc,dblp.');
  if (allowNone) console.log('Type none to keep only your Community or platform tools.');
  while (true) {
    const answer = await ask(canKeep ? 'Providers [Enter to keep current] > ' : 'Providers > ');
    if (answer === '?') {
      for (const { key, docsUrl } of PROVIDERS) console.log(key.padEnd(17) + docsUrl);
      continue;
    }
    let selected;
    if (!answer && canKeep) selected = current;
    else if (answer === 'none' && allowNone) selected = [];
    else selected = answer.split(',').map(value => choice(value, keys));
    if (selected.includes(undefined)) {
      console.log('Choose valid provider numbers or keys, separated by commas.');
      continue;
    }
    // Only change enablement. Keep disabled providers and their custom settings.
    for (const key of keys) {
      if (providers[key] || selected.includes(key)) {
        providers[key] ??= {};
        providers[key].enabled = selected.includes(key);
      }
    }
    if (providers.crossref?.enabled) {
      const existing = providers.crossref.mailto;
      console.log('Crossref uses your public contact email. It will be stored in the config.');
      while (true) {
        const answer = await ask(validEmail(existing) ? 'Email [Enter to keep current] > ' : 'Email > ');
        if (!answer && validEmail(existing)) break;
        if (validEmail(answer)) {
          providers.crossref.mailto = answer;
          break;
        }
        console.log('Enter a valid public email address.');
      }
    }
    return keys.filter(key => providers[key]?.enabled);
  }
}

function validPath(path) {
  return /\.json$/i.test(path) && !isClientSettings(path) && safeSnippetPath(path);
}

async function customize(ask, source) {
  const existing = lstatSync(source, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) {
    console.error('Choose a regular CiteWire JSON file with --config.');
    return 1;
  }
  const { config, error } = existing ? readSetupConfig(source) : { config: {} };
  if (error) {
    console.error(error);
    return 1;
  }
  if (Object.keys(config).length && !['providers', 'community', 'platform', 'serverInfo', 'instructions']
      .some(key => Object.hasOwn(config, key))) {
    console.error('Unrecognized config. Choose a CiteWire JSON file with --config.');
    return 1;
  }

  const enabled = await chooseProviders(ask, config);
  const tools = createCitewire(config).tools;
  if (!tools.length) {
    console.error('No tools enabled. Choose a provider or configure Community.');
    return 1;
  }
  const client = await chooseClient(ask, true);
  const suggested = existing ? source.replace(/\.json$/i, '.new.json') : source;
  if (existing) console.log('\nSave a copy with your other settings preserved. The original stays unchanged.');
  let path;
  while (true) {
    path = resolve(await ask('Save as [' + suggested + '] > ') || suggested);
    if (!validPath(path)) {
      console.log('Choose a separate .json file without client settings names, variables or control characters.');
    } else if (lstatSync(path, { throwIfNoEntry: false })) {
      console.log('That path already exists. Choose a new filename.');
    } else break;
  }

  console.log('\nReview');
  console.log('  New file   ' + JSON.stringify(path));
  console.log('  Providers  ' + (enabled.join(', ') || 'none'));
  console.log('  Tools      ' + tools.length);
  console.log('  Snippet    ' + (client || 'none'));
  if (!/^y(es)?$/i.test(await ask('Save this configuration? [y/N] > '))) throw cancel;
  const problem = createConfigFile(path, config);
  if (problem) {
    console.error(problem);
    return 1;
  }
  console.log('Created ' + JSON.stringify(path));
  return runSetup({ command: 'doctor', config: path, client });
}

export async function runMenu(opts) {
  const path = resolve(opts.config ?? 'citewire.config.json');
  if (!validPath(path)) {
    console.error('Choose a CiteWire .json path without client settings names, variables or control characters.');
    return 2;
  }
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal, historySize: 0, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  let interrupted = false;
  rl.once('SIGINT', () => {
    interrupted = true;
    rl.close();
  });
  async function ask(prompt) {
    rl.setPrompt(prompt);
    rl.prompt();
    const { value, done } = await lines.next();
    if (!terminal) console.log();
    if (interrupted || done || /^(q|quit|cancel)$/i.test(value.trim())) throw cancel;
    return value.trim();
  }
  try {
    console.log('\nCiteWire setup   |   Offline   |   Usage reporting is off');
    console.log('Config: ' + JSON.stringify(path) + '\n');
    console.log('  1  Customize providers and save a new config');
    console.log('  2  Check config and tools offline');
    console.log('  3  Print a client snippet');
    console.log('  4  Show local research collection commands');
    console.log('  q  Quit at any prompt\n');
    while (true) {
      const action = await ask('Choose 1, 2, 3, 4 or q > ');
      if (action === '4') {
        const { collectionHelp } = await import('./collection-cli.js');
        console.log(collectionHelp);
        return 0;
      }
      if (action === '1') return await customize(ask, path);
      if (action === '2' || action === '3') {
        const client = action === '3' ? await chooseClient(ask, false) : undefined;
        return await runSetup({ command: 'doctor', config: path, client });
      }
    }
  } catch (error) {
    if (error === cancel) {
      console.log('\nCancelled. No files changed.');
      return interrupted ? 130 : 0;
    }
    // Never print a parser exception or arbitrary config contents.
    console.error('Unable to complete setup. Check the file path and run citewire doctor.');
    return 1;
  } finally {
    rl.close();
  }
}
