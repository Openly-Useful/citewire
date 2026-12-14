// Separate source-only stdio preview. No implicit settings or reporting.
import {pathToFileURL} from 'node:url';
import {createCitewire,createServer,loadConfig} from '../src/index.js';
import {runStdio} from '../src/transports/stdio.js';
import {verifyTool} from './verify.js';
import {coverageTool} from './coverage.js';

export function createPreview(config={}) {
  const core=createCitewire(config);
  return createServer({
    serverInfo:{name:'citewire',version:'0.4.0-preview.1'},
    instructions:'Unpublished preview. Check source records. Citation matches refer to metadata only. Missing coverage is unknown. Reporting is off.',
    tools:[...core.tools,...[verifyTool(config),coverageTool(config)].filter(Boolean)],
    resources:core.resources,resourceTemplates:core.resourceTemplates
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if (process.argv.length!==4 || process.argv[2]!=='--config') {
    process.stderr.write('Usage: node preview/index.js --config <path>\n');
    process.exitCode=2;
  } else {
    try { runStdio(createPreview(loadConfig(process.argv[3]))); }
    catch { process.stderr.write('Invalid preview configuration. Run citewire doctor to check this file.\n'); process.exitCode=1; }
  }
}
