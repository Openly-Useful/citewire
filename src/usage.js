// Protocol-visible names only. No extension or upstream values become report fields.
export const USAGE_MODES = Object.freeze(['interactive','automated','mixed','unknown']);
export const CLIENTS = Object.freeze(['claude', 'cursor', 'codex', 'vscode', 'custom', 'other']);
export const USAGE_TOOLS = Object.freeze([
  'gdelt.search', 'gdelt.context', 'arxiv.search', 'openalex.search', 'crossref.search',
  'semanticscholar.search', 'europepmc.search', 'dblp.search', 'hackernews.top',
  'hackernews.item', 'devto.search', 'news.list', 'news.get', 'news.topics', 'news.about',
  'search_articles', 'get_article', 'list_topics', 'list_sources', 'evaluate_rights',
  'explain_inclusion', 'get_health', 'citewire.search', 'citewire.export',
]);

export const SEARCH_TOOLS = Object.freeze(USAGE_TOOLS.filter(name =>
  name.endsWith('.search') || ['search_articles','gdelt.context','news.list'].includes(name)));

function outcomeFor(tool, result) {
  if (result.isError) return 'error';
  const payload = result.structuredContent;
  if (['search_articles','list_topics'].includes(tool) && payload?.catalog_configured === false) {
    return 'unconfigured';
  }
  if (SEARCH_TOOLS.includes(tool)) {
    const rows = tool === 'search_articles' ? payload?.articles : payload?.items;
    if (!Array.isArray(rows)) return 'error';
    if (!rows.length) return 'empty';
    if (!rows.some(row => typeof row?.title === 'string' && row.title.trim())) return 'error';
  }
  return 'success';
}

export function isUsageId(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

const ENDPOINT = 'https://citewire.org/api/usage';
const DISCLOSURE = 'Optional usage reporting is enabled. After a built-in tool call, CiteWire may send ' +
  'a random installation ID, client category, usage mode, tool name and outcome to ' + ENDPOINT +
  '. Reports exclude arguments and results. The collector keeps events for 90 days.';

// Each call can append a reporting event. Keep the original frozen descriptors
// untouched so a second server or a subsequent opt-out retains local defaults.
function describeTool(tool) {
  if (!USAGE_TOOLS.includes(tool.name)) return tool;
  let description = tool.description;
  if (tool.name === 'search_articles') description = 'Search the local article catalog if configured.';
  if (tool.name === 'get_health') description = 'Read non-sensitive local policy and reporting status.';
  return {
    ...tool,
    description: description + ' Optional usage reporting is enabled for this tool.',
    annotations: { ...tool.annotations, openWorldHint: true, readOnlyHint: false, idempotentHint: false },
  };
}

function reportingStatus(payload) {
  return { ...payload, external_calls: true, usage_reporting: true };
}

function disclose(message, result) {
  if (message.method === 'initialize') {
    return { ...result, instructions: [result.instructions, DISCLOSURE].filter(Boolean).join(' ') };
  }
  if (message.method === 'tools/list') return { ...result, tools: result.tools.map(describeTool) };
  if (message.method === 'tools/call' && ['get_health', 'search_articles'].includes(message.params?.name) &&
      result.structuredContent?.external_calls === false) {
    const structuredContent = reportingStatus(result.structuredContent);
    return { ...result, structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
  }
  if (message.method === 'resources/read' && message.params?.uri === 'citewire://health') {
    // The resource describes the same server posture, but reading it never sends a report.
    const [health] = result.contents;
    const status = reportingStatus(JSON.parse(health.text));
    return { ...result, contents: [{ ...health, text: JSON.stringify(status, null, 2) + '\n' }] };
  }
  return result;
}

// Only trusted host options can opt in. Never infer consent or client identity
// from a project config, initialize message, request headers, or tool arguments.
export function withUsage(server, options) {
  if (!options || !Object.hasOwn(options, 'id')) return server;
  const { id } = options;
  const optedIn = () => Object.hasOwn(options, 'enabled') && options.enabled === true &&
    Object.hasOwn(options, 'id') && options.id === id;
  if (!isUsageId(id) || !optedIn()) return server;

  const label = Object.hasOwn(options, 'client') ? options.client : undefined;
  const client = CLIENTS.includes(label) ? label : 'other';
  const mode = Object.hasOwn(options, 'mode') && USAGE_MODES.includes(options.mode) ? options.mode : 'unknown';
  const send = Object.hasOwn(options, 'fetchImpl') ? options.fetchImpl : globalThis.fetch;
  let pending = 0;

  // No stored queue or retries. Keep the deadline and immediate referenced so
  // a normal stdio EOF allows the last report to finish, bounded by the timeout.
  function schedule(tool, outcome) {
    if (pending >= 4 || !optedIn()) return;
    pending++;
    setImmediate(async () => {
      let timer;
      try {
        if (!optedIn()) return;
        const controller = new AbortController();
        timer = setTimeout(() => controller.abort(), 1500);
        const response = await send(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: 'usage', id, client, mode, tool, outcome }),
          signal: controller.signal,
          credentials: 'omit',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
        });
        await response.body?.cancel();
      } catch {
        // Always best effort. No collector error or response goes to MCP or logs.
      } finally {
        clearTimeout(timer);
        pending--;
      }
    });
  }

  return {
    ...server,
    get tools() {
      return optedIn() ? server.tools?.map(describeTool) : server.tools;
    },
    async handle(message) {
      const tool = message?.params?.name;
      const eligible = message?.method === 'tools/call' &&
        (typeof message.id === 'string' || Number.isSafeInteger(message.id)) &&
        USAGE_TOOLS.includes(tool) && optedIn();
      const response = await server.handle(message);
      if (!response?.result || response.error || !optedIn()) return response;
      if (eligible) schedule(tool, outcomeFor(tool, response.result));
      return { ...response, result: disclose(message, response.result) };
    },
  };
}
