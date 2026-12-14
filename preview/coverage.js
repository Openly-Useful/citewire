// GDELT DOC 2.0, TimelineVolRaw. A single request spans two complete
// periods. Anything longer than a week returns daily, unsmoothed buckets.
import { buildUrl, fetchJson, incompleteResponse, toolJson, toolError } from '../src/providers/util.js';
import { schedule } from '../src/providers/gdelt.js';
import { docsUrl, key } from '../src/providers/gdelt-doc.js';
import { ProviderError, publicProviderError } from '../src/provider-error.js';

const endpoint = 'https://api.gdeltproject.org/api/v2/doc/doc';
const attribution = { name: 'GDELT Project', url: docsUrl };
const dayMs = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const compact = day => day.replaceAll('-', '');
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const inputSchema = {
  type: 'object', additionalProperties: false, required: ['query'],
  properties: {
    query: { type: 'string', minLength: 3, maxLength: 120, description: 'Plain topic phrase without search operators.' },
    domains: { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true,
      items: { type: 'string', maxLength: 120 }, description: 'Exact publisher domains, combined. Omit for all domains.' },
    days: { type: 'integer', enum: [7, 14, 30], default: 7 },
    end: { type: 'string', format: 'date', description: 'Last completed UTC date, default yesterday. Both periods must fit in the last 88 days.' },
  },
};

function plan(args) {
  const today = Math.floor(Date.now() / dayMs) * dayMs;
  const { query, days = 7, end = iso(today - dayMs), domains = [] } = args;
  if (Object.keys(args).some(k => !Object.hasOwn(inputSchema.properties, k)) ||
      typeof query !== 'string' || query.length > 120 || query.trim().length < 3 ||
      !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,\-'’&+]*$/u.test(query) ||
      ![7, 14, 30].includes(days) || typeof end !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(end) ||
      !Array.isArray(domains) || domains.length > 4 || (Object.hasOwn(args, 'domains') && !domains.length) ||
      domains.some(d => typeof d !== 'string' || d.length > 120 || !domain.test(d.toLowerCase()))) return null;
  const last = Date.parse(end);
  const first = last - (days * 2 - 1) * dayMs;
  if (!Number.isFinite(last) || iso(last) !== end || last >= today || first < today - 88 * dayMs) return null;
  const hosts = domains.map(d => d.toLowerCase());
  if (new Set(hosts).size !== hosts.length) return null;
  const filters = hosts.map(d => 'domainis:' + d);
  const scope = filters.length > 1 ? '(' + filters.join(' OR ') + ')' : filters[0];
  const topic = query.trim();
  const term = /^[\p{L}\p{N}]+$/u.test(topic) ? topic : '"' + topic + '"';
  const url = buildUrl(endpoint, {
    query: term + (scope ? ' ' + scope : ''),
    mode: 'timelinevolraw', format: 'json',
    startdatetime: compact(iso(first)) + '000000', enddatetime: compact(end) + '235959',
  });
  return { url, hosts, days, first };
}

// Reuse the live DOC/Context queue, retry holds and full-body deadline.
// Keep a tighter decoded size ceiling for a maximum of 60 daily counts.
function read(fetch, url) {
  async function bounded(target, options) {
    const response = await fetch(target, {
      ...options, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!response.ok || response.redirected || incompleteResponse(response)) {
      response.body?.cancel().catch(() => {});
      throw new ProviderError(response, response.ok ? 'unavailable' : 'http');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > 128 * 1024) throw Error();
      chunks.push(chunk);
    }
    return new Response(Buffer.concat(chunks));
  }
  return schedule(() => fetchJson(url, { fetchImpl: bounded, timeoutMs: 25000 }));
}

function period(rows) {
  const observed = rows.filter(r => r.monitored > 0);
  const complete = observed.length === rows.length;
  const total = key => complete ? observed.reduce((sum, r) => sum + r[key], 0) : null;
  const matched = total('matched'), monitored = total('monitored');
  return { start: rows[0].day, end: rows.at(-1).day, observedDays: observed.length,
    matched, monitored, sharePct: complete ? 100 * matched / monitored : null };
}

function summarize({ timeline }, { first, days, hosts }) {
  if (!Array.isArray(timeline) || timeline.length > 1) throw Error();
  const points = timeline.length ? timeline[0].data : [];
  if (!Array.isArray(points) || points.length > 2 * days) throw Error();
  const daily = Array.from({ length: 2 * days }, (_, i) => ({
    day: iso(first + i * dayMs), matched: null, monitored: null, sharePct: null,
  }));
  const expected = new Map(daily.map(row => [compact(row.day) + 'T000000Z', row]));
  for (const { date, value, norm } of points) {
    const row = expected.get(date);
    if (!row || row.matched !== null || !Number.isSafeInteger(value) || !Number.isSafeInteger(norm) ||
        value < 0 || value > norm || norm > 1e12) throw Error();
    row.matched = value;
    row.monitored = norm;
    row.sharePct = norm ? 100 * value / norm : null;
  }
  const previous = period(daily.slice(0, days)), current = period(daily.slice(days));
  const partial = previous.observedDays + current.observedDays !== daily.length;
  const change = partial ? null : {
    matched: current.matched - previous.matched,
    matchedPct: previous.matched ? 100 * (current.matched - previous.matched) / previous.matched : null,
    sharePoints: current.sharePct - previous.sharePct,
  };
  return { provider: key, attribution, domains: hosts, previous, current, change, partial, daily,
    basis: 'Share is the percentage of all articles monitored by GDELT, even with publisher filters. Missing days or zero denominators prevent a comparison.' };
}

export function coverageTool(config) {
  if (config?.providers?.[key]?.enabled !== true) return null;
  return {
    name: 'citewire.coverage', title: 'Compare news coverage',
    description: 'Send a topic phrase and optional publisher domains to GDELT DOC. Compare matched article counts and shares of all monitored news across equal UTC periods.',
    inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async handler(args) {
      const request = plan(args);
      if (!request) return toolError('Use a plain phrase, optional exact domains and two complete 7, 14 or 30 day periods within the last 88 UTC days.');
      try {
        const data = await read(config.fetch ?? globalThis.fetch, request.url);
        return toolJson(summarize(data, request), attribution);
      } catch (error) {
        return toolError(publicProviderError(error) || 'GDELT coverage is unavailable or invalid.');
      }
    },
  };
}
