import { createHmac } from 'node:crypto';
import { CLIENTS, USAGE_TOOLS, USAGE_MODES, SEARCH_TOOLS, isUsageId } from '../../src/usage.js';
import { choices } from './choices.js';

const shapes = new Map([
  ['visit', ['id','source']],
  ['install', ['id','source','action']],
  ['usage', ['id','tool','client','outcome']],
  ['search', ['provider','outcome']],
  ['feedback', ['role','industry','workflow','gap']]
]);

export function invalid(status=400) {
  throw Object.assign(new Error('Invalid request'), { status });
}
export function exact(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
      Object.keys(obj).length !== keys.length || !keys.every(k => Object.hasOwn(obj,k))) invalid();
}

// Only canonical, finite dimensions cross the storage boundary. Never mix the
// installation and browser namespaces, even if they supply the same UUID.
export function normalize(input, secret) {
  const kind = input?.kind;
  let fields = shapes.get(kind);
  if (!fields) invalid();
  if (kind==='usage') {
    if (Object.hasOwn(input,'mode')) fields=[...fields,'mode'];
    if (input.outcome==='empty' && !SEARCH_TOOLS.includes(input.tool)) invalid();
    if (input.outcome==='unconfigured' && !['search_articles','list_topics'].includes(input.tool)) invalid();
  }
  exact(input, ['kind',...fields]);
  const row = {kind};
  for (const key of fields) {
    const value = input[key];
    if (key === 'id') {
      if (!isUsageId(value)) invalid();
      row.id = createHmac('sha256',secret).update(kind==='usage' ? 'install/' : 'browser/').update(value).digest('hex');
      continue;
    }
    const allowed = key==='mode' ? USAGE_MODES : key==='client' ? CLIENTS : key==='tool' ? USAGE_TOOLS :
      key==='outcome' ? (kind==='search' ? ['success','empty','error'] : ['success','error','empty','unconfigured']) : choices[key];
    if (!allowed.includes(value)) invalid();
    row[key] = value;
  }
  return row;
}
