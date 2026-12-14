import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('weekly.css', import.meta.url), 'utf8');
const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const number = n => Number.isSafeInteger(n) ? n.toLocaleString('en-US') : '–';
const date = day => new Date(day).toLocaleDateString('en-US', {
  timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
});
const range = p => date(p.start) + ' – ' + date(p.end);
const value = (period, key) => period.missing === period.days && !period[key] ? '–' : number(period[key]);
function coverage(p) {
  if (p.covered === null) return 'Coverage unknown';
  const labels = [number(p.covered) + ' of ' + p.days + ' days sampled hourly'];
  if (p.partial) labels.push(number(p.partial) + ' partial');
  if (p.missing) labels.push(number(p.missing) + ' missing');
  return labels.join(', ');
}
const names = new Map(Object.entries({
  unknown: 'Unspecified', citewire: 'CiteWire', github: 'GitHub', 'openly-useful': 'Openly Useful', npm: 'npm', vscode: 'VS Code',
  europepmc: 'Europe PMC', dblp: 'dblp', mcp: 'MCP directory', search: 'Search engine',
  openalex: 'OpenAlex', arxiv: 'arXiv', gdelt: 'GDELT', hackernews: 'Hacker News',
  devto: 'DEV', semanticscholar: 'Semantic Scholar', news: 'News platform',
  copy: 'Copy command', guide: 'Setup guide', empty: 'No results', gap: 'Missing feature',
}));

function mix(title, rows, exact = false) {
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  return `<section class="mix"><h3>${title}</h3>${rows.length ? `<ul>${rows.map(({ label, count }) => {
    const text = exact ? label : names.get(label) ?? label[0].toUpperCase() + label.slice(1);
    return `<li><span>${escape(text)}</span><b>${number(count)}</b>
      <meter aria-hidden="true" value="${Number(count)}" max="${total}"></meter></li>`;
  }).join('')}</ul>` : '<p>No recorded events</p>'}</section>`;
}

function activity(daily) {
  const max = Math.max(1, ...daily.map(p => p.calls));
  return `<section class="panel"><h2>Reported calls</h2>
    <p class="key"><i></i>Success <i></i>Other outcomes</p>
    <ol class="bars">${daily.map(p => `<li>
      <b>${value(p, 'calls')}${p.partial ? '*' : ''}</b>
      <span class="bar" aria-hidden="true"><span style="height:${100 * (p.calls - p.successfulCalls) / max}%"></span>
      <span style="height:${100 * p.successfulCalls / max}%"></span></span>
      <span class="day">${date(p.end).split(',')[0]}</span>
      <span class="sr">Total calls, including ${value(p, 'successfulCalls')} successful</span>
    </li>`).join('')}</ol></section>`;
}

function retention(cohorts) {
  return `<section class="panel"><h2>Returning installations</h2>
    <p>Another success exactly 7 or 30 days after the first one observed.</p>
    ${cohorts.map(r => `<div class="cohort">
      <div><h3>Day ${number(r.lag)}</h3><p>First success<br>${range(r)}</p></div>
      <div>${r.eligible
        ? `<strong>${(r.returned * 100 / r.eligible).toFixed(1)}%</strong><p>${number(r.returned)} of ${number(r.eligible)}</p>`
        : `<p>${r.eligible === null ? 'Insufficient history' : 'No eligible installations'}</p>`}
      </div></div>`).join('')}</section>`;
}

function counts(r, fields) {
  return `<table><thead><tr><th scope="col">Metric</th><th scope="col">7 days</th>
    <th scope="col">Prior 7</th><th scope="col">30 days</th></tr></thead>
    <tbody>${fields.map(([label, key]) => `<tr><th scope="row">${label}</th>
      ${[r.current, r.previous, r.month].map(p => `<td>${value(p, key)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function reachSection(reach) {
  if (!reach) return '';
  if (reach.unavailable) return '<p class="notice">The private distribution file is unavailable or invalid.</p>';
  const periods = [reach.current, reach.previous, reach.month];
  const split = periods.some(p => p?.bots);
  function line(label, key, rows = periods) {
    return `<tr><th scope="row">${label}</th>${rows.map(p=>`<td>${number(p?.[key])}</td>`).join('')}</tr>`;
  }
  const local = periods.map(p => p?.bots);
  return `<section class="panel"><p class="eyebrow">Distribution · Imported totals</p>
    <h2>How often CiteWire was requested</h2>
    ${reach.failed?.length ? '<p class="notice">Unavailable feed · '+escape(reach.failed.join(', '))+'</p>' : ''}
    ${reach.through ? '<p>Latest UTC dates · Homepage ' + (reach.through.traffic ? date(reach.through.traffic) : 'unavailable') +
      ' · npm ' + (reach.through.npm ? date(reach.through.npm) : 'unavailable') + '</p>' : ''}
    <table><thead><tr><th scope="col">Metric</th><th scope="col">7 days</th><th scope="col">Prior 7</th><th scope="col">30 days</th></tr></thead>
      <tbody>${line('npm downloads','downloads')}${line('Homepage requests','homepage')}${line('Of which Vercel categorized as bots','categorized')}</tbody></table>
    <p>Verified bot counts are available for imported Vercel data. Live server counts use user-agent signatures only. Unclassified requests and npm downloads can also be automated.
    A dash means the imported period is incomplete. Each column ends on the date shown above or at the end of the prior week.</p>
    ${split ? `<h3>Homepage requests by user agent</h3>
    <table><thead><tr><th scope="col">Signature</th><th scope="col">7 days</th><th scope="col">Prior 7</th><th scope="col">30 days</th></tr></thead>
      <tbody>${line('AI crawlers', 'ai', local)}${line('Other bots', 'other', local)}${line('Unclassified', 'unclassified', local)}</tbody></table>
    <p>These three groups divide the same homepage requests. They overlap with Vercel’s classification and should never be added to it.
    User agents can be spoofed or missing. Unclassified includes browsers and undetected automation.</p>` : ''}</section>`;
}

export function renderDashboard(r, { snapshot = false, baseline = false } = {}) {
  const { current: week, previous, month, breakdowns: b } = r;
  const ready = week.covered === 7 && previous.covered === 7;
  function stat(label, key, period = week) {
    const delta = period[key] - previous[key];
    const note = period === month ? coverage(period)
      : ready ? `${delta > 0 ? '+' : ''}${number(delta)} vs ${number(previous[key])} prior week`
        : 'No full comparison';
    return `<div><h3>${label}</h3><strong>${value(period, key)}</strong><p>${note}</p></div>`;
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>CiteWire · Weekly adoption${snapshot ? ' · Synthetic data' : ''}</title>
<style>${css}</style></head>
<body><main>
  <header><div class="brand"><svg aria-hidden="true" width="34" height="34" viewBox="0 0 48 48">
    <path d="M33 9a17 17 0 1 0 0 30M31 24h13" fill="none" stroke="#b7552d" stroke-width="4" stroke-linecap="round"/>
    <circle cx="31" cy="24" r="4" fill="#3568a8"/><circle cx="44" cy="24" r="3" fill="#3568a8"/>
    </svg>CiteWire</div>
    ${baseline ? '<b class="demo">Before collection · Observed totals</b>' : snapshot ? '<b class="demo">Preview · Synthetic data</b>' :
      `<form action="/weekly" method="get"><label for="end">Week ending</label>
        <input id="end" name="end" type="date" value="${escape(r.end)}" required><button>View</button></form>`}
  </header>
  <div class="intro"><div><p class="eyebrow">Private report · UTC</p><h1>Weekly adoption</h1></div>
    <p>${range(week)}<br>Prior week · ${range(previous)}</p></div>
  ${month.missing === 30 && r.reach ? `${reachSection(r.reach)}<section class="panel"><p class="eyebrow">Adoption</p>
    <h2>No collection history for this period</h2>
    <p>Active installations, repeat use, searches, setup actions and voluntary responses are unmeasured.
    Counts of people and use cases cannot be inferred from the distribution totals.</p></section>` : `
  ${week.covered !== 7 || previous.covered !== 7 || month.covered !== 30
    ? `<p class="notice">Partial history · Current week ${coverage(week)} · Prior week ${coverage(previous)} · Rolling month ${coverage(month)}. An asterisk marks partial days. A dash marks missing data.</p>` : ''}
  <p>Community reporting is opt-in. These counts refer to installations. Repeat research requires search results on two or more UTC days. Any successful tool call counts as active, including automated health checks.</p>
  <div class="stats">
    ${stat('Repeat research · 7 days', 'repeatResearch')}${stat('With results · 7 days', 'researchInstallations')}
    ${stat('Active · 7 days', 'active')}${stat('Active · 30 days', 'active', month)}
  </div>
  <section class="panel">
    <p class="eyebrow">Community · Research</p><h2>Searches that returned results</h2>
    <p>Each search counts once, regardless of how many results it returned. Repeat use requires results on separate UTC days.</p>
    ${counts(r, [['Searches with results', 'researchCalls'], ['Installations with results', 'researchInstallations'], ['Installations with results on 2+ days', 'repeatResearch']])}
    <p>These counts exclude exports, health checks and older reports that could include empty searches.
    Scheduled jobs can also return results. Usage mode is self-reported by the operator and applies to the installation.</p>
    <div class="grid">${mix('Searches with results by mode · 7 days', b.researchModes)}${mix('All calls by mode · 7 days', b.modes)}${mix('All outcomes · 7 days', b.outcomes)}</div>
  </section>
  ${reachSection(r.reach)}
  <section class="panel">
    <p class="eyebrow">Community · Reporting installations</p><h2>Activity beyond health checks</h2>
    <p>Reports are unverified. These IDs do not identify people. A scheduled agent can use other tools too.</p>
    ${counts(r, [['Successful calls', 'successfulCalls'], ['First successes by installation', 'firstSuccess'], ['Health checks only', 'healthOnly'], ['Any other tool', 'nonHealth'], ['Other tools on 2+ days', 'repeatNonHealth']])}
    <p>The last row is a subset of installations using other tools. It counts successes on separate UTC days, excluding <code>get_health</code>.
    The active and retention totals still include successful health checks.</p>
  </section>
  <div class="pair">${activity(r.daily)}${retention(r.retention)}</div>
  <section class="panel">
    <p class="eyebrow">Community · 7 days</p><h2>What installations called</h2>
    <p>Each reported call counts once per column, including failures. The client label comes from the operator.</p>
    <div class="grid">${mix('Provider or service', b.providers)}${mix('MCP client', b.clients)}${mix('Tool', b.tools, true)}</div>
  </section>
  <section class="panel">
    <p class="eyebrow">Website</p><h2>Discovery and install intent</h2>
    <p>Distinct browser IDs can include bots. Button clicks signal intent. They do not confirm an installation.</p>
    ${counts(r, [['Visits', 'visits'], ['Distinct browser IDs', 'visitors'], ['Install actions', 'installs'], ['Browser IDs with intent', 'intenders']])}
    <div class="grid">${mix('Visits by source · 7 days', b.sources)}${mix('Actions by source · 7 days', b.installSources)}${mix('Install actions · 7 days', b.actions)}</div>
  </section>
  <section class="panel">
    <p class="eyebrow">Playground</p><h2>Hosted searches</h2>
    <p>Only providers and outcomes are counted. Searches here are separate from Community calls.</p>
    ${counts(r, [['Searches', 'searches'], ['Returned results', 'searchSuccess']])}
    <div class="grid">${mix('Providers · 7 days', b.playground)}${mix('Outcomes · 7 days', b.searchOutcomes)}</div>
  </section>
  <section class="panel">
    <p class="eyebrow">Voluntary feedback · 7 days</p><h2>Who responded</h2>
    <p>${value(week, 'feedback')} submissions this week. Responses can repeat and only describe participants.</p>
    <div class="grid">${mix('Role', b.roles)}${mix('Industry', b.industries)}${mix('Workflow', b.workflows)}${mix('Missing or difficult', b.gaps)}</div>
  </section>
  <details class="panel"><summary>Measurement notes and call totals</summary>
    ${counts(r, [['Reported calls', 'calls'], ['Successful calls', 'successfulCalls'], ['Active installations', 'active'], ['First successes', 'firstSuccess'], ['Responses', 'feedback']])}
    <p>Rolling 30 days · ${range(month)}. All dates include both endpoints.
    ${r.since ? 'Retained history starts ' + date(r.since) + '.' : 'Start of coverage unknown.'}
    First success means the earliest successful call seen for each installation in that history. Resetting an ID or expiring data can make a returning installation look new.</p>
    <p>Full days have a sample each UTC hour and no recorded cap. Shorter outages can still go undetected.
    Partial days have incomplete hourly samples or a recorded cap. Missing days have no service samples.
    Deltas require two full weeks. Retention requires full days from the cohort start through the report end.</p>
    <p>Day 7 and day 30 refer to separate groups whose return dates fall in the selected week. An ID counts at most once per group.
    A zero means no matching events were recorded in the covered period. Reporting gaps, blocked events and disabled collection can undercount activity.</p>
  </details>`}
</main></body></html>`;
}
