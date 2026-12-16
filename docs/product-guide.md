# CiteWire research and adoption guide

## Set up Community 0.4.0 locally

Use the extracted package with a patched Node LTS release, version 22.13 or later.
Keep the executable and configuration at stable paths. The examples run from
the source root. The same commands work from the extracted npm package.

### Terminal menu

Run `citewire` in a terminal or `node bin/citewire.js` from the source root.
The menu opens automatically only when both input and output are terminals
and you supply no arguments. Piped sessions keep the MCP stdio protocol.
Use `citewire menu --config ./research.json` to select a different file.
Using `--config` alone starts the server.

1. Choose **1** to customize the default `citewire.config.json` or your selected
   file. Type `?` for provider links and review their terms. Enter the full set
   to enable, such as `europepmc,dblp`. On an existing config, Enter keeps the
   current set. Crossref needs a public contact email.
2. Choose a client for a setup snippet or press Enter to skip. Select a new
   JSON filename. Changes to existing configurations go into a separate copy
   that retains other settings, including disabled provider options.
3. Review the destination, providers and client. Only `y` or `yes` saves the
   file. Enter at confirmation cancels. Use `q` or Ctrl+C at any prompt to
   exit without saving.

After saving, CiteWire checks the file offline. Choose **2** from the main
menu to repeat the check or **3** to print a client snippet for an existing
file. The menu makes no network requests and leaves client settings alone.
If you saved a copy, update the client to use the new path.

### Command-line setup

```sh
node bin/citewire.js init
node bin/citewire.js init --config ./research.json --providers europepmc,dblp --client claude
node bin/citewire.js doctor --config ./research.json
node bin/citewire.js --config ./research.json
```

The first command lists choices. Review [provider terms](providers.md) before
selecting any. The second creates a private file without overwriting an existing
one. Crossref requires a public operator email via `--mailto`. The third inspects
the configuration and tool list offline. Only the optional `doctor --check-providers`
probe sends HTTP HEAD requests during setup. A response indicates connectivity
only. The last command starts the stdio server for a client.

Use `--client claude`, `cursor`, `vscode` or `codex` on init or doctor to print
a client snippet. Review the paths before merging it into your settings. Use
a permanent installation because temporary package caches can be cleared.
No client settings are edited. No usage reports are enabled by any snippet.

## Search and cite

Call `tools/list` to see which sources are enabled for `citewire.search`.
A platform or at least one compatible search provider adds both research tools.
Use one to four distinct source keys. Each receives the same query.
The limit on returned records is 1 to 25, default 10.

```json
{"query":"solar storage","sources":["europepmc","dblp"],"limit":5}
```

The adapter keys are `gdelt-doc`, `gdelt-context`, `arxiv`, `openalex`,
`crossref`, `semanticscholar`, `europepmc`, `dblp` and `platform`.
CiteWire interleaves results in the selected order. It keeps records with
a title and a usable link or DOI. A shared DOI or equivalent URL can combine
records. Distinct DOIs stay separate. Each result lists contributing sources.
The aggregate search rejects redirects and caps each response at 2 MiB.

Check the source statuses and any attribution and terms notes. A partial
response means at least one source failed or returned unusable records.
An empty response can mean the providers had no matches. If every source
fails, the tool returns an error. Follow any indicated retry delay.

If a selected source fails, `citewire.search` can suggest other enabled
sources under `recovery.alternatives`. Show these choices to the user.
Ask which source, if any, may receive the query. Only after confirmation,
make a new search with the chosen source. For example, if Europe PMC fails
and the user chooses OpenAlex, send `{"query":"solar storage","sources":["openalex"]}`.
Keep usable results from the first search. CiteWire never automatically
forwards a failed search to a different provider.

Pass the returned items to `citewire.export`. The following is a fictional example.

```json
{"format":"bibtex","items":[{"title":"Example study","url":"https://example.org/study","authors":["J. Example"],"year":2025}]}
```

Choose `markdown`, `bibtex`, `ris` or `apa`. Formatting runs locally.
APA is a draft. Check names, dates and publication details before citing.
The optional playground can also copy these formats for linked results.
Copying a citation creates no website event. The separate Community reporting
option can report a tool name and outcome for an export.

## Measure repeat use

Open the [private dashboard](insights.md#weekly-report). Start with the
number of installations reporting result-bearing searches on two or more
different UTC days. Check the interactive, automated, mixed and unknown
breakdown and compare it with the previous week. The mode is a voluntary
installation setting. A scheduled job can return results. An installation
may serve multiple people. Older reports without a mode are excluded from
result-based metrics because they could count empty results as successes.

Keep the website, setup actions, feedback, npm downloads and reporting
installations separate. Roles and workflows come from voluntary responses.
No query, selected source list, result or article is sent in a usage report.
A unified search reports a single tool invocation.

### Optional private bot breakdown

Use a private stream with one JSON object per successful homepage GET. Pass
only the UTC day and user-agent string or null. Keep request details and
addresses out of this input. Example input for one request follows.

```json
{"day":"2026-12-01","userAgent":"ExampleBot/1.0"}
```

```sh
umask 077
node apps/insights/dashboard/bots.js /private/reach.json < /private/homepage.ndjson > /private/reach-next.json
```

Use a fresh output path. Verify success before replacing the private reach
file. The importer rejects extra fields and checks each supplied day's count
against its homepage total. It emits only daily aggregates. The dashboard
displays a split for a window only when every day has figures. AI crawler,
other bot and unclassified are based on advertised user-agent tokens.
Vercel categories may overlap. Never add the two classifications or convert
the unclassified group into a human count.

## Verify a citation

In the terminal menu, enable Crossref and supply a public contact email.
Restart your MCP client with this config. For example, call `citewire.verify`
with `{"doi":"10.1038/nature12373","year":2013}` and inspect `checked`,
`missing` and `mismatches` before citing the work.

- `citewire.verify` needs Crossref enabled and a configured public contact.
  Supply `doi` and optionally `title`, `firstAuthor` (family name) and `year`.
  The lookup sends the DOI and operator contact to [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/).
  Other fields are compared locally. A DOI alone yields `doi_found` on a hit.
  Supplied metadata can yield `metadata_match`, `incomplete` or `mismatch`.
  A pending, partial or malformed provider response cannot confirm a match.
  A missing record is inconclusive. A match says nothing about article
  quality, retraction status or support for a specific claim.

## Save a research collection

Use a private folder outside synced storage. Choose **4** in the terminal
menu for the command list. After reviewing provider terms, enable OpenAlex
and Crossref in `research.json`. In a POSIX shell, run the following from
that folder. Pick result positions after reviewing the JSON.

```sh
umask 077
citewire collection create solar.json
printf '%s' 'photovoltaics' | citewire collection search --config research.json --sources openalex > results.json
cat results.json
citewire collection add solar.json --select 1,3 < results.json
citewire collection list solar.json
```

The file persists between terminal sessions. Use the saved ID from `list`
for a record with a DOI. The following example checks ID 1. To compare a
first author as well, append `--first-author Smith` using the actual surname.
A successful lookup saves its time, outcome and field names. When you
supply a surname, the check records it locally as `suppliedFirstAuthor`.
This compares the name you entered. CiteWire does not infer surnames from
the saved author list. A provider
error leaves the previous check intact. A Crossref `not_found` is inconclusive.

```sh
citewire collection verify solar.json 1 --config research.json
citewire collection export solar.json bibtex > solar.bib
citewire collection export solar.json markdown > solar.md
citewire collection export solar.json ris > solar.ris
citewire collection export solar.json apa > solar.txt
citewire collection backup solar.json snapshot.json
citewire collection remove solar.json 1
citewire collection backup snapshot.json restored.json
citewire collection list restored.json
```

To delete the original, run `citewire collection delete solar.json --confirm`.
Backups, search results and exports remain separate. Review them before sharing.
Backups and new collections require unused paths. POSIX collection files must
be owned by you with mode 0600. Storage is plaintext. Use a private directory
with restrictive access on every platform.

- `add` accepts a search result, an array or one citation with a title and URL
  or DOI. Omit `--select` to add all items. Duplicate DOIs or equivalent URLs
  combine source links. Conflicting DOIs stay separate. Imported verification
  labels, queries and article bodies are discarded. Limits are 1,000 records
  and 8 MiB per file.
- Only `search` and `verify` contact providers. Search sends the query to
  the sources you name. Verification sends the DOI and public contact to
  Crossref. Neither collections nor verification send Community usage reports.
  MCP clients have no collection file tools.
- If an interrupted write leaves `solar.json.lock`, rule out any active writer.
  Preserve private copies of the original and any `pending` file before
  removing only the abandoned pending entry and empty lock directory.
  Check the saved file with `list` or restore a backup to a fresh path.

## Source preview 0.4.0-preview.1

The preview is separate from the 0.4.0 npm distribution. From the source tree,
run `node preview/index.js --config ./research.json` after enabling the relevant
providers in your file. Reporting is off. Calling the coverage tool makes a provider request.

- `citewire.coverage` needs `gdelt-doc` enabled. Try
  `{"query":"solar storage","days":7}`. The phrase and optional list of
  up to four exact publisher domains go to [GDELT DOC](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/).
  Two equal 7, 14 or 30 day windows must fit within the last 88 completed UTC
  days. The optional `end` is inclusive and defaults to yesterday. The share
  denominator covers all monitored news even when filtering publishers.
  Missing days or zero denominators suppress the comparison. Counts measure
  coverage and cannot establish readership or sentiment.

The coverage preview was tested with fixtures. Validate provider behavior and
terms before use in production.
