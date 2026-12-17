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

## Daily checks

The existing production maintenance cron drives the daily GitHub workflows.
The first eligible tick is 09:30 in America/New_York. Each quarter hour
through 10:45 and then the last quarter hour of each hour through 22:45
can recover a missed start for that Eastern day. From 11:45 onward a separate
dispatch checks the completed run. An accepted but invisible or unfinished
run gets an independent audit after 90 minutes, without a second review. GitHub also checks each completion by ID.

The clock accepts the Vercel cron user agent only on the authenticated production
deployment. Install a private GitHub App on Openly-Useful/citewire alone.
Grant Actions read/write and the required read-only metadata. Disable webhooks.
Set the sensitive production variable `CITEWIRE_DISPATCH_APP` to a JSON object
with decimal strings `appId` and `installationId`, and the RSA PEM string
`privateKey` with JSON-escaped newlines. Keep the signing key out of logs,
the repository, previews and the client. Each eligible tick mints a fresh
installation token limited to this repository and Actions write access.
The legacy production credential `CITEWIRE_DISPATCH_TOKEN` applies only when
the App variable is absent. Invalid App settings block dispatch. For a
read-only check, send an authenticated maintenance request with
`x-citewire-clock: app-check`. Expect `app-ready` after token issuance and
both workflow history reads. This check does not dispatch a workflow.
Confirm an actual dispatch separately before retiring the legacy credential.

Keep the matching clock signing key
in the main-only `citewire-agent` environment as `CITEWIRE_CLOCK_KEY`.
Derive the key as lower-case hexadecimal HMAC-SHA256 of `citewire-clock-v1`
with the raw cron secret. Never copy the cron secret to GitHub. The clock signs
the mode and Eastern day. Rehearsals hold AI and use a separate slot.

Each tick checks GitHub history before reserving a private, short-lived Blob
with a conditional write. A timeout is reconciled against run history before
another attempt. Queued, failed and completed executions reserve the day.
Investigate a failed execution before any manual intervention. Do not replay
a possible model request. Grant expiry holds AI and leaves public checks enabled.
No research, dashboard data or credentials are stored in the reservations.
The clock is outside the npm distribution and Community reporting is unchanged.

Use a signed maintenance request with the `x-citewire-clock: rehearsal` header
to test a cutover without running the daily review. Repeat after completion
to exercise independent verification. Inspect the workflow ID, main SHA,
protected steps and verifier result. Keep the previous scheduler until credentials
are configured. To roll back, fence protected jobs, reconcile in-flight runs,
disable Vercel dispatch and restore the previously reviewed GitHub workflows.
