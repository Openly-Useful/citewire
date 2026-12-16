// src/providers/util.js — shared helpers for every provider module.
//
// These are deliberately local copies of the core's result shapes rather than
// imports from src/core. The providers are written in parallel to the core and
// must not depend on it at authoring time; keeping the tiny helpers here lets
// each provider module stand alone. The shapes are identical to the core's
// toolJson / toolError so results drop straight onto the MCP wire.

import { ProviderError } from '../provider-error.js';

const PROJECT_URL = 'https://github.com/Openly-Useful/citewire';

export function citewireUserAgent(mailto) {
  const contact = mailto ? `; mailto:${mailto}` : '';
  return `citewire/0.3.2 (+${PROJECT_URL}${contact})`;
}

const USER_AGENT = citewireUserAgent();

// A successful tool result. structuredContent carries the machine-readable
// payload; content mirrors it as text for clients that only read text blocks.
export function toolJson(payload, textAttribution) {
  const content = [{ type: 'text', text: JSON.stringify(payload) }];
  if (textAttribution) {
    content.push({
      type: 'text',
      text: `Attribution: ${textAttribution.name} (${textAttribution.url})`,
    });
  }
  return {
    content,
    structuredContent: payload,
    isError: false,
  };
}

// A tool-level failure the agent caller can read and recover from. Never a
// protocol error.
export function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

// Clamp a caller-supplied limit into [1, max] with a default. Every tool caps
// its own result size so responses stay agent-sized.
export function clampLimit(limit, def = 10, max = 25) {
  const n = Number(limit);
  if (!Number.isFinite(n)) return def;
  return Math.max(1, Math.min(max, Math.floor(n)));
}

// An accepted job or HTML challenge is not a completed JSON search.
export function incompleteResponse(response) {
  return response.status === 202 || /^text\/html\b/i.test(response.headers?.get?.('content-type') || '');
}

export async function fetchJson(url, options = {}) {
  const text = await fetchText(url, { ...options, json: true });
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ProviderError({}, /^\s*</.test(text) ? 'unavailable' : 'invalid');
  }
  if (data?.error || data?.status === 'error') throw new ProviderError({}, 'invalid');
  return data;
}

// Abort native fetch through the last byte. Race the entire operation too:
// an injected transport or synthetic response body can ignore the signal.
export async function fetchText(url, { fetchImpl, timeoutMs = 15000, headers, json = false } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new ProviderError({}, 'timeout'));
      controller.abort();
    }, timeoutMs);
  });
  async function read() {
    const res = await doFetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, ...(json && { Accept: 'application/json' }), ...headers },
    });
    if (!res.ok || (json && incompleteResponse(res))) {
      const failure = new ProviderError(res, res.ok ? 'unavailable' : 'http');
      res.body?.cancel?.().catch(() => {});
      throw failure;
    }
    return res.text();
  }
  try {
    return await Promise.race([read(), deadline]);
  } catch (error) {
    if (error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT' || error?.name === 'TimeoutError') {
      throw new ProviderError({}, 'timeout');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// Only a real results array can attest to an empty search. Some APIs omit
// their list when they explicitly report a zero total.
export function resultRows(rows, total, valid) {
  const zero = total === 0 || total === '0';
  if (zero && rows === undefined) return [];
  if (!Array.isArray(rows) || (total !== undefined && zero !== (rows.length === 0))) {
    throw new ProviderError({}, 'invalid');
  }
  const usable = rows.filter(valid);
  if (rows.length && !usable.length) throw new ProviderError({}, 'invalid');
  return usable;
}

// Build a URL with query params, dropping null/undefined values.
export function buildUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params || {})) {
    if (v === null || v === undefined) continue;
    u.searchParams.set(k, String(v));
  }
  return u.toString();
}
