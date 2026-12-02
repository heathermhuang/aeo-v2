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

### Non-commerce agent access

The Poppy manifest links to the public REST and MCP interfaces for signed-out
use. The default document provides website-only discovery for draft 0.1 and
links to 1.0. The 1.0 document lists the public interfaces and AEO issuer
when OAuth is enabled. Poppy does not use AEO account sessions.

Supply a dedicated Ed25519 private JWK in the Worker secret
`AEO_READINESS_BOT_KEY`. The Worker signs the verification directory and
its requests to the fixed upstream readiness scanner. Upload the secret with
the candidate version. Confirm the older version remains available for
rollback and verify signatures against the published public key.

The OAuth service uses the existing origin PostgreSQL and migration 008.
Generate a separate Ed25519 private key on the origin and supply its
base64-encoded PKCS#8 DER as `AEO_AGENT_ACCESS_SIGNING_KEY`. Deploy the qualified
origin image before setting the Worker's `AEO_AGENT_AUTH=true`. Keep both
production Compose files in the origin deployment command. The Worker
allows the origin service paths only through documented public endpoints.

Verify public issuer and resource metadata, a missing-token challenge and
a user-claimed registration under an operator account. Verify claim replay,
revocation and private-account denial. Exercise the loopback authorization
code flow with S256, confirm the authorized scan shares the public rate
limit, and rerun the independent readiness scanner. Disable the Worker flag
before origin rollback. The previous origin image can use the existing DB
with migration 008 retained.
