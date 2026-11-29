# AEO edge gateway

The gateway uses a service binding to the retained `aeo-io` Worker and a dedicated
secret to reach the existing Docker origin. The tracked site ID and GA4 measurement ID
are public identifiers. `AEO_EDGE_ORIGIN_KEY` and `AEO_PREVIEW_AUTH` are secrets; never
put them in configuration, URLs, screenshots or source.

The checked-in configuration has no production routes. `observe` retains the v1 app;
`freeze` holds v1 writes for reconciliation; `production` serves only the current AEO surface.
Old page routes redirect to the homepage without carrying query strings; retired API routes return 410.
The original Worker and data are an operator rollback target, not a second customer interface.
Private previews require the existing staging gate and
never inject actual-site telemetry. Query strings/fragments are excluded from measurement.

Run `node --test tests/aeo/edge.test.mjs` and Wrangler's deploy dry run before release.
Generate Wrangler binding types independently when changing configuration. The Workers
scope is excluded from the Next.js TypeScript project so its environment declarations
do not add required Worker variables to Node's application environment.

Retain the old Worker/custom-domain attachment. The production gateway is an additional
route; deleting that exact route restores the original custom-domain Worker. Record the
route identity and verify the fallback in the release record before root replacement.

## Public agent readiness

Set `AEO_AGENT_READINESS=true` in the edge deployment that serves AEO.io.
The production mode and existing hostname and preview gates still apply.
The edge owns public readiness resources, including the sitemap, Markdown
representation, API and agent catalogs, and the checker at `/agent-readiness`.
The CSP permits its same-origin WebMCP registration script. The public routes
offer one operation, a readiness scan of a credential-free public HTTPS URL.

The checker sends the requested URL to Cloudflare Agent Readiness and shows
its observed level, scored check coverage, and protocol-specific guidance.
Limited requests share the existing Worker’s approximate rate limit per
Cloudflare location. The Worker discards the provider’s raw probe payloads
before responding. The checker compares repeat scans of the same URL inside
the browser session.

Before deploying, capture the active edge version, variables, binding names,
and route pattern. Preserve the origin, legacy binding, and existing secrets.
Keep the previous edge version available for rollback. This release requires
no origin deployment or database migration.

After deployment, run the official scanner against `https://aeo.io`. Verify
the actual Level and scored checks. Exercise a scan through the web form and
through the public REST, MCP, and A2A interfaces. Confirm the ordinary homepage
and health still respond and that cross-origin private requests are rejected.

### Search for Agents

AEO publishes its public search endpoint at `/.well-known/search`. It accepts
GET with a `q` parameter and HTTP QUERY with a plain-text or JSON query.
It returns ranked excerpts as Markdown and advertises the search endpoint on
public HTML pages and their negotiated Markdown versions. The index comes
from the same public page and guide content published by the Worker.

The retrieval index is local to the edge deployment and requires no external
search service. Its source list contains only public content. The endpoint
does not fetch target URLs or read private workspaces. Search requests are
bounded and responses use `Cache-Control: no-store`.

After deployment, check a relevant query, a query with no matches, the
discovery metadata, and the official scanner's Search for Agents result.
Run the standard scored readiness checks in the same audit.
