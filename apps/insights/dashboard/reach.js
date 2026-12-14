// Optional, private import. Only complete windows of daily aggregates qualify.
// Missing inputs do not affect the collector or become zero adoption.
import { readFileSync, statSync } from 'node:fs';
import { exact } from '../events.js';

const fields = ['homepage', 'categorized', 'downloads'];
const buckets = ['ai', 'other', 'unclassified'];

function checkCounts(row, keys) {
  if (keys.some(k => !Number.isSafeInteger(row[k]) || row[k] < 0 || row[k] > 1e12)) throw Error();
}

export function readReachDays(file) {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 131072) throw Error();
  const rows = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(rows) || rows.length > 366) throw Error();
  const days = new Set();
  for (const row of rows) {
    const split = Object.hasOwn(row, 'bots');
    exact(row, split ? ['day', ...fields, 'bots'] : ['day', ...fields]);
    if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
        new Date(row.day).toISOString().slice(0, 10) !== row.day || days.has(row.day)) throw Error();
    days.add(row.day);
    checkCounts(row, fields);
    if (row.categorized > row.homepage) throw Error();
    if (split) {
      exact(row.bots, buckets);
      checkCounts(row.bots, buckets);
      if (row.bots.ai + row.bots.other + row.bots.unclassified !== row.homepage) throw Error();
    }
  }
  return rows;
}

function totals(rows, keys) {
  return Object.fromEntries(keys.map(key => [key, rows.reduce((n, r) => n + r[key], 0)]));
}

export function readReach(file, report) {
  try {
    const rows = readReachDays(file);
    function sum(period) {
      const window = rows.filter(r => r.day >= period.start && r.day <= period.end);
      if (window.length !== period.days) return null;
      const result = totals(window, fields);
      if (window.every(r => r.bots)) result.bots = totals(window.map(r => r.bots), buckets);
      return result;
    }
    return { current: sum(report.current), previous: sum(report.previous), month: sum(report.month) };
  } catch {
    return { unavailable: true };
  }
}
