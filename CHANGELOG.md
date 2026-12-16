# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-12-16

### Added

- Compare a DOI and optional bibliographic fields with Crossref using
  `citewire.verify`. Missing metadata and conflicting fields are distinguished.
  Verification requires an enabled Crossref provider and public contact.
- Save selected results with `citewire collection`. Reopen, check, back up,
  restore and export local collections as Markdown, BibTeX, RIS or APA-style
  drafts. Choose option 4 in the terminal menu for the command list.
- MCP clients retain read-only access to research tools. Collection files
  stay under CLI control. Reporting stays opt-in and excludes verification
  and collection commands.

## [0.3.2] - 2026-12-16

### Fixed

- When a selected research source fails, preserve usable results and suggest
  other enabled sources. Switching sources requires an explicit choice.
  Empty results do not trigger recovery.
- Keep manual checks from consuming scheduled review days. Report a missed
  or unsuccessful prior day when scheduled monitoring resumes.
- Recheck provisional npm download counts on the existing schedule. Keep
  search keywords available after a website provider error and clear stale
  citations before the next search.

Community usage reporting remains off by default.

## [0.3.1] - 2026-12-14

### Added

- Open an offline setup menu with `citewire menu` or by running `citewire`
  in an interactive terminal. Choose sources, check tools and print a client
  snippet. Existing files are preserved. Piped MCP sessions keep using stdio.
- Add a version-controlled Vercel deployment for the private weekly report,
  scheduled npm download imports and aggregate homepage bot classification.
  Website activity and Community usage reporting remain separate opt-ins.

### Fixed

- Request GDELT Context article lists and coordinate GDELT request spacing.
  Reject unexpected provider responses, respect cooldowns and allow slower
  Europe PMC responses. Preserve results from successful sources.
- Wait for npm metadata and package integrity verification before submitting
  to the MCP Registry. Retry registry reads without repeating publication.

## [0.3.0] - 2026-12-14

### Added

- Add guided setup and offline configuration checks for four client formats.
- Search multiple enabled sources with attribution and duplicate grouping.
  Export linked results as Markdown, BibTeX, RIS or an APA-style draft.
- Distinguish repeat research, empty searches and disabled catalogs.
  Add optional operator-declared usage mode and local bot classification.
- Add optional installation-level usage reports with explicit host consent.
- Add a separate website service with opt-in analytics, a search playground,
  voluntary feedback and an authenticated weekly dashboard.
- Require Node 22.13 or newer. Use a current patched LTS build.
- Limit MCP HTTP requests to 256 KiB, validate local hostnames, require
  explicit proxy trust and suppress thrown error details in tool replies.

### Changed

- The README and `citewire.org` landing page credit Openly Useful as the
  project's maintainer. The Karaya Group Industry News origin link is removed.

## [0.2.0] - 2026-08-23

### Added

- Official MCP Registry metadata for the npm package and stdio transport
- A manual, approval-ready release workflow for npm provenance and MCP Registry
  publication
- Public security, support, conduct, and release documentation
- Automated consistency checks for release metadata
- Human-readable tool titles and standard read-only tool annotations
- Product-tier and governance policies that preserve the complete MIT-licensed
  Community edition
- A dependency-free `citewire.org` landing site linking the canonical project,
  repository, npm package, Openly Useful, and Karaya Industry News
- A disabled-by-default Community source registry with explicit rights policy,
  review metadata, and account-isolated personal and organization scopes
- An explainable, observe-only classifier and calibration contract with
  configurable score bands that cannot activate sources or publication
- Rights-gated local RSS and MCP article projections that remain uncomposed and
  perform no publication
- A fail-closed editorial shadow engine with global pause, independent gates,
  deterministic retries, idempotency, account isolation, and immutable traces
- Redacted credential references and reviewed HTTPS endpoint validation for
  optional connector implementations

### Changed

- Streamable HTTP now validates Origin, binds the local listener to loopback,
  enforces required media headers and protocol versions, and returns HTTP 202
  with an empty body for accepted notifications

### Fixed

- Added stable GDELT Project and Semantic Scholar attribution to their provider
  result payloads and text content, plus Europe PMC source acknowledgment.
- Enforced process-local arXiv request serialization and a 3000ms minimum
  interval between request starts, and process-local dblp serialization with a
  1000ms minimum start interval.
- Required a deployer-owned Crossref `mailto` contact, added canonical Hacker
  News item links, and limited Semantic Scholar abstracts to short excerpts.
- Updated OpenAlex access guidance to its current metered allowance.
- Documented the Node 18+ ESM-only Community runtime and pinned release action
  revisions to reviewed commits.

## [0.1.0] - 2026-07-29

### Added

- Attribution-first MCP server for configurable news platforms
- Disabled-by-default tools for ten free news and research APIs
- Stdio and Streamable HTTP transports
- Zero-dependency Node.js package and command-line interface

[Unreleased]: https://github.com/Openly-Useful/citewire/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/Openly-Useful/citewire/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/Openly-Useful/citewire/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/Openly-Useful/citewire/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/Openly-Useful/citewire/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Openly-Useful/citewire/compare/d4d3b77992930486205cb6b8c43e0a771472f2be...v0.2.0
[0.1.0]: https://github.com/Openly-Useful/citewire/tree/d4d3b77992930486205cb6b8c43e0a771472f2be
