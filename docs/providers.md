# Providers

citewire can query ten free news and research APIs as pass-through tools. Each
tool returns metadata and links to the original source. Nothing is stored and
nothing is republished.

None of these providers requires an API key. Every one of them ships
**disabled**. Read [Terms responsibility](#terms-responsibility) before you
enable any of them.

The free-access basis and courtesy limits below are summarized from each
provider's own documentation. They change. Treat the linked documentation, not
this page, as the current source of truth.

---

## GDELT DOC 2.0

- **Tool:** `gdelt.search`
- **Endpoint:** `https://api.gdeltproject.org/api/v2/doc/doc`
- **Returns:** Worldwide news article metadata (title, url, domain, seen date,
  language). Metadata and links only, never full text. Each successful result
  also cites [GDELT Project](https://www.gdeltproject.org/).
- **Free-access basis:** GDELT is an open-data project. The DOC endpoint needs
  no key.
- **Request control:** DOC and Context share one queue per Node process.
  citewire starts requests at least five seconds apart, with one active
  request and room for one waiting call. Additional calls get a busy error.
  Each network request has up to 25 seconds, including the response body.
  Shared IP addresses can still encounter HTTP 429.
- **Docs:** https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/

## GDELT Context 2.0

- **Tool:** `gdelt.context`
- **Endpoint:** `https://api.gdeltproject.org/api/v2/context/context`
- **Returns:** Snippet-level context matches around a search term, with source
  metadata and URLs. Metadata and links only. Each successful result also cites
  [GDELT Project](https://www.gdeltproject.org/).
- **Request control:** Context explicitly requests article-list mode with
  the caller's limit and a 24-hour window. All query terms must match in a
  single sentence, so a successful search can return fewer matches than DOC.
  Both tools share the [DOC request limits](#gdelt-doc-20).
- **Free-access basis:** Open-data GDELT endpoint, no key required.
- **Docs:** https://blog.gdeltproject.org/announcing-the-gdelt-context-2-0-api/

## arXiv

- **Tool:** `arxiv.search`
- **Endpoint:** `https://export.arxiv.org/api/query`
- **Returns:** Preprint metadata (title, authors, abstract, categories, links)
  across physics, mathematics, computer science, and more. The API responds in
  Atom XML.
- **Request control:** citewire enforces an operative, process-local single-
  concurrency queue and at least 3000ms between arXiv request start times. It
  is not merely courteous pacing. This applies across all arXiv tool instances
  in one Node process, including after a failed request. Horizontally scaled
  deployments must add a shared limiter; the process-local limiter cannot
  coordinate separate processes or hosts.
- **Free-access basis:** Free and open, no key. Each paper's license controls
  reuse.
- **Docs:** https://info.arxiv.org/help/api/index.html

## OpenAlex

- **Tool:** `openalex.search`
- **Endpoint:** `https://api.openalex.org/works`
- **Returns:** Scholarly works, authors, and venues. Metadata is CC0.
- **Free-access basis:** OpenAlex currently provides a metered daily allowance:
  keyless requests have **$0.10/day**, a free API key has **$1/day**, and usage
  beyond the applicable allowance is paid. The current citewire adapter is
  keyless, so it cannot incur charges but will stop at the keyless allowance.
  Any future API key must be supplied only through runtime or environment
  configuration and must never be committed.
- **Docs:** https://docs.openalex.org/

## Crossref

- **Tool:** `crossref.search`
- **Endpoint:** `https://api.crossref.org/works`
- **Returns:** DOI registration metadata for scholarly works (titles, authors,
  containers, DOIs, links).
- **Free-access basis:** Free, no key. Crossref offers a "polite pool" with more
  consistent performance to callers who identify themselves in the `User-Agent`
  and `mailto` query parameter. Set the deployer's own contact as
  `providers.crossref.mailto`; citewire refuses a Crossref call without it.
  Abstracts remain third-party content and are not returned by this adapter.
- **Docs:** https://api.crossref.org/

## Semantic Scholar

- **Tool:** `semanticscholar.search`
- **Endpoint:** `https://api.semanticscholar.org/graph/v1/paper/search`
- **Returns:** Papers and the author graph (titles, abstracts, authors,
  citations, links). Abstracts are limited to 400-character excerpts. Each
  successful result also cites
  [Semantic Scholar](https://www.semanticscholar.org/).
- **Free-access basis:** Most endpoints are available without a key.
  Unauthenticated traffic shares a 1000 requests/second pool across all users
  and may be further throttled. New API keys start at one request/second and
  must remain secret.
- **Docs:** https://api.semanticscholar.org/api-docs/

## Europe PMC

- **Tool:** `europepmc.search`
- **Endpoint:** `https://www.ebi.ac.uk/europepmc/webservices/rest/search`
- **Returns:** Life-sciences and biomedical literature metadata (titles,
  authors, identifiers, and DOIs). The adapter does not return article bodies
  or abstracts. Each successful result cites
  [Europe PMC](https://europepmc.org/).
- **Request control:** The adapter requests the lightweight metadata format
  and allows 25 seconds for a complete response. The hosted playground stops
  the network request at 24 seconds. A connection can fail earlier, and a
  provider timeout is still possible. The playground treats a nonempty set
  with no usable DOI links as an error.
- **Free-access basis:** Free, no key required. Use only the official REST API,
  never crawl the Europe PMC website, and do not overload the service.
- **Docs:** https://europepmc.org/RestfulWebService

## dblp

- **Tool:** `dblp.search`
- **Endpoint:** `https://dblp.org/search/publ/api`
- **Returns:** Computer-science bibliography records (titles, authors, venues,
  years, links).
- **Free-access basis:** Free. dblp throttles heavy and bulk access, so keep
  request volume modest. citewire serializes calls within one Node process and
  waits at least 1000ms between starts. At most one additional call can wait.
  Multiple processes or hosts require a shared limiter.
- **Availability:** The endpoint can return HTTP 202 or an HTML challenge.
  citewire reports the source as unavailable and leaves the challenge alone.
- **Docs:** https://dblp.org/faq/How+to+use+the+dblp+search+API.html

## Hacker News

- **Tools:** `hackernews.top`, `hackernews.item`
- **Endpoint:** `https://hacker-news.firebaseio.com/v0/`
- **Returns:** Hacker News stories and items (title, url, author, score,
  comments) from the official Firebase API. Every item includes its canonical
  `news.ycombinator.com/item?id=...` link.
- **Free-access basis:** Public, no key, no documented hard limit. Pace requests
  reasonably. citewire uses only the official Firebase API, caps each call at
  25 items, and fetches top-story records sequentially. Do not scrape the HN
  website or persist and republish HN content.
- **Docs:** https://github.com/HackerNews/API

## DEV

- **Tool:** `devto.search`
- **Endpoint:** `https://dev.to/api/articles`
- **Returns:** Published DEV articles (title, author, tags, url, published date).
- **Free-access basis:** The public read endpoints require no key. Writing to
  DEV needs an API key, but citewire only reads. The adapter sends the required
  descriptive `User-Agent`, preserves author and canonical URL attribution,
  and returns metadata only. Do not store, mirror, or republish DEV content.
- **Docs:** https://developers.forem.com/api

---

## Terms responsibility

citewire ships every provider disabled. Enabling one is your deliberate act, and
it is your responsibility to review that provider's current terms of use for
your use case before you turn it on. Reachability is not permission. An endpoint
answering a request does not mean your intended use is allowed.

Free-tier terms, rate limits, and access rules change, sometimes without notice.
The summaries on this page are a starting point, not legal advice and not a
substitute for reading the provider's own terms at the time you deploy.

## Failed requests and retries

GDELT, Europe PMC and dblp validate the response before reporting a match
count. A genuine zero-result response succeeds. A timeout, an incomplete
HTTP 202 response, HTML, or a malformed result list produces a tool error.
In `citewire.search`, check `sources` for each outcome and `partial` for a
mix of completed and failed searches. If all sources fail, the tool returns
an error and preserves the source outcomes.

For these three providers, direct and multi-source searches honor valid
`Retry-After` delays in seconds or HTTP-date form. When the provider gives
no delay, GDELT and dblp wait 60 seconds after a 429, 202 or HTML response.
During a hold, a call returns the remaining wait instead of contacting the
provider. Europe PMC holds apply to calls sharing the same fetch transport.
These controls are local to a running process. A retry requires a new call.
citewire never switches providers on a caller's behalf.

## Enforcement boundary

citewire enforces conditions that one Node process can reliably control:

- GDELT and Semantic Scholar attribution in structured and text results.
- Europe PMC source acknowledgment and metadata-only output.
- arXiv single concurrency and at least 3000ms between request starts.
- dblp single concurrency and at least 1000ms between request starts.
- Crossref deployer identification through `mailto` and `User-Agent`.
- Hacker News item links, sequential fan-out, and the 25-item cap.
- DEV's required descriptive `User-Agent`, author, and canonical URL fields.
- Short Semantic Scholar abstract excerpts rather than full abstract reuse.

Some obligations exist above the process boundary and remain the deployer's
responsibility. A horizontally scaled deployment needs shared request limits
across processes and hosts, including for GDELT, arXiv and dblp. Operators
must honor upstream 429 and rate-limit headers, avoid retries that defeat
backoff, keep queries transient, review third-party licenses, and re-review
terms before enabling a provider. citewire reports `Retry-After` in upstream
error text but cannot coordinate independent deployments. NewsData.io is not
included because its commercial use requires a paid decision.
