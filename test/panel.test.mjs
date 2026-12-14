import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMetrics, installAction, searchBody, feedbackBody, resultUrl } from '../apps/insights/public/panel.js';

const id = 'dff63193-c8d0-40cd-b64b-27c30adb47f4';
function browser() {
  const storage = new Map();
  const requests = [];
  const host = {
    navigator: {},
    document: { referrer: 'https://github.com/mcp/Openly-Useful/citewire?private=keyword' },
    crypto: { randomUUID: () => id },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, val) => storage.set(key, val),
      removeItem: key => storage.delete(key),
    },
    fetch: async (url, init) => { requests.push({url, ...init, body: JSON.parse(init.body)}); return { ok: true }; },
  };
  return { host, storage, requests };
}

test('web measurement needs consent and honors removal in another tab immediately', async () => {
  const { host, storage, requests } = browser();
  const page = createMetrics(host);
  const otherTab = createMetrics(host);
  await page.record();
  assert.equal(storage.size, 0);
  assert.equal(requests.length, 0);
  assert.equal(page.optIn(), true);
  await page.record();
  await otherTab.record('copy');
  assert.deepEqual(requests.map(r => r.body), [
    {kind:'visit',id,source:'mcp'},
    {kind:'install',id,source:'mcp',action:'copy'},
  ]);
  for (const r of requests) {
    assert.equal(r.url, '/api/event');
    assert.equal(r.redirect, 'error');
    assert.equal(r.credentials, 'omit');
    assert.equal(r.referrerPolicy, 'no-referrer');
  }
  assert.doesNotMatch(JSON.stringify([...storage]), /github|private|keyword/);
  otherTab.optOut();
  assert.equal(storage.size, 0);
  assert.equal(page.active(), false);
  await page.record('guide');
  assert.equal(requests.length, 2);
});

test('browser privacy settings, expired consent, modified IDs and blocked storage fail closed', async () => {
  let now = Date.now();
  const { host, storage, requests } = browser();
  const page = createMetrics(host, () => now);
  page.optIn();
  now += 30 * 86400000 - 1;
  assert.equal(page.active(), true);
  now++;
  await page.record('npm');
  assert.equal(page.active(), false);
  assert.equal(storage.size, 0);
  for (const key of ['globalPrivacyControl','doNotTrack']) {
    page.optIn();
    host.navigator[key] = key === 'doNotTrack' ? '1' : true;
    assert.equal(page.active(), false);
    assert.equal(page.optIn(), false);
    await page.record('copy');
    delete host.navigator[key];
  }
  page.optIn();
  for (const [key, data] of storage) storage.set(key, data.replace(id, 'private input'));
  await page.record();
  assert.equal(page.active(), false);
  Object.defineProperty(host, 'localStorage', { get() { throw new Error('storage denied'); } });
  assert.equal(page.optIn(), false);
  await page.record();
  assert.equal(requests.length, 0);
});

test('only setup and package links count as install intent and only coarse referrers leave the page', async () => {
  assert.equal(installAction('#start'), 'guide');
  assert.equal(installAction('https://github.com/Openly-Useful/citewire#quick-start'), 'guide');
  assert.equal(installAction('https://www.npmjs.com/package/citewire'), 'npm');
  assert.equal(installAction('https://github.com/Openly-Useful/citewire'), undefined);
  const { host, requests } = browser();
  const page = createMetrics(host);
  page.optIn();
  for (const ref of ['', 'https://www.google.com/search?q=private', 'https://github.com.example.org/', 'https://openlyuseful.org/']) {
    host.document.referrer = ref;
    await page.record('npm');
  }
  await page.record('private action');
  assert.deepEqual(requests.map(r => r.body.source), ['direct','search','other','openly-useful']);
});

test('search, feedback and outbound links enforce independent privacy contracts', () => {
  assert.deepEqual(searchBody('dblp', '  grids  ', false), { provider:'dblp', query:'grids', measure:false });
  assert.equal(searchBody('europepmc', 'a'.repeat(120), true).measure, true);
  for (const q of [' ', 'a'.repeat(121), 'a\nb']) assert.throws(() => searchBody('dblp', q, false));
  assert.throws(() => searchBody('unknown', 'papers', true));
  const form = {role:'researcher',industry:'education',workflow:'monitoring',gap:'coverage'};
  assert.deepEqual(feedbackBody({...form, id, email:'private'}), {kind:'feedback', ...form});
  assert.throws(() => feedbackBody({...form, gap:'other fields'}));
  assert.equal(resultUrl('https://doi.org/10.1016/example'), 'https://doi.org/10.1016/example');
  assert.equal(resultUrl('https://dblp.org/rec/journals/abc'), 'https://dblp.org/rec/journals/abc');
  for (const url of ['javascript:alert(1)', 'https://doi.org.evil.test/', 'http://dblp.org/rec/x',
    'https://name:pass@dblp.org/rec/y', 'https://dblp.org/rec/../x', '//example.org', '']) {
    assert.equal(resultUrl(url), null);
  }
});

test('hosted search projects usable author and venue fields without carrying provider bodies', async () => {
  const { search } = await import('../apps/insights/search.js');
  const result = await search({provider:'europepmc', query:'storage'}, async () => Response.json({
    resultList:{result:[
      {title:'Cells',pubYear:'2023',doi:'10.1234/cell',authorString:'Park S, Lin P',journalTitle:'Energy',abstract:'private'},
      {title:'Power',pubYear:'unknown',doi:'10.1234/power',authorString:'Bad\nAU  - spoofed',journalTitle:['invalid']},
      {title:'Bad\nTY  - spoofed',doi:'10.1234/other'},
    ]},
  }));
  assert.deepEqual(result.items, [
    {title:'Cells',year:'2023',url:'https://doi.org/10.1234/cell',authors:['Park S','Lin P'],venue:'Energy'},
    {title:'Power',year:'',url:'https://doi.org/10.1234/power'},
  ]);
  const papers = await search({provider:'dblp', query:'retrieval'}, async () => Response.json({
    result:{hits:{hit:[{info:{
      title:'Ranking',year:'2020',url:'https://dblp.org/rec/conf/oregon',
      authors:{author:[{text:'Ada Smith'},{text:'John Lee'}, {text:'a'.repeat(201)}]},
      venue:'IR',abstract:'private',
    }}]}},
  }));
  assert.deepEqual(papers.items, [
    {title:'Ranking',year:'2020',url:'https://dblp.org/rec/conf/oregon',authors:['Ada Smith','John Lee'],venue:'IR'},
  ]);
});

test('only displayed links contribute to citations and a hidden DOI cannot substitute a different source', async () => {
  const panel = await import('../apps/insights/public/panel.js');
  assert.equal(typeof panel.linkedResults, 'function');
  const good = {title:'Grid',url:'https://doi.org/10.1234/grid',year:'2023',authors:['Lin P'],venue:'Energy'};
  const rows = panel.linkedResults([
    {...good,doi:'10.5555/different'}, {...good,url:'https://outside.invalid/'},
    {...good,title:'Bad\nTY  - spoofed'}, null, {title:'No date',url:'https://dblp.org/rec/journals/item'},
    {...good,title:'Sixth'},
  ]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].doi,'10.1234/grid');
  assert.equal(rows[0].year,2023);
  assert.equal(rows[0].url,good.url);
  assert.equal(rows[1].year,null);
  assert.deepEqual(rows[1].authors,[]);
});

function citationControls() {
  const controls = {};
  const byId = name => controls[name] ??= {
    addEventListener(event, fn) { this[event] = fn; },
    focus() { this.focused = true; },
    select() { this.selection = this.value; },
  };
  byId('format').value = 'markdown';
  return { controls, byId };
}

test('local citation preview and clipboard agree for all linked results in each format', async () => {
  const panel = await import('../apps/insights/public/panel.js');
  assert.equal(typeof panel.bindCitations, 'function');
  const {controls, byId} = citationControls();
  const copied = [];
  const show = panel.bindCitations(byId, {clipboard:{writeText: async value => copied.push(value)}});
  const rows = panel.linkedResults([
    {title:'Cells',url:'https://doi.org/10.1234/cell',year:'2023',authors:['Park S','Lin P'],venue:'Energy'},
    {title:'Power',url:'https://doi.org/10.1234/power'},
  ]);
  show(rows, 'europepmc');
  assert.equal(controls.citations.hidden, false);
  assert.match(controls.attribution.textContent, /Europe PMC/);
  for (const [format,pattern] of [
    ['markdown',/\[Cells\]\(https:\/\/doi.org\/10.1234\/cell\)/],
    ['bibtex',/@misc\{cw2,/], ['ris',/AU  - Park S\r\nAU  - Lin P/], ['apa',/Park S & Lin P\. \(2023\)\./],
  ]) {
    controls.format.value = format;
    controls.format.change();
    const preview = controls['citation-text'].value;
    assert.match(preview, pattern);
    assert.match(preview, /Energy/);
    assert.match(preview, /Power/);
    if (format === 'apa') assert.match(controls.attribution.textContent, /draft/i);
    await controls['copy-citations'].click();
    assert.equal(copied.at(-1),preview);
    assert.match(controls['citation-status'].textContent,/copied/i);
  }
  assert.equal(copied.length,4);
  show([]);
  assert.equal(controls.citations.hidden, true);
  assert.equal(controls['citation-text'].value, '');
  assert.equal(controls['citation-status'].textContent, '');
  await controls['copy-citations'].click();
  assert.equal(copied.length,4);
});

test('clipboard denial reveals selectable text and stale copy failures cannot revive old results', async () => {
  const panel = await import('../apps/insights/public/panel.js');
  assert.equal(typeof panel.bindCitations, 'function');
  const {controls, byId} = citationControls();
  const nav = {};
  const show = panel.bindCitations(byId, nav);
  const rows = panel.linkedResults([{title:'Grid',url:'https://dblp.org/rec/abc'}]);
  show(rows, 'dblp');
  await controls['copy-citations'].click();
  assert.equal(controls.preview.open, true);
  assert.equal(controls['citation-text'].focused, true);
  assert.equal(controls['citation-text'].selection, '[Grid](https://dblp.org/rec/abc)');
  assert.match(controls['citation-status'].textContent, /manually/i);
  let reject;
  nav.clipboard = {writeText: () => new Promise((resolve, fail) => { reject = fail; })};
  const pending = controls['copy-citations'].click();
  show([]);
  reject(new Error('private marker'));
  await pending;
  assert.equal(controls.preview.open, false);
  assert.equal(controls['citation-status'].textContent, '');
  assert.equal(controls['citation-text'].value, '');
});
