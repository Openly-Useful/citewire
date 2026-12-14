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
  return validated(JSON.parse(readFileSync(file, 'utf8')), fields);
}

function validated(rows, keys) {
  if (!Array.isArray(rows) || rows.length > 366) throw Error();
  const days = new Set();
  for (const row of rows) {
    const split = keys.includes('homepage') && Object.hasOwn(row, 'bots');
    exact(row, split ? ['day', ...keys, 'bots'] : ['day', ...keys]);
    if (typeof row.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
        new Date(row.day).toISOString().slice(0, 10) !== row.day || days.has(row.day)) throw Error();
    days.add(row.day);
    if(keys.length===2 && keys.includes('categorized') && row.categorized===null && split) {
      checkCounts(row,['homepage']);
    } else checkCounts(row, keys);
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

// The two independent feeds can arrive at different times. Never infer a
// zero or a complete period when a source has not provided every date.
export function validateFeed(kind, rows) {
  if (kind === 'traffic') return validated(rows,['homepage','categorized']);
  if (kind === 'npm') return validated(rows,['downloads']);
  throw Error('Unknown source');
}

export function distribution(traffic, npm, report) {
  validateFeed('traffic',traffic);
  validateFeed('npm',npm);
  const summary = period => {
    const inPeriod = row => row.day >= period.start && row.day <= period.end;
    const visits = traffic.filter(inPeriod);
    const packs = npm.filter(inPeriod);
    const out = { homepage:null, categorized:null, downloads:null };
    if (visits.length === period.days) {
      out.homepage=totals(visits,['homepage']).homepage;
      if (visits.every(row=>row.categorized!==null)) out.categorized=totals(visits,['categorized']).categorized;
      if (visits.every(row => row.bots)) out.bots=totals(visits.map(row=>row.bots),buckets);
    }
    if (packs.length === period.days) out.downloads=totals(packs,['downloads']).downloads;
    return out;
  };
  return {current:summary(report.current),previous:summary(report.previous),month:summary(report.month),
    through:{traffic:traffic.map(x=>x.day).sort().at(-1)??null,npm:npm.map(x=>x.day).sort().at(-1)??null}};
}
