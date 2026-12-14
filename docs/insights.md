# CiteWire adoption and feedback

Community 0.3.0 supports opt-in reporting. The following instructions describe
the standalone Node deployment with a private SQLite volume. A static site
alone cannot collect reports. See the [major change process](governance.md#major-changes)
for future changes to telemetry. Publication and deployment are separate decisions.
The existing static site stays usable without a collector. Only the new
service renders the interactive website, mounted at the same origin.

## What gets measured

| Surface | Choice | Stored data |
|---|---|---|
| Website | Unchecked by default. Consent expires after 30 days. | Day, keyed browser ID, broad referrer category and page visit or setup action (guide, copy or npm) |
| Search playground | Searches work without analytics. Optional site measurement applies. | Day, provider, success with a link, empty result or error |
| Feedback | Submit a separate form | Day, role, industry, workflow and gap from fixed choices. No contact details, free text or browser ID |
| Community | An operator supplies both an explicit switch and a persistent random UUIDv4 | Day, keyed installation ID, client category, usage mode, approved tool and outcome (success, empty, unconfigured or error) |

The service never saves raw referrers, search strings, article metadata, tool
arguments, result bodies, upstream errors or network addresses in the ledger.
A search goes to the requested provider. Both the origin and upstream provider
can see the request. Keep sensitive information out. Configure infrastructure
logs to exclude bodies, authorization headers, referrers and query strings.
A hashed identifier still links events. Browser and installation IDs use
separate HMAC namespaces. The two groups cannot form a person-level funnel.

The browser removes its local ID on withdrawal. Expired IDs are ignored and
removed on next access. Global Privacy Control and Do Not Track disable website
measurement. They do not block a deliberate feedback submission.
For Community, see [the opt-in and withdrawal instructions](../README.md#optional-reporting-in-030).
For a host integration, setting the original usage object's enabled field
to false stops future and queued sends. Already transmitted events age out.
Four best-effort reports may be in flight per instance. There is no retry
or disk queue. A busy client or unavailable collector can undercount usage.

## Hosted reporting

The [Vercel deployment](../hosting/README.md) serves a prebuilt homepage
through a function. Each successful production homepage GET increments a
daily count for a recognized AI crawler, another recognized bot or an
unclassified user agent. These aggregate server counts contain no raw user
agents, addresses, cookies or visitor IDs. They are separate from optional
browser activity and Community reporting. Imported Vercel verification counts
can overlap with these categories. Neither method establishes a human count.

## Run locally

Use one patched Node.js 24 LTS or newer supported LTS process with a private
writable disk. No third-party install or cloud account is required. The service
also runs on patched Node 22 from 22.13. This example uses an empty local ledger.
Keep the two key values stable for subsequent runs and outside the repository.

```sh
umask 077
mkdir -p "$HOME/.local/share/citewire"
export CITEWIRE_DB="$HOME/.local/share/citewire/insights.db"
export CITEWIRE_ID_KEY="$(openssl rand -hex 32)"
export CITEWIRE_REPORT_KEY="$(openssl rand -hex 32)"
npm run insights
```

Open [the local site](http://127.0.0.1:8787/) and
[the weekly report](http://127.0.0.1:8787/weekly). The username is
`owner` and the password is the report key. Use an isolated browser session
and close it to clear saved HTTP authentication. Never put the key in a URL.
The ID key protects linkage across restarts. Opening an existing database
with a different ID key fails. Use a new empty database to start a new series.

The playground starts offline. To enable specific reviewed sources, set
`CITEWIRE_PLAYGROUND=europepmc,dblp` before startup or choose either name alone.
Review [provider rules](providers.md) first. The service uses fixed destinations,
no credentials, no redirects, five results maximum, 120 characters per query,
512 KiB per response and a 24 second upstream timeout. It allows two concurrent
searches, 20 attempts per minute and respects the Community dblp request gate.
The service honors provider retry delays separately per upstream, including
queued requests. These settings never enable providers in Community clients.

## Weekly report

The authenticated HTML and JSON endpoints are `/weekly` and `/weekly.json`.
They calculate on demand through yesterday UTC. Append `?end=YYYY-MM-DD`
to select a completed day in the last 89 days. The dashboard compares the
seven days ending then with the prior seven and a rolling 30 days. No email,
scheduler or public dashboard is created. To export a local synthetic example,
run `node apps/insights/preview.js > weekly-demo.html` outside the public site.

To compare distribution with reporting, optionally set CITEWIRE_REACH_FILE
to an absolute private JSON file outside the web root. Each row represents
a complete UTC day of npm downloads, successful homepage GETs and the subset
assigned a bot category by Vercel. Exclude unknown and empty categories.
Export at most 366 unique daily rows, with no identifiers. For example,

```json
[{"day":"2026-01-01","downloads":12,"homepage":25,"categorized":3}]
```

Replace the file atomically after each export. The report reads it on demand.
Incomplete windows show a dash. Invalid files leave all local metrics available.
Weekly windows need 7, 14 and 30 consecutive days for all three columns. A
Vercel category is a partial classification. Unclassified requests can be bots.

For an optional local crawler split, follow the [private import guide](product-guide.md#optional-private-bot-breakdown).
The split and Vercel counts overlap. Unclassified traffic may be automated.

Repeat research requires a reporting installation to return search results
on two or more distinct UTC dates. Empty searches, disabled catalogs, failures,
exports and health checks cannot count toward it. Older reports without the
mode field lack reliable result information and are excluded from this measure.
Current clients send unknown when the operator supplies no usage mode.
Modes are self-reported and scheduled work can count toward repeat research.

Operational metrics include successful health checks. The broader repeat
non-health metric requires another successful tool on at least two UTC dates.
Earlier clients could count empty searches as successes in these metrics.
Active means a reporting installation with a success. First means
first success visible in retained history. D7 and D30 count another success on
that exact UTC day, once per eligible installation. Incomplete cohorts show
insufficient history. A new ID or expired history can restart a cohort. Public
event submissions are unverified. Neither a setup action nor a report proves
a unique human or customer. Browser analytics and feedback are self-selected.

Every 15 minutes the service marks the current UTC hour in a local bitmap.
A full day requires all 24 hours and no observed collection cap. Brief outages
and client-side drops can go undetected. A two-week comparison requires 14
full dates. D7 and D30 require 14 and 37 respectively. Reports read one day
at a time, keeping detailed events for the last 30 reported dates in memory.
For earlier dates only first successes contribute. One report runs at a time.

## Deployment and rollback

1. Review the [governance requirements](governance.md), the new runtime minimum,
   the consent language and the retention policy. Do not publish releases or
   start public collection as part of local testing.
2. Run a single persistent service. The read-only static Vercel deployment
   cannot persist this SQLite ledger. Keep the database on a private volume
   outside the web root. Restrict files to the service account. Never use a
   temporary serverless filesystem. Set `CITEWIRE_ORIGIN=https://citewire.org`
   only for the approved production origin. PORT defaults to 8787 on loopback.
3. Terminate HTTPS on the same machine. Preserve Host, enforce TLS and HSTS,
   constrain request sizes and rates per client at the edge, and restrict
   /weekly and /weekly.json to the owner network. Do not cache responses.
   Reject unrelated hosts. Do not rely on forwarded identity headers.
   Per-minute limits at the origin are global, with 90 website events and
   180 Community reports. The ledger rejects events beyond 5,000 per UTC day.
   Monitor 429 and 5xx rates independently. Public senders can skew counts.
4. The service purges rows older than 90 UTC dates at startup, every 15 minutes and
   on a date change during writes or reads. Apply the same deadline to backups.
   If the service stops, secure and purge any remaining files on schedule.
5. Verify search consent off and on, feedback isolation, dashboard access and
   a controlled opt-in report before publishing Community. Validate a previous
   version rollback. The packaged CLI always targets https://citewire.org/api/usage.
6. Roll back by restoring the prior static origin, disabling the service and
   clearing any Community reporting flag. Remove provider names to pause search
   only. Keep the old ledger private and maintain its deletion schedule.
