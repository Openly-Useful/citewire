import { choices } from '../choices.js';
import { exportCitations } from '../../../src/research/formats.js';
import { record } from '../../../src/research/records.js';

const consentKey = 'citewire.site-metrics.v1';
const ttl = 30 * 86400000;
const labels = {
  europepmc: 'Europe PMC', dblp: 'dblp', coverage: 'More sources', setup: 'Easier setup',
  reliability: 'More reliable results', workflows: 'Workflow tools', none: 'Nothing yet',
  monitoring: 'Monitoring a topic', briefings: 'Writing briefs', integration: 'Building an integration',
  exploring: 'Just exploring', health: 'Health care',
};

// Referrers never cross the origin boundary. Retain only a finite category.
function sourceFor(referrer) {
  if (!referrer) return 'direct';
  try {
    const { hostname, pathname } = new URL(referrer);
    const host = hostname.replace(/^www\./, '');
    if (host === 'github.com') return pathname.startsWith('/mcp/') ? 'mcp' : 'github';
    if (host === 'npmjs.com') return 'npm';
    if (host === 'openlyuseful.org') return 'openly-useful';
    if (['registry.modelcontextprotocol.io', 'glama.ai', 'pulsemcp.com', 'mcp.so', 'smithery.ai'].includes(host)) return 'mcp';
    if (['google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'brave.com', 'search.brave.com'].includes(host)) return 'search';
  } catch { /* Unrecognized sources stay grouped. */ }
  return 'other';
}

export function installAction(href) {
  if (href === '#start' || href === 'https://github.com/Openly-Useful/citewire#quick-start') return 'guide';
  if (href === 'https://www.npmjs.com/package/citewire') return 'npm';
}

function post(host, path, data, keepalive = false) {
  return host.fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    body: JSON.stringify(data), keepalive,
  });
}

export function createMetrics(host, clock = Date.now) {
  let revoked = false;
  function blocked() {
    const nav = host.navigator;
    return nav.globalPrivacyControl === true ||
      [nav.doNotTrack, nav.msDoNotTrack, host.doNotTrack].some(v => v === '1' || v === 1 || v === 'yes');
  }
  function optOut() {
    revoked = true;
    try {
      host.localStorage.removeItem(consentKey);
      return true;
    } catch { return false; }
  }
  // Recheck before every event so clearing consent in another tab stops sends
  // even before the browser dispatches a storage event. Never renew on use.
  function identity() {
    if (blocked()) {
      optOut();
      return null;
    }
    if (revoked) return null;
    try {
      const stored = host.localStorage.getItem(consentKey);
      if (!stored) return null;
      const { id, created } = JSON.parse(stored);
      const age = clock() - created;
      if (Number.isSafeInteger(created) && age >= 0 && age < ttl &&
          typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) return id;
      optOut();
    } catch { /* Storage may be unavailable or malformed. */ }
    return null;
  }
  function optIn() {
    if (blocked()) return false;
    try {
      host.localStorage.setItem(consentKey, JSON.stringify({id: host.crypto.randomUUID(), created: clock()}));
      revoked = false;
      return identity() !== null;
    } catch { return false; }
  }
  async function record(action) {
    const id = identity();
    if (!id || (action !== undefined && !choices.action.includes(action))) return;
    const event = action === undefined ? {kind:'visit'} : {kind:'install', action};
    try {
      await post(host, '/api/event', {...event, id, source:sourceFor(host.document.referrer)}, true);
    } catch { /* Measurement never interrupts navigation or a copy. */ }
  }
  return { optIn, optOut, active: () => identity() !== null, blocked, record };
}

export function searchBody(provider, text, measure) {
  if (!choices.provider.includes(provider) || typeof text !== 'string' ||
      !text.trim() || text.length > 120 || /[\x00-\x1F\x7F]/.test(text)) throw new Error('Invalid search');
  return {provider, query:text.trim(), measure:measure === true};
}

export function feedbackBody(values) {
  const event = {kind:'feedback'};
  for (const key of ['role', 'industry', 'workflow', 'gap']) {
    if (!choices[key].includes(values[key])) throw new Error('Invalid choice');
    event[key] = values[key];
  }
  return event;
}

export function resultUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const u = new URL(value);
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.origin === 'https://doi.org' && /^\/10\.\d{4,9}\/.+/.test(u.pathname)) return u.href;
    if (u.origin === 'https://dblp.org' && /^\/rec\/.+/.test(u.pathname)) return u.href;
  } catch { /* Omit records without a usable public link. */ }
  return null;
}

// The preview and search list share one projection. Only the displayed link
// can supply a DOI, even if a provider includes another ID in its response.
export function linkedResults(items, provider) {
  return items.slice(0, 5).flatMap(item => {
    const url = resultUrl(item?.url);
    if (!url) return [];
    const { title, year, authors, venue } = item;
    const row = record({ title, url, year, authors, venue }, provider);
    return row ? [row] : [];
  });
}

export function bindCitations(byId, nav) {
  const area = byId('citations');
  const format = byId('format');
  const copy = byId('copy-citations');
  const preview = byId('preview');
  const output = byId('citation-text');
  const credit = byId('attribution');
  const status = byId('citation-status');
  let items = [];
  let source;
  let current;
  function refresh() {
    current = null;
    output.value = credit.textContent = status.textContent = '';
    copy.disabled = true;
    if (!items.length) return;
    try {
      current = exportCitations(items, format.value);
      output.value = current.text;
      credit.textContent = 'Metadata from ' + labels[source] + '. ' +
        (current.note || 'Check each reference against its source before citing.');
      copy.disabled = false;
    } catch {
      status.textContent = 'Could not format these citations. Review the linked records above.';
    }
  }
  format.addEventListener('change', refresh);
  copy.addEventListener('click', async () => {
    const snapshot = current;
    if (!snapshot) return;
    try {
      await nav.clipboard.writeText(snapshot.text);
      if (current === snapshot) {
        status.textContent = snapshot.count === 1 ? 'Copied 1 citation.' : 'Copied ' + snapshot.count + ' citations.';
      }
    } catch {
      if (current !== snapshot) return;
      preview.open = true;
      output.focus();
      output.select();
      status.textContent = 'Clipboard unavailable. Copy the selected citations manually.';
    }
  });
  return (rows, provider) => {
    items = rows;
    source = provider;
    area.hidden = !rows.length;
    preview.open = false;
    refresh();
  };
}

function mount() {
  const byId = id => document.getElementById('cw-' + id);
  const metrics = createMetrics(window);
  const measure = byId('measure');
  const privacy = byId('privacy');
  function sync() {
    measure.checked = metrics.active();
    measure.disabled = metrics.blocked();
    privacy.textContent = measure.disabled ? 'Your browser privacy settings keep measurement off.' : '';
  }
  sync();
  window.addEventListener('storage', sync);
  window.addEventListener('pageshow', sync);
  window.addEventListener('focus', sync);
  measure.addEventListener('change', () => {
    const grant = measure.checked;
    const saved = grant ? metrics.optIn() : metrics.optOut();
    sync();
    if (!saved) {
      privacy.textContent = grant ? 'Cannot save your choice. Measurement stays off.' :
        'Measurement stopped here. Clear site data in your browser to remove the ID.';
    } else if (grant) {
      metrics.record();
    }
  });
  metrics.record();
  document.addEventListener('click', event => {
    const action = installAction(event.target.closest('a[href]')?.getAttribute('href'));
    if (action) metrics.record(action);
  });

  const copyArea = document.createElement('div');
  copyArea.className = 'cw-copy';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.id = 'cw-copy';
  copy.className = 'button button-secondary';
  copy.textContent = 'Copy start command';
  const copyStatus = document.createElement('p');
  copyStatus.setAttribute('role', 'status');
  copyArea.append(copy, copyStatus);
  const command = document.querySelector('#start pre:last-child code')?.textContent.split('\n')[0].replace(/^\$\s*/, '');
  if (command) document.querySelector('#start .quickstart-copy')?.append(copyArea);
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command);
      copyStatus.textContent = 'Copied. Replace the example path with your config path.';
      metrics.record('copy');
    } catch {
      copyStatus.textContent = 'Clipboard unavailable. Select and copy the first command manually.';
    }
  });

  const form = byId('search');
  const controls = byId('controls');
  const provider = byId('provider');
  const query = byId('query');
  const status = byId('search-status');
  const results = byId('results');
  const showCitations = bindCitations(byId, navigator);
  for (const button of form.querySelectorAll('.cw-examples button')) {
    button.addEventListener('click', () => {
      query.value = button.textContent;
      query.focus();
    });
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (controls.disabled) return;
    results.replaceChildren();
    showCitations([]);
    let input;
    try {
      input = searchBody(provider.value, query.value, metrics.active());
    } catch {
      status.textContent = 'Choose a source and enter 1 to 120 characters.';
      query.focus();
      return;
    }
    controls.disabled = true;
    status.textContent = 'Searching ' + labels[input.provider] + '…';
    try {
      const response = await post(window, '/api/search', input);
      if (response.status === 429) {
        const wait = Number(response.headers.get('retry-after'));
        status.textContent = Number.isSafeInteger(wait) && wait > 0
          ? 'Search is busy. Try again in ' + wait + ' seconds.' : 'Search is busy. Try again later.';
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.items) || data.provider !== input.provider) throw new Error();
      const rows = linkedResults(data.items, input.provider);
      for (const item of rows) {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.textContent = item.title;
        link.href = item.url;
        link.rel = 'noopener noreferrer';
        const source = document.createElement('span');
        source.textContent = [labels[input.provider], item.venue, item.year].filter(Boolean).join(' · ');
        li.append(link, source);
        results.append(li);
      }
      showCitations(rows, input.provider);
      const count = results.childElementCount;
      status.textContent = count ? count + (count === 1 ? ' result' : ' results') + ' with source links' :
        'No linked results. Try broader keywords.';
    } catch {
      status.textContent = labels[input.provider] + ' search is unavailable. Your keywords are still here. Select Search to try again or ';
      const guide = document.createElement('a');
      guide.href = '#start';
      guide.textContent = 'set up CiteWire locally';
      status.append(guide, ' to use other sources.');
    } finally { controls.disabled = false; }
  });

  async function loadProviders() {
    try {
      const response = await fetch('/api/providers', {credentials:'omit', redirect:'error'});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!Array.isArray(data.providers)) throw new Error();
      for (const value of choices.provider) {
        if (data.providers.includes(value)) provider.add(new Option(labels[value], value));
      }
      if (!provider.length) throw new Error();
      status.textContent = '';
      controls.disabled = false;
    } catch {
      status.textContent = 'Live search is offline. Use the quick start below to run CiteWire locally.';
    }
  }
  loadProviders();

  const feedback = byId('feedback');
  const survey = byId('survey');
  const feedbackStatus = byId('feedback-status');
  const fields = ['role', 'industry', 'workflow', 'gap'];
  for (const key of fields) {
    const input = byId(key);
    input.add(new Option('Choose one', '', true, true));
    for (const value of choices[key]) {
      input.add(new Option(labels[value] || value[0].toUpperCase() + value.slice(1), value));
    }
  }
  survey.disabled = false;
  feedback.addEventListener('submit', async e => {
    e.preventDefault();
    if (survey.disabled) return;
    survey.disabled = true;
    feedbackStatus.textContent = 'Sending…';
    try {
      const answers = Object.fromEntries(fields.map(key => [key, byId(key).value]));
      const response = await post(window, '/api/event', feedbackBody(answers));
      if (!response.ok) throw new Error();
      feedback.reset();
      feedbackStatus.textContent = 'Thank you. Your answers were received.';
    } catch {
      feedbackStatus.textContent = 'Could not confirm receipt. Please try again later.';
    } finally { survey.disabled = false; }
  });
}

if (typeof document !== 'undefined') mount();
