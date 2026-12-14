import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readReach } from '../apps/insights/dashboard/reach.js';
import { buildReport } from '../apps/insights/dashboard/report.js';
import { renderDashboard } from '../apps/insights/dashboard/render.js';

const day = '2026-12-12';
const base = { day, homepage: 8, categorized: 3, downloads: 7 };
const bots = { ai: 2, other: 2, unclassified: 4 };
const cli = fileURLToPath(new URL('../apps/insights/dashboard/bots.js', import.meta.url));
const report = buildReport([], { end: day, coverage: {} });

function fixture(t, rows) {
  const dir = mkdtempSync(new URL('./tmp-reach-', import.meta.url));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'reach.json');
  writeFileSync(file, JSON.stringify(rows));
  return file;
}

function run(file, input) {
  return spawnSync(process.execPath, [cli, file], { input, encoding: 'utf8' });
}

test('offline enrichment emits only daily totals, partitions requests once and preserves other dates', t => {
  const earlier = { ...base, day: '2026-12-11' };
  const file = fixture(t, [earlier, base]);
  const records = [
    'Mozilla/5.0 (compatible; GPTBot/1.0; +https://example.invalid/bot)',
    'Googlebot/2.1 ClaudeBot/1.0', // overlapping tokens still count once
    'Mozilla/5.0 (compatible; BingBot/2.0)', 'Googlebot-Image/1.0',
    'Mozilla/5.0 private-laptop', 'notGPTBot/1', '', null,
  ].map(userAgent => JSON.stringify({ day, userAgent }));
  const result = run(file, records.join('\r\n'));
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), [earlier, { ...base, bots }]);
  assert.doesNotMatch(result.stdout, /userAgent|Mozilla|private|GPTBot/);
});

test('invalid, oversized or incomplete request streams fail without leaking any raw data or emitting partial totals', t => {
  const file = fixture(t, [{ ...base, homepage: 1, categorized: 0 }]);
  const record = { day, userAgent: 'private UA' };
  const first = JSON.stringify(record) + '\n';
  for (const input of [
    '', first + first, first + '{"private',
    JSON.stringify({ ...record, day: '2026-12-11' }),
    JSON.stringify({ ...record, userAgent: 'private'.repeat(5000) }),
    JSON.stringify({ ...record, ip: '192.0.2.1' }),
    JSON.stringify({ ...record, userAgent: ['private'] }),
  ]) {
    const result = run(file, input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /invalid|incomplete/i);
    assert.doesNotMatch(result.stderr, /private|192\.0\.2\.1|reach\.json|Error:| at /);
  }
});

test('full weekly bot buckets remain separate from provider labels and require complete daily splits', t => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    ...base, day: new Date(Date.UTC(2026, 11, 12 - i)).toISOString().slice(0, 10), bots,
  }));
  const complete = readReach(fixture(t, rows), report);
  assert.deepEqual(complete.current, {
    homepage: 56, categorized: 21, downloads: 49, bots: { ai: 14, other: 14, unclassified: 28 },
  });
  assert.deepEqual(complete.month.bots, { ai: 60, other: 60, unclassified: 120 });
  delete rows[7].bots;
  const mixed = readReach(fixture(t, rows), report);
  assert.deepEqual(mixed.current, complete.current);
  assert.deepEqual(mixed.previous, { homepage: 56, categorized: 21, downloads: 49 });
  assert.deepEqual(mixed.month, { homepage: 240, categorized: 90, downloads: 210 });
  const html = renderDashboard({ ...report, reach: mixed });
  assert.match(html, /AI crawlers<\/th>\s*<td>14<\/td><td>–<\/td><td>–<\/td>/);
  assert.match(html, /Other bots|Other bot signatures/);
  assert.match(html, /Unclassified<\/th>\s*<td>28<\/td>/);
  assert.match(html, /Vercel categorized as bots<\/th>\s*<td>21<\/td>/);
  assert.match(html, /overlap/i);
  assert.doesNotMatch(html, /human requests|verified people/i);
  const legacy = readReach(fixture(t, rows.map(({bots, ...r}) => r)), report);
  assert.deepEqual(legacy.current, mixed.previous);
  assert.doesNotMatch(renderDashboard({ ...report, reach: legacy }), /AI crawlers/);
});

test('invalid or identifying nested bot data invalidates the private import', t => {
  for (const counts of [
    { ...bots, ai: 3 }, { ...bots, ai: 1 }, { ...bots, ai: -2, other: 6 },
    { ...bots, ai: 0.5, other: 3.5 }, { ...bots, ai: '2' }, { ai: 4, other: 4 },
    { ...bots, userAgent: 'private' }, { ...bots, __extra: true }, null, 'private', [2, 2, 4],
  ]) {
    assert.deepEqual(readReach(fixture(t, [{ ...base, bots: counts }]), report), { unavailable: true });
  }
});

test('a supplied split can complete a week with a known zero-request day, while unsupplied positive days stay unknown', t => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    ...base, day: '2026-12-' + String(12 - i).padStart(2, '0'), homepage: i === 1 ? 0 : 1, categorized: 0,
  }));
  const file = fixture(t, rows);
  const input = rows.slice(0, 7).filter(row => row.homepage)
    .map(({ day }) => JSON.stringify({ day, userAgent: 'OAI-SearchBot/1.0' })).join('\n');
  const result = run(file, input);
  assert.equal(result.status, 0);
  const totals = JSON.parse(result.stdout);
  assert.deepEqual(totals[1].bots, { ai: 0, other: 0, unclassified: 0 });
  assert.ok(!Object.hasOwn(totals[7], 'bots'));
  assert.deepEqual(readReach(fixture(t, totals), report).current.bots, { ai: 6, other: 0, unclassified: 0 });
});
