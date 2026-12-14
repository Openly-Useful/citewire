import { validateFeed } from '../apps/insights/dashboard/reach.js';
// Inject the server-side @vercel/blob namespace. Only the caller's trusted
// configuration chooses a namespace. Production and smoke tests never overlap.
import { createHmac } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { normalize, invalid } from '../apps/insights/events.js';
import { dayOf, shift } from '../apps/insights/ledger.js';

const limit = 5000;
const validDay = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && shift(d, 0) === d;
const unavailable = () => invalid(503);

export function openHostedLedger({ store, secret, clock = () => new Date(), prefix = 'citewire' }) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret) ||
      typeof prefix !== 'string' || !/^[a-z0-9-]{1,48}$/.test(prefix)) {
    throw Error('Invalid ledger configuration');
  }
  const settings = prefix + '/v1/settings.json';
  const folder = prefix + '/v1/day/';
  const filename = d => folder + d + '.json';
  const sign = (name, data) => createHmac('sha256', secret)
    .update(name + '\n' + JSON.stringify(data)).digest('hex');

  function current(day) {
    if (!validDay(day) || day !== dayOf(clock())) unavailable();
  }

  async function read(name) {
    try {
      // Request the original representation. Compressed responses can carry
      // a weak ETag and no size, so they cannot safely guard a later PUT.
      const get = () => store.get(name, { access: 'private', useCache: false,
        headers: { 'accept-encoding': 'identity' } });
      let file;
      try { file = await get(); }
      catch (error) {
        // A single repeat for a temporary read failure is safe. A failed
        // signature check, authorization failure or uncertain PUT never retries.
        const temporary = ['BlobServiceNotAvailable','BlobUnknownError'].some(k =>
          typeof store[k] === 'function' && error instanceof store[k]);
        if (!temporary) throw error;
        await wait(40);
        file = await get();
      }
      if (file === null) return null;
      if (file.statusCode !== 200 || !file.blob?.etag || file.blob.size > 2 * 1024 * 1024) unavailable();
      const { data, mac } = await new Response(file.stream).json();
      if (mac !== sign(name, data)) unavailable();
      return { data, etag: file.blob.etag };
    } catch { unavailable(); }
  }

  function write(name, data, etag) {
    return store.put(name, JSON.stringify({ data, mac: sign(name, data) }), {
      access: 'private', addRandomSuffix: false, contentType: 'application/json',
      // Scheduled UTC cleanup normally removes the day first. A storage
      // deadline also protects it if the deployment is later rolled back.
      ...(name !== settings ? { ttlDays: 90 } : {}),
      ...(etag ? { ifMatch: etag } : { allowOverwrite: false })
    });
  }

  // Create only an empty seed so an ambiguous initial PUT can be reconciled
  // without ever repeating the user's event. All appends require an ETag.
  async function seed(name, initial) {
    const prior = await read(name);
    if (prior) return prior;
    try {
      const { etag } = await write(name, initial);
      if (etag) return { data: initial, etag };
    } catch { /* another instance may have created it */ }
    return await read(name) ?? unavailable();
  }

  async function files() {
    const rows = new Map();
    const cursors = new Set();
    let cursor;
    do {
      const page = await store.list({ prefix: folder, cursor }).catch(unavailable);
      for (const { pathname, etag } of page.blobs) {
        const day = pathname.slice(folder.length, -5);
        if (validDay(day) && filename(day) === pathname) rows.set(day, { day, etag });
      }
      if (!page.hasMore) break;
      cursor = page.cursor;
      if (!cursor || cursors.has(cursor)) unavailable();
      cursors.add(cursor);
    } while (true);
    return [...rows.values()].sort((a, b) => a.day.localeCompare(b.day));
  }

  // A small permanent marker prevents key rotation from splitting cohorts
  // even when the current UTC day has no file yet.
  let started;
  async function since(today, create) {
    if (started) return started;
    let marker = await read(settings);
    if (!marker && (await files()).length) marker = await read(settings) ?? unavailable();
    if (!marker && create) marker = await seed(settings, { since: today });
    if (!marker) return today;
    if (!validDay(marker.data.since) || marker.data.since > today) unavailable();
    started = marker.data.since;
    return started;
  }

  async function update(day, apply) {
    current(day);
    await since(day, true);
    const name = filename(day);
    let file = await seed(name, { hours: 0, limited: false, events: [] });
    for (let attempt = 0; attempt < 6; attempt++) {
      current(day);
      if (!apply(file.data)) return;
      try {
        await write(name, file.data, file.etag);
        return;
      } catch (error) {
        // A failed ETag precondition definitively did not append. Do not
        // retry timeouts or unknown failures, which may have committed.
        if (!store.BlobPreconditionFailedError || !(error instanceof store.BlobPreconditionFailedError) ||
            attempt === 5) unavailable();
        await wait(5 + Math.random() * 5 * (2 ** attempt));
        file = await read(name) ?? unavailable();
      }
    }
  }

  // Independent source snapshots contain aggregate days only. Conditional
  // replacement prevents a stalled import from overwriting a newer snapshot.
  async function snapshot(kind) {
    validateFeed(kind,[]);
    const name=prefix+'/v1/reach/'+kind+'.json';
    const file=await read(name);
    const today=dayOf(clock());
    const cutoff=shift(today,-89);
    const rows=validateFeed(kind,file?.data ?? []).filter(r=>r.day>=cutoff && r.day<today);
    return {name,rows,today,etag:file?.etag};
  }

  return {
    // Aggregate server requests in a namespace separate from opted-in events.
    async countRequest(bucket, date = dayOf(clock())) {
      if(prefix!=='homepage'||!['ai','other','unclassified'].includes(bucket)) invalid();
      await update(date, data=>{
        data.counts??={ai:0,other:0,unclassified:0};
        if(data.limited)return false;
        data.counts[bucket]++;
        if(Object.values(data.counts).reduce((a,b)=>a+b,0)>=limit)data.limited=true;
        return true;
      });
    },
    async progress(day) {
      current(day);
      if(prefix!=='homepage')invalid();
      const data=(await read(filename(day)))?.data;
      return {...(data?.counts??{ai:0,other:0,unclassified:0}),limited:Boolean(data?.limited)};
    },
    async completed(day) {
      const today=dayOf(clock());
      if(prefix!=='homepage'||!validDay(day)||day>=today||day<shift(today,-89))return null;
      const data=(await read(filename(day)))?.data;
      if(!data || data.limited || data.hours!==0xffffff)return null;
      const bots=data.counts??{ai:0,other:0,unclassified:0};
      return {day,homepage:bots.ai+bots.other+bots.unclassified,categorized:null,bots};
    },
    async feed(kind) { return (await snapshot(kind)).rows; },
    async saveFeed(kind,incoming) {
      validateFeed(kind,incoming);
      const {name,rows,today,etag}=await snapshot(kind);
      if (!incoming.length || incoming.some(r=>r.day>=today || r.day<shift(today,-89))) invalid();
      const merged=new Map(rows.map(r=>[r.day,r]));
      for (const row of incoming) merged.set(row.day,row);
      const next=[...merged.values()].sort((a,b)=>a.day.localeCompare(b.day));
      current(today);
      if (JSON.stringify(next)!==JSON.stringify(rows)) await write(name,next,etag);
      return next;
    },
    async record(input, date = dayOf(clock())) {
      const event = normalize(input, secret);
      await update(date, data => {
        if (data.events.length >= limit) {
          throw Object.assign(new Error('Daily event limit'), { status: 429, resetAt: Date.parse(shift(date, 1)) });
        }
        data.events.push(event);
        if (data.events.length === limit) data.limited = true;
        return true;
      });
    },

    async observe(instant = clock(), limited = false) {
      const mask = 1 << instant.getUTCHours();
      await update(dayOf(instant), data => {
        if ((data.hours & mask) && (!limited || data.limited)) return false;
        data.hours |= mask;
        data.limited ||= Boolean(limited);
        return true;
      });
    },

    async reportInput(today, end) {
      current(today);
      const cutoff = shift(today, -89);
      if (!validDay(end) || end < cutoff || end > today) invalid();
      const start = await since(today, false);
      const days = (await files()).filter(({ day }) => day >= cutoff && day <= end);
      const month = shift(end, -29);
      const firstSuccessDays = new Map(), coverage = {}, events = [];
      // Fetch bounded batches in parallel, then process in chronological order.
      for (let i = 0; i < days.length; i += 5) {
        const batch = days.slice(i, i + 5);
        const pages = await Promise.all(batch.map(({ day }) => read(filename(day))));
        for (const [index, { day }] of batch.entries()) {
          const { data } = pages[index] ?? unavailable();
          coverage[day] = data.hours === 0xffffff && !data.limited ? 'full' : 'partial';
          for (const event of data.events) {
            if (day >= month) events.push({ day, ...event });
            else if (event.kind === 'usage' && event.outcome === 'success' && !firstSuccessDays.has(event.id)) {
              firstSuccessDays.set(event.id, day);
            }
          }
        }
      }
      current(today);
      return { since: start > cutoff ? start : cutoff, end, coverage, events, firstSuccessDays };
    },

    async purge(today = dayOf(clock())) {
      current(today);
      await since(today, false);
      const cutoff = shift(today, -89);
      let removed = 0;
      for (const { day, etag } of await files()) {
        if (day >= cutoff) break;
        current(today);
        if (!etag) unavailable();
        await store.del(filename(day), { ifMatch: etag }).catch(unavailable);
        removed++;
      }
      return removed;
    }
  };
}
