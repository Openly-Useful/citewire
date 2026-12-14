import { DatabaseSync } from 'node:sqlite';
import { createHmac } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { normalize, invalid } from './events.js';

export const dayOf = d => d.toISOString().slice(0,10);
export const shift = (day,n) => dayOf(new Date(Date.parse(day) + n*86400000));
const dailyLimit = 5000;
const allHours = (1 << 24) - 1;

// One service on a persistent, private volume. Reject accidental key rotation
// so the same install cannot silently turn into two reporters.
export function openLedger(file, secret, today) {
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS settings (slot INTEGER PRIMARY KEY, since TEXT, keycheck TEXT);
    CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_by_day ON events(day);
    CREATE TABLE IF NOT EXISTS observations (day TEXT PRIMARY KEY, hours INTEGER, limited INTEGER);`);
  const check=createHmac('sha256',secret).update('CiteWire ledger').digest('hex');
  db.prepare('INSERT OR IGNORE INTO settings VALUES(1,?,?)').run(today,check);
  const {since,keycheck}=db.prepare('SELECT * FROM settings WHERE slot=1').get();
  if (keycheck!==check) {
    db.close();
    throw new Error('This ledger requires its original ID key.');
  }
  const purge=db.prepare('DELETE FROM events WHERE day < ?');
  const purgeSamples=db.prepare('DELETE FROM observations WHERE day < ?');
  const sample=db.prepare(`INSERT INTO observations VALUES (?,?,?)
    ON CONFLICT(day) DO UPDATE SET hours=hours | excluded.hours, limited=limited | excluded.limited`);
  const samples=db.prepare('SELECT * FROM observations WHERE day <= ?');
  const insert=db.prepare('INSERT INTO events VALUES (?,?)');
  const rows=db.prepare('SELECT data FROM events WHERE day=?');
  const early=db.prepare(`SELECT json_extract(data,'$.id') AS id FROM events WHERE day=?
    AND json_extract(data,'$.kind')='usage' AND json_extract(data,'$.outcome')='success'`);
  let cutoff;
  let day;
  let count;
  function maintain(date) {
    if (day===date) return;
    cutoff=shift(date,-89);
    purge.run(cutoff);
    purgeSamples.run(cutoff);
    count=db.prepare('SELECT count(*) AS n FROM events WHERE day=?').get(date).n;
    day=date;
  }
  function metadata(date,end) {
    maintain(date);
    const coverage={};
    for (const row of samples.all(end)) {
      coverage[row.day]=row.hours===allHours && !row.limited ? 'full' : 'partial';
    }
    return {since:since>cutoff ? since : cutoff,coverage};
  }
  function observe(instant,limited=false) {
    const date=dayOf(instant);
    maintain(date);
    sample.run(date,1<<instant.getUTCHours(),Number(limited || count>=dailyLimit));
  }
  maintain(today);
  return {
    maintain, observe,
    record(input,date) {
      const event=normalize(input,secret);
      maintain(date);
      if (count>=dailyLimit) {
        throw Object.assign(new Error('Daily event limit'),{status:429,resetAt:Date.parse(shift(date,1))});
      }
      insert.run(date,JSON.stringify(event));
      count++;
      if (count===dailyLimit || count===1) sample.run(date,0,Number(count===dailyLimit));
    },
    read(date,end=date) {
      const meta=metadata(date,end);
      const events=[];
      for(let d=meta.since;d<=end;d=shift(d,1)) {
        for(const row of rows.iterate(d)) events.push({day:d,...JSON.parse(row.data)});
      }
      return {...meta,events};
    },
    // Read one bounded day per turn so the public server keeps serving requests.
    // Older days are needed only for each installation's first observed success.
    async reportInput(date,end) {
      const meta=metadata(date,end);
      const month=shift(end,-29);
      const firstSuccessDays=new Map();
      const events=[];
      for(let d=meta.since;d<=end;d=shift(d,1)) {
        if (d<month) {
          for (const row of early.iterate(d)) {
            if (!firstSuccessDays.has(row.id)) firstSuccessDays.set(row.id,d);
          }
        } else {
          for(const row of rows.iterate(d)) events.push({day:d,...JSON.parse(row.data)});
        }
        await yieldTurn();
        if (cutoff>meta.since) invalid(503);
      }
      return {...meta,end,events,firstSuccessDays};
    },
    close:()=>db.close()
  };
}
