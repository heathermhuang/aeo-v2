import { webBotHeaders } from './edge-web-bot-auth.mjs';

const SCANNER = 'https://isitagentready.com/api/scan';
const MAX_REPORT_BYTES = 768 * 1024;

const checks = {
  robotsTxt: ['Robots.txt', 'Publish a text/plain robots.txt file with valid crawler rules.', 'https://www.rfc-editor.org/rfc/rfc9309'],
  sitemap: ['Sitemap', 'Serve a sitemap of canonical public URLs and reference it from robots.txt.', 'https://www.sitemaps.org/protocol.html'],
  linkHeaders: ['Discovery headers', 'Advertise real public API docs and catalogs through Link response headers.', 'https://www.rfc-editor.org/rfc/rfc8288'],
  dnsAid: ['DNS-AID', 'Advertise agent services via your authoritative DNS provider and verify the public record.', 'https://isitagentready.com/.well-known/agent-skills/dns-aid/SKILL.md'],
  markdownNegotiation: ['Markdown negotiation', 'Serve a Markdown representation for Accept: text/markdown and return Vary: Accept.', 'https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/'],
  robotsTxtAiRules: ['AI crawler policy', 'Review which public paths AI crawlers may access in robots.txt.', 'https://www.rfc-editor.org/rfc/rfc9309'],
  contentSignals: ['Content Signals', 'Declare your intentional search, AI input, and AI training preferences in robots.txt.', 'https://contentsignals.org/'],
  apiCatalog: ['API catalog', 'Publish a linkset that points to real API descriptions and documentation.', 'https://www.rfc-editor.org/rfc/rfc9727'],
  mcpServerCard: ['MCP server card', 'Publish a server card pointing to a working MCP endpoint and validate its tool calls.', 'https://isitagentready.com/.well-known/agent-skills/mcp-server-card/SKILL.md'],
  a2aAgentCard: ['A2A agent card', 'Publish an Agent Card that describes working interfaces and skills.', 'https://a2a-protocol.org/latest/topics/agent-discovery/'],
  agentSkills: ['Agent Skills discovery', 'Publish an index of useful skills with retrievable resources and SHA-256 digests.', 'https://github.com/cloudflare/agent-skills-discovery-rfc'],
  webMcp: ['WebMCP', 'Register an actual tool on page load or annotate a working form for agent use.', 'https://webmachinelearning.github.io/webmcp/'],
  ard: ['Agentic Resource Discovery', 'Publish an AI catalog containing capable service endpoints and representative queries.', 'https://agenticresourcediscovery.org/'],
};

const optional = {
  webBotAuth: ['Web Bot Auth', 'Publish public verification keys only if you operate a bot that signs requests.', 'https://isitagentready.com/.well-known/agent-skills/web-bot-auth/SKILL.md'],
  searchForAgents: ['Search for Agents', 'Expose a documented search endpoint backed by a search index when your content needs one.', 'https://developers.cloudflare.com/ai-search/how-to/search-for-agents/'],
  oauthDiscovery: ['OAuth discovery', 'Publish metadata for the real authorization server if your API requires OAuth.', 'https://www.rfc-editor.org/rfc/rfc8414'],
  oauthProtectedResource: ['OAuth protected resource', 'Advertise the authorization server for an existing OAuth-protected resource.', 'https://www.rfc-editor.org/rfc/rfc9728'],
  authMd: ['Auth.md', 'Document a supported agent registration flow when your service offers one.', 'https://workos.com/auth-md'],
  personalAgentProtocol: ['Personal Agent Protocol', 'Publish discovery metadata if your service supports a personal agent identity.', 'https://personalagentprotocol.org/docs/spec'],
  x402: ['x402', 'Expose payment requirements only if the service actually sells resources via x402.', 'https://x402.org/'],
  ucp: ['Universal Commerce Protocol', 'Publish the supported commerce capabilities when applicable.', 'https://ucp.dev/'],
  acp: ['Agentic Commerce Protocol', 'Expose a supported purchase flow when applicable.', 'https://www.agenticcommerce.dev/'],
  ap2: ['Agent Payments Protocol', 'Declare supported agent payment capabilities when applicable.', 'https://ap2-protocol.org/'],
  mpp: ['Machine Payments Protocol', 'Advertise actual machine-payment methods when applicable.', 'https://mpp.dev/'],
};

const categories = {
  discoverability: 'Discoverability',
  contentAccessibility: 'Content accessibility',
  botAccessControl: 'Bot access control',
  discovery: 'Protocol discovery',
  commerce: 'Commerce',
};

export class ReadinessError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function publicScanUrl(input) {
  if (typeof input !== 'string' || input.length > 2048) {
    throw new ReadinessError(400, 'Enter the URL of a public HTTPS website.');
  }
  let url;
  const value = input.trim();
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : 'https://' + value);
  } catch {
    throw new ReadinessError(400, 'Enter a valid HTTPS website URL.');
  }
  const host = url.hostname.toLowerCase();
  const labels = host.split('.');
  if (
    url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash ||
    labels.length < 2 || host.length > 253 ||
    !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    !/[a-z]/.test(labels.at(-1)) || /\.(local|localhost|internal|test|invalid|example|onion|home|lan|arpa)$/.test(host)
  ) {
    throw new ReadinessError(400, 'Use a public HTTPS URL without credentials, a custom port, or query parameters.');
  }
  return url;
}

export async function boundedText(response, limit) {
  const length = Number(response.headers.get('content-length') || 0);
  if (length > limit || !response.body) throw Error('Invalid body size');
  const stream = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let bytes = 0, value = '';
    for (;;) {
      const { value: chunk, done } = await stream.read();
      if (done) return value + decoder.decode();
      bytes += chunk.byteLength;
      if (bytes > limit) {
        await stream.cancel();
        throw Error('Body is too large');
      }
      value += decoder.decode(chunk, { stream: true });
    }
  } finally { stream.releaseLock(); }
}

export async function boundedJson(response, limit) {
  return JSON.parse(await boundedText(response, limit));
}

export function readinessRepairMarkdown() {
  return Object.values(checks).map(([label,fix,reference]) =>
    '### ' + label + '\n\n' + fix + ' [Reference](' + reference + ')'
  ).join('\n\n');
}

const clean = (input, length) => typeof input === 'string'
  ? input.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, length)
  : '';

export function summarizeReadiness(raw, requested) {
  if (!Number.isInteger(raw.level) || raw.level < 0 || raw.level > 5 || !raw.checks) {
    throw Error('Invalid upstream readiness result');
  }
  const rows = [];
  for (const [group, category] of Object.entries(categories)) {
    for (const [id, item] of Object.entries(raw.checks[group] ?? {})) {
      const definition = Object.hasOwn(checks,id) ? checks[id] : Object.hasOwn(optional,id) ? optional[id] : null;
      if (!definition || !['pass','fail','neutral','skipped','error'].includes(item?.status)) continue;
      rows.push({
        id, label: definition[0], category, status: item.status,
        scored: Boolean(Object.hasOwn(checks,id) || id === 'webBotAuth' && item.status === 'pass'),
        finding: clean(item.message, 300),
        fix: definition[1], reference: definition[2],
      });
    }
  }
  const required = rows.filter(row => row.scored);
  if (!Object.keys(checks).every(id => required.some(row => row.id === id))) throw Error('Upstream omitted its scored checks');
  const passed = required.filter(row => row.status === 'pass').length;
  let observed = requested;
  try { observed = publicScanUrl(raw.targetUrl || raw.url).href; } catch { /* Keep the requested public URL. */ }
  return {
    checkedUrl: requested, scannedUrl: observed,
    scannedAt: clean(raw.scannedAt, 50) || null,
    provider: 'Cloudflare Agent Readiness',
    level: raw.level, levelName: clean(raw.levelName, 80),
    coverage: { passed, checksReported: required.length, percent: Math.round(passed * 100 / required.length) },
    checks: rows,
  };
}

export async function scanReadiness(input, request, env, fetcher = fetch) {
  const url = publicScanUrl(input);
  if (!env.AEO_READINESS_RATE?.limit) throw new ReadinessError(503, 'Readiness scans are temporarily unavailable.');
  const ip = request.headers.get('cf-connecting-ip');
  if (ip && !(await env.AEO_READINESS_RATE.limit({ key: 'client:' + ip })).success ||
      !(await env.AEO_READINESS_RATE.limit({ key: 'shared-scan' })).success) {
    throw new ReadinessError(429, 'The scanner is busy. Try again in a minute.');
  }
  try {
    const body = JSON.stringify({ url: url.href });
    const signature = env.AEO_READINESS_BOT_KEY ? await webBotHeaders(env.AEO_READINESS_BOT_KEY, SCANNER, body) : {};
    const response = await fetcher(SCANNER, {
      // Workers supports manual redirects. A non-2xx response is rejected below.
      method: 'POST', redirect: 'manual',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...signature },
      body,
      signal: AbortSignal.timeout(35000),
    });
    if (response.status === 429) throw new ReadinessError(429, 'The upstream scanner is busy. Try again in a minute.');
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw Error('Upstream scanner rejected the request');
    }
    return summarizeReadiness(await boundedJson(response, MAX_REPORT_BYTES), url.href);
  } catch (error) {
    if (error instanceof ReadinessError) throw error;
    throw new ReadinessError(503, 'The upstream scan did not return a complete report. Try again shortly.');
  }
}
