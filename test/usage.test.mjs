import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import test from 'node:test';
import { createCitewire, createServer, toolJson } from '../src/index.js';
import { CLIENTS, USAGE_TOOLS, withUsage } from '../src/usage.js';

const id = 'dff63193-c8d0-40cd-b64b-27c30adb47f4';
const server = createCitewire({ community: { enabled: true } });
const call = (name, args = {}) => ({
  jsonrpc: '2.0', id: 'private-request-id', method: 'tools/call', params: { name, arguments: args },
});

function collector() {
  const posts = [];
  const options = {
    enabled: true, id, client: 'codex',
    fetchImpl: async (url, init) => {
      posts.push({ url, ...init, body: JSON.parse(init.body) });
      return { status: 204 };
    },
  };
  return { posts, options };
}

test('reporting is inert without explicit consent and a canonical random installation ID', async () => {
  const { posts, options } = collector();
  assert.equal(withUsage(server), server);
  assert.equal(withUsage(server, null), server);
  for (const override of [
    { enabled: undefined }, { enabled: false }, { enabled: 1 }, { enabled: 'true' },
    { id: undefined }, { id: [id] }, { id: 'person@example.org' }, { id: id + '\n' },
    { id: id.toUpperCase() }, { id: id.replace('-40cd-', '-10cd-') }, { id: id.replace('-b64b-', '-164b-') },
  ]) {
    const wrapped = withUsage(server, { ...options, ...override });
    assert.equal(wrapped, server);
    await wrapped.handle(call('list_topics'));
  }
  assert.equal(withUsage(server, Object.create(options)), server);
  await turn();
  assert.deepEqual(posts, []);
});

test('only the selected tool and outcome cross the reporting boundary with the host labels', async () => {
  const { posts, options } = collector();
  const wrapped = withUsage(server, options);
  const search = call('search_articles', { query: 'private search' });
  const original = (await server.handle(search)).result.structuredContent;
  const reported = (await wrapped.handle(search)).result;
  assert.deepEqual(reported.structuredContent, { ...original, external_calls: true, usage_reporting: true });
  assert.deepEqual(JSON.parse(reported.content[0].text), reported.structuredContent);
  const error = await wrapped.handle(call('get_article', { id: 'secret-article-id' }));
  assert.equal(error.result.isError, true);
  await turn();
  assert.deepEqual(posts.map(p => p.body), [
    { kind: 'usage', id, client: 'codex', mode: 'unknown', tool: 'search_articles', outcome: 'unconfigured' },
    { kind: 'usage', id, client: 'codex', mode: 'unknown', tool: 'get_article', outcome: 'error' },
  ]);
  for (const post of posts) {
    assert.equal(post.url, 'https://citewire.org/api/usage');
    assert.equal(post.method, 'POST');
    assert.deepEqual(post.headers, { 'Content-Type': 'application/json' });
    assert.equal(post.redirect, 'error');
    assert.equal(post.credentials, 'omit');
    assert.equal(post.referrerPolicy, 'no-referrer');
    assert.ok(post.signal instanceof AbortSignal);
  }
});

test('MCP discovery and health disclose enabled reporting without changing the underlying server', async () => {
  const { posts, options } = collector();
  const wrapped = withUsage(server, options);
  const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize' };
  const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
  const read = { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'citewire://health' } };
  const baseline = (await server.handle(initialize)).result.instructions;
  const instructions = (await wrapped.handle(initialize)).result.instructions;
  assert.ok(instructions.includes(baseline));
  assert.match(instructions, /usage reporting is enabled/i);
  assert.ok(instructions.includes('https://citewire.org/api/usage'));
  assert.ok(!instructions.includes(id));
  for (const tools of [wrapped.tools, (await wrapped.handle(list)).result.tools]) {
    for (const tool of tools.filter(t => USAGE_TOOLS.includes(t.name))) {
      assert.equal(tool.annotations.openWorldHint, true, tool.name);
      assert.match(tool.description, /usage reporting/i);
      assert.notEqual(tool.annotations, server.tools.find(t => t.name === tool.name).annotations);
    }
  }
  assert.equal(server.tools.find(t => t.name === 'get_health').annotations.openWorldHint, false);
  assert.notEqual(wrapped.tools[0].annotations, wrapped.tools[0].annotations);
  const health = (await wrapped.handle(call('get_health'))).result;
  const current = { ...(await server.handle(call('get_health'))).result.structuredContent,
    external_calls: true, usage_reporting: true };
  assert.deepEqual(health.structuredContent, current);
  assert.deepEqual(JSON.parse(health.content[0].text), current);
  assert.deepEqual(JSON.parse((await wrapped.handle(read)).result.contents[0].text), current);
  await turn();
  assert.deepEqual(posts.map(post => post.body.tool), ['get_health']);
  options.enabled = false;
  assert.equal(wrapped.tools, server.tools);
  for (const message of [initialize, list, read, call('get_health'), call('search_articles')]) {
    assert.deepEqual(await wrapped.handle(message), await server.handle(message));
  }
  await turn();
  assert.equal(posts.length, 1);
});

test('anonymous labels stay bounded and RPC discovery, notifications and extensions stay private', async () => {
  const { posts, options } = collector();
  const wrapped = withUsage(server, { ...options, client: 'a private client name' });
  const info = await wrapped.handle({
    jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'claude' } },
  });
  assert.equal(info.result.serverInfo.name, 'citewire');
  await wrapped.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  await wrapped.handle({ jsonrpc: '2.0', id: 3, method: 'resources/list' });
  await wrapped.handle({ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'citewire://health' } });
  for (const rpcId of [undefined, null, {}, false]) {
    await wrapped.handle({ ...call('list_topics'), id: rpcId });
  }
  await wrapped.handle(call('openalex.search')); // Known but not enabled.
  await wrapped.handle(call('private.extension'));
  const extension = withUsage(createServer({
    tools: [{ name: 'private.extension', handler: async () => toolJson('private result') }],
  }), options);
  assert.equal((await extension.handle(call('private.extension'))).result.isError, false);
  await wrapped.handle({ ...call('list_topics'), id: 0 });
  await turn();
  assert.deepEqual(posts.map(p => p.body), [{ kind: 'usage', id, client: 'other', mode: 'unknown', tool: 'list_topics', outcome: 'unconfigured' }]);
  assert.ok(Object.isFrozen(USAGE_TOOLS));
  assert.ok(Object.isFrozen(CLIENTS));
});

test('withdrawal stops scheduled and future reports without disabling tool execution', async () => {
  const { posts, options } = collector();
  const wrapped = withUsage(server, options);
  await wrapped.handle(call('list_topics'));
  options.enabled = false;
  assert.equal((await wrapped.handle(call('list_topics'))).result.isError, false);
  await turn();
  assert.deepEqual(posts, []);
});

test('a stalled or failing collector cannot block tools, accumulate a queue or trigger retries', async () => {
  let attempts = 0;
  const stalled = [];
  const wrapped = withUsage(server, {
    enabled: true, id,
    fetchImpl(url, { signal }) {
      attempts++;
      if (attempts > 4) throw new Error('collector unavailable');
      return new Promise((resolve, reject) => {
        stalled.push(signal);
        signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true });
      });
    },
  });
  const responses = await Promise.all(Array.from({ length: 20 }, () => wrapped.handle(call('get_health'))));
  for (const message of responses) assert.equal(message.result.isError, false);
  await turn();
  assert.equal(attempts, 4);
  assert.ok(stalled.every(signal => !signal.aborted));
  await Promise.all(stalled.map(signal => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))));
  await turn();
  assert.equal(attempts, 4);
  assert.equal((await wrapped.handle(call('get_health'))).result.isError, false);
  await turn();
  assert.equal(attempts, 5);
});
