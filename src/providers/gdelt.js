import { requestGate } from './request-gate.js';
import { buildUrl, fetchJson, resultRows } from './util.js';

// DOC and Context share the same GDELT API host and request budget.
export const schedule = requestGate(5000);

export async function fetchArticles(endpoint, fetchImpl, query, limit, timespan = '24h') {
  const url = buildUrl(endpoint, {
    query, mode: 'artlist', format: 'json', maxrecords: limit, timespan,
  });
  const data = await schedule(() => fetchJson(url, { fetchImpl, timeoutMs: 25000 }));
  return resultRows(data?.articles, undefined, article =>
    typeof article?.title === 'string' && article.title.trim() &&
    typeof article.url === 'string' && /^https?:\/\//i.test(article.url));
}
