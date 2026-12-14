// Local-only CLI. Stdin is one {day, userAgent} per successful homepage
// request. Stdout contains only validated reach rows with daily counts.
import { exact } from '../events.js';
import { readReachDays } from './reach.js';

// Product tokens are self-declared. A browser UA, an assistant's user-triggered
// fetch and an unfamiliar crawler all remain unclassified by these rules.
const ai = /(?:^|[\s;(])(?:GPTBot|OAI-SearchBot|ClaudeBot|Claude-SearchBot|PerplexityBot|anthropic-ai|cohere-ai)(?=$|[\s/;)])/i;
const other = /(?:^|[\s;(])(?:Googlebot(?:-Image|-News|-Video)?|GoogleOther|bingbot|BingPreview|DuckDuckBot|YandexBot|Baiduspider|Slurp|Applebot|CCBot|AhrefsBot|SemrushBot|MJ12bot|PetalBot|facebookexternalhit|Twitterbot|LinkedInBot|Discordbot|TelegramBot|Slackbot(?:-LinkExpanding)?|UptimeRobot)(?=$|[\s/;)])/i;

async function aggregate(rows, stream) {
  const byDay = new Map(rows.map(row => [row.day, row]));
  const updated = new Set();
  function add(line) {
    if (line.length > 16384) throw Error();
    const record = JSON.parse(line);
    exact(record, ['day', 'userAgent']);
    const { day, userAgent } = record;
    const row = byDay.get(day);
    if (!row || (userAgent !== null && typeof userAgent !== 'string')) throw Error();
    if (!updated.has(day)) {
      row.bots = { ai: 0, other: 0, unclassified: 0 };
      updated.add(day);
    }
    const key = ai.test(userAgent) ? 'ai' : other.test(userAgent) ? 'other' : 'unclassified';
    row.bots[key]++;
  }

  // Bound the pending line even when the input has no newline. Only daily
  // counts survive iteration and nothing is printed until all totals match.
  let pending = '';
  for await (const chunk of stream.setEncoding('utf8')) {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    if (pending.length > 16384) throw Error();
    for (const line of lines) add(line);
  }
  if (pending) add(pending);
  if (!updated.size) throw Error();
  for (const day of updated) {
    const { homepage, bots } = byDay.get(day);
    if (bots.ai + bots.other + bots.unclassified !== homepage) throw Error();
  }
  // A known zero-request day cannot have an input line. No other missing
  // day can be inferred from the request stream.
  for (const row of rows) {
    if (row.homepage === 0) row.bots = { ai: 0, other: 0, unclassified: 0 };
  }
  return rows;
}

try {
  if (process.argv.length !== 3) throw Error();
  const rows = await aggregate(readReachDays(process.argv[2]), process.stdin);
  process.stdout.write(JSON.stringify(rows) + '\n');
} catch {
  // JSON and filesystem errors can contain raw input and private paths.
  process.stderr.write('Invalid or incomplete input. Expected bots.js REACH_FILE < homepage.ndjson\n');
  process.exitCode = 1;
}
