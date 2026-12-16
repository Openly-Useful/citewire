# Hosted weekly report

This optional Vercel project is separate from the dependency-free Community package. Set the project root to `hosting`, use a patched Node 24.x runtime and allow imports from the parent repository. The build reads the shared site, server, provider and dashboard modules directly. The production branch must contain this directory. Deploy reviewed commits and keep the last working deployment available for rollback.

## Server configuration

Connect a private Vercel Blob store and use distinct, random 64-character hexadecimal values for the server-only production variables `CITEWIRE_ID_KEY`, `CITEWIRE_REPORT_KEY` and `CRON_SECRET`. Keep the ID key stable. Changing it breaks signature checks and installation continuity. Never supply production credentials to a preview. A reviewed Europe PMC deployment can set `CITEWIRE_PLAYGROUND=europepmc`. That choice has no effect on Community providers.

Use HTTPS on citewire.org. Both `/weekly` and `/weekly.json` require the owner login and the report key. `/api/status` shows current UTC day counts, including the homepage limit indicator. The weekly report uses completed days. Validate that a GET to the homepage increments the appropriate server counter, HEAD leaves it unchanged, and the private routes return 401 when signed out.

## Operations

- `/api/maintain` runs every 15 minutes with scheduler authentication. It records hourly coverage, expires old data, and rolls the previous UTC day's homepage totals into the private report. A day must have all 24 hours sampled. A limited or incomplete day stays missing. The first deployment day is generally partial.
- `/api/downloads` checks the public npm daily download series at up to four scheduled times per day. The next slot checks again if yesterday is missing, the series has gaps, or either of the last two completed UTC days shows zero. For those two days a temporary zero cannot replace a positive count. Older days accept all npm corrections. A zero stays zero unless npm supplies a correction. Counts are downloaded separately from website metrics. Both feeds keep up to 89 completed days. An incomplete window shows a dash for that source.
- Homepage GETs increment server counters using three broad user-agent categories. No user-agent string, network address or identifying cookie is stored in these counters. The website activities and Community tool calls have independent opt-in controls. Server counters are best effort. A crawler label is self-declared, an unclassified request may be automated, and one visitor can make several requests.
- Vercel verification counts come from historical Observability exports when present. They overlap with the server's signature categories. Do not add the two counts. The live classifier needs no account token. The application caps homepage writes at 120 per worker per minute and 5,000 per UTC day. Check deployment logs for missed writes and job failures.
- Run `npm ci --ignore-scripts` in this directory, then `node build.mjs`. From the repository root run `npm test`. Verify the production target, cron definitions, credentials and dashboard readback after every promotion. A rollback should retain the private store and its deletion schedule.
