# CiteWire

[![npm](https://img.shields.io/npm/v/citewire)](https://www.npmjs.com/package/citewire)
[![CI](https://github.com/Openly-Useful/citewire/actions/workflows/ci.yml/badge.svg)](https://github.com/Openly-Useful/citewire/actions)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

[citewire.org](https://citewire.org) · [Openly Useful](https://openlyuseful.org)

Attribution-first MCP infrastructure for news and research discovery.

CiteWire gives agents structured, read-only access to news and research
metadata while preserving credit and traffic for the original publisher. It
can expose a compatible news platform as typed MCP tools, query optional public
provider APIs, or do both in one server.

The Community edition is useful on its own. It includes the MCP core, stdio and
HTTP transports, the generic platform adapter, and every provider adapter in
this repository under the MIT license. Commercial product direction is
additive and focused on managed operations, personalization, workflows,
collaboration, retained history, and support. See
[Product tiers](docs/product-tiers.md).

## Terminal menu

Run `npx -y citewire@0.4.0 menu` or `citewire menu` after installing the CLI.
A bare `citewire` also opens the menu when stdin and stdout are both terminals.
Choose providers and a client, review your choices and confirm before saving.
Use `citewire menu --config ./research.json` to inspect an existing config or
save a customized copy. Press `q` to cancel. The menu works offline and
keeps reporting off. Client snippets are printed for you to review.

MCP clients using pipes still start the stdio server. The existing `init`,
`doctor`, `--config` and `--http` commands remain available for scripts.

## From a question to a bibliography

[Try a search in your browser](https://citewire.org/#playground). Choose **Energy storage**,
select **Search** and open a result to check the original paper. Choose **BibTeX**
and **Copy all citations** to take the results into a reference manager.

For a local workflow, choose **Customize providers** in the menu, review the
provider terms and enable OpenAlex and arXiv. Add the generated configuration
to your MCP client, reconnect and ask it to try this search.

> Find two distinct papers on solar cell degradation using OpenAlex and arXiv.
> Show the authors, publication date and DOI or publisher link for each paper.
> Tell me which sources responded. Export the results as BibTeX and leave
> missing details blank.

[Setup guide](docs/product-guide.md) · [Provider requirements](docs/providers.md)

## Optional reporting

Community sends no usage reports by default. No config file or MCP request can
enable them. Only a host operator should enable reporting, with permission from
anyone sharing that installation. The reporting service must be deployed first.

To opt in, generate a UUIDv4 once per installation with
`node -p "crypto.randomUUID()"`. Keep it in the host environment as
`CITEWIRE_INSTALL_ID` and add `--report-usage` to the CLI. Optionally set
`CITEWIRE_CLIENT` to claude, cursor, codex, vscode, custom or other.
Optionally set `CITEWIRE_USAGE_MODE` to interactive, automated or mixed.
If omitted, the report says unknown. This describes the installation.
For JavaScript hosts use `createCitewire(config, { usage: { enabled: true, id, client, mode } })`.
The client and mode fields are optional.
Never put these settings in downloaded project configs.

Each report sends the installation ID, client category, usage mode, built-in
tool name and outcome (success, empty, unconfigured or error) to
`https://citewire.org/api/usage`. It omits arguments,
results and error text. An installation ID is pseudonymous and can link activity.
The service hashes it with a secret and keeps up to 90 UTC days of events.
The network service sees connection metadata. Reports can be dropped during
bursts or outages. Remove the flag and restart, or disable the host option,
to stop new reports. This does not erase prior reports.

[Hosted playground, feedback and private dashboard](docs/insights.md)

## Research workflow

Run `citewire init` to list provider choices. After reviewing provider terms,
`citewire init --providers europepmc,dblp --client claude` creates a new config
and prints a client snippet. Run `citewire doctor` for offline diagnostics.
Only `doctor --check-providers` contacts providers during setup.

Use `citewire.search` with an explicit list of one to four enabled sources.
It merges duplicate links and DOIs and reports source failures. Pass its
items to `citewire.export` for Markdown, BibTeX, RIS or an APA-style draft.
With Crossref enabled and a public contact configured, `citewire.verify`
looks up a DOI and compares the supplied title, year and first author’s
family name locally. A match confirms only the fields checked.

Choose **4** in the terminal menu or run `citewire collection --help` to save
selected results in a private local JSON file and export them later.
Only the CLI can manage a collection. Collection commands and
`citewire.verify` send no usage reports, even if MCP reporting is enabled.
See the [research guide](docs/product-guide.md) for examples.

## What CiteWire is for

- **News platform operators** can expose a compatible read API through
  `news.list`, `news.get`, `news.topics`, and `news.about`.
- **Researchers and agent builders** can enable only the public news and
  research providers they want to query.
- **Self-hosters** can run the same server over stdio, stateless HTTP, or inside
  a Node serverless function.
- **Provider contributors** can add a focused adapter without introducing a
  runtime dependency.

CiteWire is not a full-text ingestion service, crawler, publisher, editorial
system, or rights-clearance service. It does not store or republish article
bodies. Provider reachability does not replace review of the provider's current
terms for your use case.

HTTP requests are limited to 256 KiB. Set `trustProxy: true` on
`createHttpHandler` only behind a proxy that overwrites forwarded host and
protocol headers. An explicit `allowedOrigins` list also works.

## Quick start

Use a patched Node.js LTS release, version 22.13 or later. Community is an ESM-only Node package; it
does not provide a CommonJS entry point.

Create `citewire.config.json` with one provider enabled:

```json
{
  "providers": {
    "openalex": { "enabled": true }
  }
}
```

Run the server over stdio:

```sh
npx -y citewire --config citewire.config.json
```

stdio is the default transport and is the usual choice when an MCP client
launches citewire as a local process.

### MCP client configuration

Use an absolute config path because clients do not always launch from the
project directory:

```json
{
  "mcpServers": {
    "citewire": {
      "command": "npx",
      "args": [
        "-y",
        "citewire",
        "--config",
        "/absolute/path/to/citewire.config.json"
      ]
    }
  }
}
```

### HTTP transport

Run the stateless HTTP transport on port 8722:

```sh
npx -y citewire --config citewire.config.json --http 8722
```

The local endpoint accepts JSON-RPC over `POST /`. It does not offer sessions
or an event stream.

## Two ways to use it

### 1. Wrap a compatible news platform

Declare a platform with a display name, site URL, and read API base:

```json
{
  "platform": {
    "name": "Example Industry News",
    "siteUrl": "https://news.example",
    "apiBase": "https://news.example/api/v1/news"
  }
}
```

That configuration exposes these four platform tools plus the two research tools.

| Tool | Purpose |
| --- | --- |
| `news.list` | List items newest first, with optional topic, industry, text, date-window, and pagination filters. |
| `news.get` | Get one item by slug, including attribution and related coverage returned by the platform. |
| `news.topics` | Read the platform's active topic taxonomy. |
| `news.about` | Read static platform facts and the attribution policy. |

The required HTTP surface is documented in the
[platform read-API contract](docs/platform-contract.md).

### 2. Enable public provider tools

Provider adapters are included in Community and are disabled by default. A
provider becomes active only when its config entry sets `enabled` to `true`.

```json
{
  "providers": {
    "gdelt-doc": { "enabled": true },
    "arxiv": { "enabled": true },
    "crossref": {
      "enabled": true,
      "mailto": "operator@example.com"
    }
  }
}
```

Crossref requires the deployer's own contact email so requests can identify the
operator to its polite pool. citewire sends that address only to Crossref in
the request `mailto` parameter and `User-Agent`. Do not copy the example
address.

The current adapters are:

| Provider | Tools | Focus |
| --- | --- | --- |
| GDELT DOC 2.0 | `gdelt.search` | Worldwide news article metadata |
| GDELT Context 2.0 | `gdelt.context` | Snippet-level context around a term |
| arXiv | `arxiv.search` | Preprint metadata |
| OpenAlex | `openalex.search` | Scholarly works, authors, and venues |
| Crossref | `crossref.search` | DOI registration metadata |
| Semantic Scholar | `semanticscholar.search` | Papers and author graph metadata |
| Europe PMC | `europepmc.search` | Life-sciences literature metadata |
| dblp | `dblp.search` | Computer-science bibliography records |
| Hacker News | `hackernews.top`, `hackernews.item` | Stories and items from the official API |
| DEV | `devto.search` | Published DEV article metadata |

Read [Providers](docs/providers.md) before enabling one. That document records
the endpoint, documentation, free-access basis, and known courtesy limits for
each adapter. The provider's own documentation remains the source of truth.

## Configuration behavior

- `platform` is optional.
- `providers` is optional.
- A provider omitted from the config remains disabled.
- An empty config is valid and exposes no tools.
- Invalid config fails at startup with the field named in the error.
- `tools/list` is the authoritative tool list for a running deployment because
  enabled tools depend on that deployment's config.

A deployment can combine a platform and provider tools:

```json
{
  "platform": {
    "name": "Example Industry News",
    "siteUrl": "https://news.example",
    "apiBase": "https://news.example/api/v1/news"
  },
  "providers": {
    "openalex": { "enabled": true }
  }
}
```

## Optional Community policy foundation

CiteWire can expose a local, read-only foundation for source policy, rights
evaluation, and shadow inclusion scoring:

```json
{
  "community": {
    "enabled": true,
    "classifierMode": "shadow",
    "thresholds": {
      "adjacent_min": 0.5,
      "standard_min": 0.6
    }
  }
}
```

Every bundled source remains disabled by default. Local policy checks load
no credentials and cannot publish. A separately opted-in host can send
usage reports for local tools as described above. Credential-based
rights checks accept opaque secret-manager references in memory but never
return those references. The classifier is forced to shadow mode and always
reports `publishable: false` until a separately reviewed editorial system and
evaluation corpus exist.

Read [Source registry and rights](docs/source-registry-and-rights.md) for the
runtime validation, fail-closed policy, canonical MCP tools and resources, and
current limitations.

## Design boundaries

- **MIT and zero dependency.** The package uses Node built-ins and has no
  runtime or development dependencies.
- **Node ESM.** Community supports Node.js 22.13 or newer through ESM. It does not
  provide CommonJS compatibility or a CommonJS build.
- **Read only.** Provider and platform calls use read surfaces. Separately
  enabled usage reporting sends events to the collector.
- **Stateless.** The Community server has no accounts, sessions, saved searches,
  or retained history.
- **Attribution first.** Results preserve source metadata and links supplied by
  the upstream platform or provider.
- **Config driven.** A deployer decides which tools are present. Nothing turns
  itself on.
- **Storage free.** The core does not retain provider responses or source
  content.

These boundaries are maintained through the
[project governance policy](docs/governance.md).

## Ecosystem and product documentation

- [Product tiers](docs/product-tiers.md) defines the permanent Community value
  and the additive commercial boundary.
- [Distribution](docs/distribution.md) contains the exact registry and catalog
  checklist. Unperformed submissions are marked `PENDING`.
- [Governance](docs/governance.md) explains decisions, provider stewardship,
  compatibility, and licensing.
- [Providers](docs/providers.md) documents each upstream provider.
- [Platform contract](docs/platform-contract.md) defines the compatible news
  read API.
- [Contributing](CONTRIBUTING.md) covers setup, tests, provider additions, and
  pull request expectations.
- [Releasing](docs/releasing.md) defines package and registry release controls.
- [Support](SUPPORT.md), [Security](SECURITY.md), and the
  [Code of Conduct](CODE_OF_CONDUCT.md) define community operating channels.

## Project origin

citewire is built and maintained by
[Openly Useful](https://openlyuseful.org). The public platform contract is
generic and can wrap any compatible read API.

## Contributing

Run the test suite with `npm test`. No install step is required. See
[CONTRIBUTING.md](CONTRIBUTING.md) before proposing a provider or a change to a
public contract.

## License

Community is MIT licensed. See [LICENSE](LICENSE).
