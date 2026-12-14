import { choices } from '../choices.js';
import { CLIENTS, SEARCH_TOOLS, USAGE_MODES, USAGE_TOOLS } from '../../../src/usage.js';

const allowed = { ...choices, client: CLIENTS, tool: USAGE_TOOLS, mode: USAGE_MODES,
  outcome: ['success', 'empty', 'unconfigured', 'error'] };

// Earlier reporters treated empty and unconfigured searches as successes.
// The result-aware reporter always supplies a valid mode, including unknown.
function hasResults(event) {
  return event.kind === 'usage' && event.outcome === 'success' &&
    USAGE_MODES.includes(event.mode) && SEARCH_TOOLS.includes(event.tool);
}

// Inputs are validated, day-bucketed collector events. IDs never leave this module.
const DAY = 86_400_000;
const iso = (time) => new Date(time).toISOString().slice(0, 10);
const shift = (day, offset) => iso(Date.parse(day) + offset * DAY);

function checkDay(day) {
  if (typeof day !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(day)
    || !Number.isFinite(Date.parse(day)) || iso(Date.parse(day)) !== day) {
    throw new RangeError('Expected a UTC calendar date in YYYY-MM-DD format.');
  }
  return day;
}

function mix(events, kind, field, group = value => value) {
  const counts = new Map();
  for (const event of events) {
    if (event.kind !== kind) continue;
    const value = event[field];
    const label = allowed[field].includes(value) ? group(value) : 'unknown';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function breakdowns(events) {
  return {
    sources: mix(events, 'visit', 'source'),
    installSources: mix(events, 'install', 'source'),
    actions: mix(events, 'install', 'action'),
    playground: mix(events, 'search', 'provider'),
    searchOutcomes: mix(events, 'search', 'outcome'),
    tools: mix(events, 'usage', 'tool'),
    providers: mix(events, 'usage', 'tool', tool => tool.includes('.') ? tool.split('.')[0] : 'community'),
    clients: mix(events, 'usage', 'client'),
    outcomes: mix(events, 'usage', 'outcome'),
    modes: mix(events, 'usage', 'mode'),
    researchModes: mix(events.filter(hasResults), 'usage', 'mode'),
    roles: mix(events, 'feedback', 'role'),
    industries: mix(events, 'feedback', 'industry'),
    workflows: mix(events, 'feedback', 'workflow'),
    gaps: mix(events, 'feedback', 'gap'),
  };
}

// Only the standalone, historical API infers coverage from a start date.
// With collector samples, an absent date is unknown, never a measured zero.
function periodCoverage(since, coverage, end, days) {
  if (coverage === undefined && since == null) return { covered: null, partial: null, missing: null };
  let covered = 0, partial = 0;
  for (let i = 0; i < days; i++) {
    const day = shift(end, -i);
    if (since != null && day < since) break;
    const state = coverage === undefined ? 'full' : coverage?.[day];
    if (state === 'full') covered++;
    if (state === 'partial') partial++;
  }
  return { covered, partial, missing: days - covered - partial };
}

// The first observed day need not be the earliest. Only distinct days matter.
function activityDays() {
  const first = new Map(), repeat = new Set();
  return {
    first, repeat,
    record(id, day) {
      if (!first.has(id)) first.set(id, day);
      else if (first.get(id) !== day) repeat.add(id);
    },
  };
}

function summarize(events, first, since, end, days, coverage) {
  const start = shift(end, 1 - days);
  const visits = new Set(), installs = new Set(), active = new Set();
  const nonHealth = activityDays(), research = activityDays();
  const result = { start, end, days, ...periodCoverage(since, coverage, end, days), visits: 0, installs: 0, searches: 0, searchSuccess: 0,
    calls: 0, successfulCalls: 0, researchCalls: 0, feedback: 0 };
  for (const event of events) {
    const { kind, day, id, outcome } = event;
    if (day < start || day > end) continue;
    if (kind === 'visit') {
      result.visits++;
      if (id) visits.add(id);
    } else if (kind === 'install') {
      result.installs++;
      if (id) installs.add(id);
    } else if (kind === 'search') {
      result.searches++;
      if (outcome === 'success') result.searchSuccess++;
    } else if (kind === 'usage') {
      result.calls++;
      if (outcome === 'success') {
        result.successfulCalls++;
        if (hasResults(event)) {
          result.researchCalls++;
          if (id) research.record(id, day);
        }
        if (id) {
          active.add(id);
          if (event.tool !== 'get_health') nonHealth.record(id, day);
        }
      }
    } else if (kind === 'feedback') {
      result.feedback++;
    }
  }
  return { ...result, visitors: visits.size, intenders: installs.size, active: active.size,
    nonHealth: nonHealth.first.size, healthOnly: active.size - nonHealth.first.size,
    repeatNonHealth: nonHealth.repeat.size,
    researchInstallations: research.first.size, repeatResearch: research.repeat.size,
    firstSuccess: [...active].filter(id => first.get(id) >= start).length };
}

// Shift the entire reporting week so every eligible installation has had
// exactly the same chance to return. A later or earlier call doesn't count.
function cohort(lag, current, since, first, week, coverage) {
  const start = shift(current.start, -lag), end = shift(current.end, -lag);
  const span = lag + current.days;
  if (periodCoverage(since, coverage, current.end, span).covered !== span) {
    return { lag, start, end, eligible: null, returned: null };
  }
  let eligible = 0;
  for (const day of first.values()) if (day >= start && day <= end) eligible++;
  const returned = new Set();
  const target = new Map();
  for (const { kind, id, day, outcome } of week) {
    if (kind !== 'usage' || outcome !== 'success' || !id) continue;
    if (!target.has(day)) target.set(day, shift(day, -lag));
    if (first.get(id) === target.get(day)) returned.add(id);
  }
  return { lag, start, end, eligible, returned: returned.size };
}

export function buildReport(events, { end = iso(Date.now() - DAY), since = null, coverage, firstSuccessDays } = {}) {
  checkDay(end);
  if (since != null) checkDay(since);
  // The ledger passes ownership of its per-read map of pre-window successes.
  const first = firstSuccessDays ?? new Map();
  // Check each calendar day once even at the ledger's daily event limit.
  const checked = new Set();
  const retained = events.filter(({ day }) => {
    if (!checked.has(day)) checked.add(checkDay(day));
    return day <= end && (since == null || day >= since);
  });
  for (const { day, kind, outcome, id } of retained) {
    if (kind === 'usage' && outcome === 'success' && id && (!first.has(id) || day < first.get(id))) first.set(id, day);
  }
  const monthStart = shift(end, -29);
  const recent = retained.filter(event => event.day >= monthStart);
  const current = summarize(recent, first, since, end, 7, coverage);
  const week = recent.filter(event => event.day >= current.start);
  return {
    end, since, current,
    previous: summarize(recent, first, since, shift(end, -7), 7, coverage),
    month: summarize(recent, first, since, end, 30, coverage),
    retention: [7, 30].map(lag => cohort(lag, current, since, first, week, coverage)),
    daily: Array.from({ length: 7 }, (_, i) => summarize(week, first, since, shift(current.start, i), 1, coverage)),
    breakdowns: breakdowns(week),
  };
}
