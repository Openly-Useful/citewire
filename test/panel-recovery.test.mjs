import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const panel = readFileSync(new URL('../apps/insights/public/panel.html', import.meta.url), 'utf8');

test('first search guidance names the example, search and export controls in order', () => {
  const intro = panel.match(/<div class="cw-intro">([\s\S]*?)<\/div>/)[1];
  assert.match(intro, /Energy storage.*Search.*BibTeX.*Copy all citations/s);
  assert.match(panel, /id="cw-search-status" role="status"/);
});

class Element {
  children = [];
  listeners = {};
  value = '';
  set textContent(text) { this.children = []; this.text = text; }
  get textContent() { return (this.text || '') + this.children.map(c => c.textContent ?? c).join(''); }
  get childElementCount() { return this.children.length; }
  get length() { return this.children.length; }
  replaceChildren() { this.children = []; }
  append(...items) { this.children.push(...items); }
  add(option) { this.append(option); this.value ||= option.value; }
  addEventListener(event, callback) { this.listeners[event] = callback; }
  querySelectorAll() { return []; }
  setAttribute() {}
}

test('failed search removes stale citations, offers local setup and waits for an explicit retry', async t => {
  const nodes = new Map();
  const byId = key => nodes.get('cw-' + key);
  const document = Object.assign(new Element(), {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, new Element());
      return nodes.get(id);
    },
    createElement: () => new Element(),
    querySelector: () => null,
  });
  const provider = 'europepmc';
  const paper = {title:'Example paper', url:'https://doi.org/10.1234/test', year:'2020'};
  const replies = [
    Response.json({provider, items:[paper]}),
    new Response(null, {status:502}),
    Response.json({provider, items:[]}),
    new Response(null, {status:429, headers:{'Retry-After':'27'}}),
    Response.json({provider, items:[paper]}),
  ];
  const calls = [];
  const fetch = async (url, init) => {
    if (url === '/api/providers') return Response.json({providers:[provider]});
    calls.push([url, JSON.parse(init.body)]);
    return replies.shift();
  };
  let copied;
  const navigator = {clipboard:{writeText: async text => { copied = text; }}};
  const window = Object.assign(new Element(), {document, navigator, fetch, localStorage:{getItem:()=>null}});
  class Option { constructor(label, value) { this.value = value; } }
  for (const [key, value] of Object.entries({document, window, navigator, Option, fetch})) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable:true});
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  await import('../apps/insights/public/panel.js');
  await new Promise(resolve => setImmediate(resolve));
  const submit = () => byId('search').listeners.submit({preventDefault() {}});
  const status = byId('search-status');
  byId('query').value = 'Energy storage';
  byId('format').value = 'markdown';
  await submit();
  assert.equal(byId('results').children[0].children[0].href, paper.url);
  byId('format').value = 'bibtex';
  byId('format').listeners.change();
  await byId('copy-citations').listeners.click();
  assert.match(copied, /10\.1234\/test/);

  byId('query').value = 'Battery storage';
  await submit();
  assert.equal(byId('query').value, 'Battery storage');
  assert.equal(byId('provider').value, provider);
  assert.equal(byId('controls').disabled, false);
  assert.equal(byId('results').childElementCount, 0);
  assert.equal(byId('citations').hidden, true);
  assert.equal(byId('citation-text').value, '');
  assert.equal(byId('copy-citations').disabled, true);
  assert.match(status.textContent, /Europe PMC.*unavailable.*Search.*local/i);
  assert.equal(status.children[0].href, '#start');
  assert.equal(calls.length, 2);

  await submit();
  assert.match(status.textContent, /No linked results/);
  assert.doesNotMatch(status.textContent, /different source|unavailable/);
  assert.equal(status.childElementCount, 0);
  await submit();
  assert.match(status.textContent, /27 seconds/);
  assert.equal(status.childElementCount, 0);
  await submit();
  assert.equal(byId('results').childElementCount, 1);
  assert.equal(byId('citations').hidden, false);
  assert.equal(calls.length, 5);
  for (const [i, call] of calls.entries()) {
    const query = i ? 'Battery storage' : 'Energy storage';
    assert.deepEqual(call, ['/api/search', {provider, query, measure:false}]);
  }
});
