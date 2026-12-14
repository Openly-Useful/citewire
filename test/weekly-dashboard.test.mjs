import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReport } from '../apps/insights/dashboard/report.js';
import { demoEvents, demoOptions } from '../apps/insights/dashboard/demo.js';
import { renderDashboard } from '../apps/insights/dashboard/render.js';

const options = { end: '2026-12-12', since: '2026-10-01' };
const use = (day, id, outcome = 'success') => ({
  day, id, kind: 'usage', outcome, tool: 'openalex.search', client: 'cursor',
});

test('weekly report splits inclusive UTC windows and counts reporters separately from browsers and events', () => {
  const events = [
    use('2026-12-13', 'future'),
    use('2026-12-12', 'A'), use('2026-12-12', 'A'), use('2026-12-06', 'A'),
    use('2026-12-06', 'B', 'error'), use('2026-12-06', 'C', 'empty'),
    use('2026-12-05', 'A'), use('2026-11-29', 'B'),
    use('2026-11-28', 'D'), use('2026-11-13', 'E'), use('2026-11-12', 'F'),
    { kind: 'visit', day: '2026-12-10', id: 'A', source: 'github' },
    { kind: 'visit', day: '2026-12-11', id: 'A', source: 'github' },
    { kind: 'visit', day: '2026-12-11', id: null, source: 'github' },
    { kind: 'install', day: '2026-12-10', id: 'A', action: 'copy', source: 'github' },
    { kind: 'install', day: '2026-12-10', id: 'A', action: 'copy', source: 'github' },
    { kind: 'search', day: '2026-12-12', id: 'C', provider: 'europepmc', outcome: 'success' },
    { kind: 'feedback', day: '2026-12-12', role: 'analyst' },
  ];
  const report = buildReport(events, options);
  assert.deepEqual(buildReport([...events].reverse(), options), report);
  const { current, previous, month, breakdowns, daily } = report;
  assert.equal(current.visitors, 1);
  assert.equal(current.visits, 3);
  assert.equal(current.intenders, 1);
  assert.equal(current.installs, 2);
  assert.equal(current.calls, 5);
  assert.equal(current.successfulCalls, 3);
  assert.equal(current.active, 1);
  assert.equal(current.firstSuccess, 0);
  assert.equal(current.searches, 1);
  assert.equal(current.searchSuccess, 1);
  assert.equal(current.feedback, 1);
  assert.equal(previous.active, 2);
  assert.equal(previous.firstSuccess, 2);
  assert.equal(month.start, '2026-11-13');
  assert.equal(month.active, 4);
  assert.deepEqual(breakdowns.sources, [{ label: 'github', count: 3 }]);
  assert.deepEqual(breakdowns.tools, [{ label: 'openalex.search', count: 5 }]);
  assert.deepEqual(breakdowns.providers, [{ label: 'openalex', count: 5 }]);
  assert.deepEqual(breakdowns.clients, [{ label: 'cursor', count: 5 }]);
  assert.deepEqual(daily.map(x => x.calls), [3, 0, 0, 0, 0, 0, 2]);
});

test('retention counts exact-day repeat successes once per first-observed reporter in a mature weekly cohort', () => {
  const events = [
    use('2026-12-05', 'early-error', 'error'), use('2026-12-06', 'early-error'),
    use('2026-11-29', 'seven'), use('2026-12-06', 'seven'), use('2026-12-06', 'seven'),
    use('2026-12-05', 'late'), use('2026-12-11', 'late'),
    use('2026-12-05', 'failed'), use('2026-12-12', 'failed', 'error'),
    use('2026-11-06', 'thirty'), use('2026-12-06', 'thirty'),
    use('2026-11-12', 'miss'), use('2026-12-11', 'miss'),
    use('2026-11-13', 'immature'), use('2026-12-13', 'immature'),
  ];
  const { retention } = buildReport(events, options);
  assert.deepEqual(retention.map(x => [x.lag, x.start, x.end, x.eligible, x.returned]), [
    [7, '2026-11-29', '2026-12-05', 3, 1],
    [30, '2026-11-06', '2026-11-12', 2, 1],
  ]);
});

test('partial and missing windows never produce synthetic retention or growth', () => {
  const r = buildReport([use('2026-11-30', 'older'), use('2026-12-12', 'new')],
    { end: options.end, since: '2026-12-10' });
  assert.equal(r.current.covered, 3);
  assert.equal(r.previous.covered, 0);
  assert.equal(r.previous.calls, 0);
  assert.deepEqual(r.retention.map(x => x.eligible), [null, null]);
  const empty = buildReport([], options);
  assert.equal(empty.current.covered, 7);
  assert.deepEqual(empty.retention.map(x => x.eligible), [0, 0]);
  assert.throws(() => buildReport([], { end: '2026-02-29' }), RangeError);
  assert.throws(() => buildReport([], { since: '<script>' }), RangeError);
  assert.equal(buildReport([], { end: '2024-03-06' }).current.start, '2024-02-29');
});

test('private output omits identities, unrecognized fields and hostile dimension text', () => {
  const report = buildReport([
    { ...use(options.end, 'private-install'), tool: '<img onerror="bad">', client: 'me@example.org' },
    { kind: 'feedback', day: options.end, role: 'private-name', gap: 'javascript:alert(1)', text: 'private-note' },
    { kind: 'visit', day: options.end, id: 'private-browser', source: 'https://example.org/q' },
  ], options);
  assert.doesNotMatch(JSON.stringify(report), /private-|example.org|__proto__|<img|onerror|javascript:/);
  assert.equal(report.current.active, 1);
});

test('weekly HTML protects labels and supports date selection without scripts or outside assets', () => {
  const r = buildReport([use(options.end, 'private-id')], options);
  r.breakdowns.tools[0].label = '<img src="bad" onerror="bad">';
  const html = renderDashboard(r);
  assert.match(html, /<form[^>]*action="\/weekly"/);
  assert.match(html, /name="end"[^>]*value="2026-12-12"/);
  assert.doesNotMatch(html, /<script|<img|<link|@import|private-id|NaN|Infinity|undefined/);
  assert.match(html, /&lt;img/);
  const partial = renderDashboard(buildReport([], { end: options.end, since: '2026-12-10' }));
  assert.match(partial, /3 of 7 days/);
  assert.match(partial, /Insufficient history/);
  const empty = renderDashboard(buildReport([], options));
  assert.match(empty, /No eligible installations/);
  assert.doesNotMatch(empty, /NaN|Infinity|undefined/);
});

test('demo snapshot is conspicuously synthetic, internally consistent and self-contained', () => {
  const report = buildReport(demoEvents(), demoOptions);
  assert.ok(report.current.active > 0 && report.previous.active > 0 && report.month.active >= report.current.active);
  assert.ok(report.retention.every(r => r.returned > 0 && r.returned < r.eligible));
  assert.ok(Object.values(report.breakdowns).every(rows => rows.length > 0 && rows.every(r => r.label !== 'unknown')));
  for (const p of [report.current, report.previous]) {
    assert.ok(p.healthOnly > 0 && p.repeatNonHealth > 0 && p.repeatNonHealth < p.nonHealth);
    assert.equal(p.nonHealth + p.healthOnly, p.active);
  }
  const html = renderDashboard(report, { snapshot: true });
  assert.match(html, /Synthetic data/i);
  assert.doesNotMatch(html, /<script|<form|<link|NaN|Infinity|undefined/);
});

test('report splits health checks from other successful tools and counts repeated use by UTC day', () => {
  const health = (day, id) => ({ ...use(day, id), tool: 'get_health' });
  const events = [
    health('2026-12-05', 'probe'), health('2026-12-12', 'probe'),
    use('2026-12-07', 'probe', 'error'), health('2026-12-09', 'probe'),
    use('2026-12-05', 'once'), use('2026-12-06', 'once'), use('2026-12-06', 'once'),
    health('2026-12-07', 'once'), use('2026-12-08', 'once', 'error'),
    health('2026-12-07', 'repeat'), use('2026-12-12', 'repeat'),
    { ...use('2026-12-06', 'repeat'), tool: 'list_topics' }, use('2026-12-08', 'repeat'),
    use('2026-12-06', 'failed', 'error'),
  ];
  const report = buildReport(events, options);
  assert.deepEqual(buildReport([...events].reverse(), options), report);
  const measures = p => [p.active, p.nonHealth, p.healthOnly, p.repeatNonHealth];
  assert.deepEqual(measures(report.current), [3, 2, 1, 1]);
  assert.deepEqual(measures(report.previous), [2, 1, 1, 0]);
  assert.deepEqual(measures(report.month), [3, 2, 1, 2]);
  assert.equal(report.current.firstSuccess, 1);
  assert.equal(report.retention[0].returned, 1);
  assert.ok(report.daily.every(p => p.repeatNonHealth === 0));
  const html = renderDashboard(report);
  assert.match(html, /Health checks only<\/th>\s*<td>1<\/td><td>1<\/td><td>1<\/td>/);
  assert.match(html, /Other tools on 2\+ days<\/th>\s*<td>1<\/td><td>0<\/td><td>2<\/td>/);
  assert.match(html, /do not identify people/);
});

test('coverage gaps and capped days suppress comparisons while keeping observed activity visible', () => {
  const events = [
    use('2026-11-12', 'D30'), use('2026-12-12', 'D30'),
    use('2026-12-05', 'D7'), use('2026-12-12', 'D7'),
  ];
  const coverage = Object.fromEntries(Array.from({ length: 37 }, (_, offset) => [
    new Date(Date.UTC(2026, 11, 12 - offset)).toISOString().slice(0, 10), 'full',
  ]));
  const report = () => buildReport(events, { ...options, coverage });
  assert.deepEqual(report().retention.map(c => c.returned), [1, 1]);
  assert.match(renderDashboard(report()), /vs 1 prior week/);

  delete coverage['2026-11-18']; // after the day-30 cohort and before the previous week
  assert.deepEqual(report().retention.map(c => c.returned), [1, null]);
  assert.equal(report().month.missing, 1);
  assert.match(renderDashboard(report()), /vs 1 prior week/);

  delete coverage['2026-12-01'];
  const priorGap = report();
  assert.equal(priorGap.previous.covered, 6);
  assert.equal(priorGap.previous.missing, 1);
  assert.deepEqual(priorGap.retention.map(c => c.eligible), [null, null]);
  assert.doesNotMatch(renderDashboard(priorGap), /vs 1 prior week/);

  for (const day of Object.keys(coverage)) coverage[day] = 'full';
  coverage['2026-12-01'] = 'full';
  coverage['2026-11-18'] = 'full';
  coverage['2026-12-12'] = 'partial'; // collection capped despite events
  const capped = report();
  assert.equal(capped.current.covered, 6);
  assert.equal(capped.current.partial, 1);
  assert.equal(capped.daily[6].partial, 1);
  assert.equal(capped.daily[6].successfulCalls, 2);
  assert.deepEqual(capped.retention.map(c => c.returned), [null, null]);
  const html = renderDashboard(capped);
  assert.match(html, /1 partial/);
  assert.match(html, /2\*/);
  assert.doesNotMatch(html, /vs 1 prior week/);

  const offline = buildReport(events, { ...options, coverage: { '2026-12-12': 'partial' } });
  assert.equal(offline.current.covered, 0);
  assert.equal(offline.current.partial, 1);
  assert.equal(offline.current.missing, 6);
  assert.equal(offline.daily[0].missing, 1);
  assert.match(renderDashboard(offline), /<strong>2<\/strong>/);
  assert.match(renderDashboard(offline), /6 missing/);
});

test('seeded successes before the rolling window preserve first-observed counts and D30 cohorts', () => {
  const history = [
    use('2026-11-06', 'not-returning'), use('2026-11-12', 'returning'), use('2026-10-31', 'prior'),
  ];
  const recent = [
    use('2026-12-12', 'returning'), use('2026-12-05', 'prior'), use('2026-12-12', 'new'),
  ];
  const firstSuccessDays = new Map(history.map(({ id, day }) => [id, day]));
  const report = buildReport(recent, { ...options, firstSuccessDays });
  assert.deepEqual(report, buildReport([...history, ...recent], options));
  assert.equal(report.current.firstSuccess, 1);
  assert.equal(report.previous.firstSuccess, 0);
  assert.deepEqual(report.retention.map(c => [c.eligible, c.returned]), [[0, 0], [2, 1]]);
  assert.doesNotMatch(JSON.stringify(report), /returning/);
});

test('research requires reported results and distinct UTC days per installation', () => {
  const search = (day, id, tool = 'citewire.search', mode = 'interactive', outcome = 'success') =>
    ({ ...use(day, id, outcome), tool, mode });
  const events = [
    search('2026-12-05', 'scheduled', 'news.list', 'automated'),
    search('2026-12-06', 'scheduled', 'news.list', 'automated'),
    search('2026-12-12', 'scheduled', 'gdelt.context', 'automated'),
    search('2026-12-12', 'once'), search('2026-12-12', 'once', 'search_articles'),
    search('2026-12-11', 'once', 'citewire.export'),
    search('2026-12-10', 'once', 'citewire.search', 'interactive', 'empty'),
    search('2026-12-10', 'quiet', 'search_articles', 'unknown', 'unconfigured'),
    search('2026-12-10', 'quiet', 'openalex.search', 'mixed', 'error'),
    search('2026-12-08', 'explicit-unknown', 'arxiv.search', 'unknown'),
    search('2026-12-08', 'status', 'get_health', 'automated'),
    use('2026-12-08', 'legacy'), // Older events can describe a successful empty search.
    search('2026-12-08', 'invalid', 'invented.search'),
    { kind: 'search', day: '2026-12-12', provider: 'dblp', outcome: 'success' },
  ];
  const report = buildReport(events, options);
  assert.deepEqual(buildReport([...events].reverse(), options), report);
  const measures = p => [p.researchCalls, p.researchInstallations, p.repeatResearch];
  assert.deepEqual(measures(report.current), [5, 3, 1]);
  assert.deepEqual(measures(report.previous), [1, 1, 0]);
  assert.deepEqual(measures(report.month), [6, 3, 1]);
  assert.equal(report.current.searchSuccess, 1);
  assert.equal(report.current.active, 6);
  assert.equal(report.current.repeatNonHealth, 2);
  assert.deepEqual(measures(report.daily[6]), [3, 2, 0]);
  assert.deepEqual(report.breakdowns.researchModes, [
    { label: 'automated', count: 2 }, { label: 'interactive', count: 2 }, { label: 'unknown', count: 1 },
  ]);
  const html = renderDashboard(report);
  assert.match(html, /Searches with results<\/th>\s*<td>5<\/td><td>1<\/td><td>6<\/td>/);
  assert.match(html, /Installations with results on 2\+ days<\/th>\s*<td>1<\/td><td>0<\/td><td>1<\/td>/);
  assert.match(html, /self-reported/i);
  assert.match(html, /Repeat research · 7 days<\/h3><strong>1<\/strong>/);
  const withTraffic=renderDashboard({...report,reach:{current:{homepage:42}}});
  assert.ok(withTraffic.indexOf('Repeat research · 7 days') < withTraffic.indexOf('Homepage requests'));
  assert.doesNotMatch(JSON.stringify(report), /explicit-unknown|invented|scheduled/);
});

test('usage outcome and mode breakdowns include failed calls and never disclose arbitrary labels', () => {
  const events = [
    { ...use(options.end, 'private-a'), mode: 'interactive' },
    { ...use(options.end, 'private-b', 'empty'), mode: 'mixed' },
    { ...use(options.end, 'private-c', 'unconfigured'), mode: 'automated', tool: 'search_articles' },
    { ...use(options.end, 'private-d', 'error'), mode: 'unknown' },
    { ...use(options.end, 'private-e'), mode: 'private-address' },
    use(options.end, 'private-f'),
  ];
  const report = buildReport(events, options);
  assert.deepEqual(report.breakdowns.outcomes, [
    { label: 'success', count: 3 }, { label: 'empty', count: 1 }, { label: 'error', count: 1 },
    { label: 'unconfigured', count: 1 },
  ]);
  assert.deepEqual(report.breakdowns.modes, [
    { label: 'unknown', count: 3 }, { label: 'automated', count: 1 },
    { label: 'interactive', count: 1 }, { label: 'mixed', count: 1 },
  ]);
  assert.equal(report.current.researchCalls, 1);
  const html = renderDashboard(report);
  for (const label of ['No results', 'Unconfigured', 'Error', 'Success', 'Unspecified', 'Automated', 'Interactive', 'Mixed']) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html + JSON.stringify(report), /private-/);
});

test('synthetic preview includes repeat research, automation and all call outcomes', () => {
  const report = buildReport(demoEvents(), demoOptions);
  assert.ok(report.current.repeatResearch > 0 && report.current.repeatResearch < report.current.researchInstallations);
  assert.deepEqual(report.breakdowns.outcomes.map(r => r.label).sort(), ['empty', 'error', 'success', 'unconfigured']);
  assert.ok(report.breakdowns.researchModes.some(r => r.label === 'automated' && r.count > 0));
  assert.ok(report.breakdowns.researchModes.some(r => r.label === 'interactive' && r.count > 0));
});

test('synthetic reach preview shows separate complete agent splits and provider estimates', async () => {
  const { demoReach } = await import('../apps/insights/dashboard/demo.js');
  assert.ok(demoReach);
  for (const period of [demoReach.current, demoReach.previous, demoReach.month]) {
    assert.equal(period.bots.ai + period.bots.other + period.bots.unclassified, period.homepage);
    assert.ok(period.categorized > 0 && period.categorized < period.homepage);
  }
  const html = renderDashboard({ ...buildReport(demoEvents(), demoOptions), reach: demoReach }, { snapshot: true });
  assert.match(html, /Synthetic data/);
  assert.match(html, /AI crawlers/);
  assert.match(html, /Vercel categorized/);
});
