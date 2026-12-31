import { boundedJson } from '../../src/lib/aeo/edge-readiness-scan.mjs';

export const oauthMetadataPath = '/.well-known/oauth-authorization-server';
export const protectedMetadataPath = '/.well-known/oauth-protected-resource';
export const protectedScanPath = '/api/agent-readiness/authorized-scan';

const base = 'https://aeo.io';
const scope = 'readiness:scan';
const resource = base + protectedScanPath;
const authDoc = '/auth.md';
const identity = '/agent/identity';
const claim = '/agent/identity/claim';
const authorize = '/agent/authorize';
const token = '/oauth2/token';
const oauthAuthorize = '/oauth2/authorize';
const revoke = '/oauth2/revoke';
const jwks = '/.well-known/agent-access-jwks.json';
const claimGrant = 'urn:workos:agent-auth:grant-type:claim';
const assertionGrant = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const protectedRouteMetadata = protectedMetadataPath + protectedScanPath;
const paths = new Map([
  [identity, 'register'], ['/agent/auth', 'register'], [claim, 'claim'],
  [authorize, 'authorize'], [oauthAuthorize, 'oauth-authorize'], [token, 'token'], [revoke, 'revoke'], [jwks, 'jwks'],
]);

const authorizationMetadata = {
  issuer: base,
  authorization_endpoint: base + oauthAuthorize,
  token_endpoint: base + token,
  revocation_endpoint: base + revoke,
  jwks_uri: base + jwks,
  grant_types_supported: ['authorization_code', claimGrant, assertionGrant],
  response_types_supported: ['code'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [scope],
  protected_resources: [base, resource],
  service_documentation: base + authDoc,
  agent_auth: {
    skill: base + authDoc,
    identity_endpoint: base + identity,
    register_uri: base + identity,
    claim_endpoint: base + claim,
    claim_uri: base + authorize,
    revocation_uri: base + revoke,
    identity_types_supported: ['service_auth', 'identity_assertion'],
    identity_assertion: { assertion_types_supported: ['verified_email'], credential_types_supported: ['access_token'] },
  },
};
const resourceMetadata = {
  resource: base,
  resource_name: 'AEO public website readiness scans',
  authorization_servers: [base],
  scopes_supported: [scope],
  bearer_methods_supported: ['header'],
  resource_documentation: base + authDoc,
};

const instructions = [
  '# auth.md',
  'AEO.io supports user-claimed agent registration for public website readiness scans.',
  '## Discover',
  'Read the [protected resource metadata](' + base + protectedRouteMetadata + ') and [authorization server metadata](' + base + oauthMetadataPath + '). They publish the issuer, endpoints, scope and registration flow.',
  '## Register',
  'POST JSON to ' + base + identity + ' with {"type":"service_auth","login_hint":"<AEO account email>"}. AEO returns a registration ID, a private claim_token and a claim object with user_code, verification_uri, expires_in and polling interval.',
  'Clients using the older verified_email flow can POST {"type":"identity_assertion","assertion_type":"verified_email","assertion":"<AEO account email>"}. Both forms require the same signed-in account approval.',
  'Send the account owner the verification link and its six-digit code. The owner signs in to AEO and enters the code at ' + base + authorize + '. Keep claim_token in the agent.',
  '## Receive a token',
  'POST application/x-www-form-urlencoded to ' + base + token + ' with grant_type=' + claimGrant + ' and claim_token. Poll at the advertised interval. authorization_pending means the user has yet to approve, and slow_down means increase the wait. After expired_token, POST JSON containing claim_token to ' + base + claim + ' for a fresh code, or start a new registration.',
  'On approval, the token endpoint returns a bearer access_token, expires_in, scope, and an identity_assertion. Exchange the assertion with grant_type=' + assertionGrant + ' and assertion before it expires. AEO grants readiness:scan only.',
  '## OAuth for local clients',
  'The public client ID is aeo-readiness-cli. Use S256 PKCE and a random state with ' + base + oauthAuthorize + '. The registered loopback callback is http://127.0.0.1:{port}/callback on a non-privileged port. Request response_type=code and scope=readiness:scan. Verify state locally. Exchange code using grant_type=authorization_code, client_id, code_verifier and the same redirect_uri. This flow does not issue an identity assertion or a refresh token.',
  '## Run a public readiness scan',
  'POST JSON {"url":"https://your-public-site.example"} to ' + resource + ' with Authorization: Bearer <access_token>. Use a published HTTPS URL. The credential only enables public readiness scans.',
  '## Revoke access',
  'POST form data with token to ' + base + revoke + ' to revoke that token. The owner can revoke the registration and all associated tokens on the agent access page.',
].join('\n\n') + '\n';

const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};
const json = (value, status = 200, additionalHeaders = {}) =>
  Response.json(value, { status, headers: { ...headers, ...additionalHeaders } });

export function agentAccessApplies(path) {
  return paths.has(path) || [authDoc, oauthMetadataPath, protectedMetadataPath, protectedRouteMetadata, protectedScanPath].includes(path);
}

async function register(request, forward) {
  if (request.method !== 'POST' ||
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return forward(request, 'register');

  let input;
  try {
    input = await boundedJson(request, 4096);
  } catch {
    return json({ error: 'invalid_request' }, 400);
  }
  const legacy = input?.type === 'identity_assertion' &&
    input.assertion_type === 'verified_email' && typeof input.assertion === 'string' &&
    Object.keys(input).length === 3;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete('content-length');
  const payload = legacy ? { type: 'service_auth', login_hint: input.assertion } : input;
  const response = await forward(new Request(request, {
    headers: requestHeaders, body: JSON.stringify(payload),
  }), 'register');

  if (!legacy || response.status !== 201) return response;
  const receipt = await boundedJson(response, 8192);
  return json({ ...receipt, registration_type: 'email-verification' });
}

export async function handleAgentAccess(request, env, path, forward, scan) {
  if (path === protectedScanPath) {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
    const challenge = {
      'www-authenticate': 'Bearer resource_metadata="' + base + protectedRouteMetadata + '", scope="' + scope + '"',
    };
    const origin = request.headers.get('origin');
    if (origin && origin !== base) return json({ error: 'invalid_request' }, 403);
    const match = /^Bearer (aeor_[A-Za-z0-9_-]{43})$/i.exec(request.headers.get('authorization') || '');
    if (!match) return json({ error: 'invalid_token' }, 401, challenge);
    if (!env.AEO_READINESS_RATE?.limit) return json({ error: 'temporarily_unavailable' }, 503);
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (!(await env.AEO_READINESS_RATE.limit({ key: 'agent-credential:' + ip })).success)
      return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    const verification = await forward(new Request(request.url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: match[1] }),
    }), 'verify');
    if (verification.status === 401) return json({ error: 'invalid_token' }, 401, challenge);
    if (verification.status !== 204) return json({ error: 'temporarily_unavailable' }, 503);
    return scan(request);
  }

  const action = paths.get(path);
  if (action === 'register') return register(request, forward);
  if (action) return forward(request, action);

  if (!['GET', 'HEAD'].includes(request.method))
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
  const representation = path === authDoc ? instructions : JSON.stringify(path === oauthMetadataPath
    ? authorizationMetadata : path === protectedRouteMetadata ? { ...resourceMetadata, resource } : resourceMetadata);
  return new Response(request.method === 'HEAD' ? null : representation, {
    headers: {
      ...headers,
      'content-type': path === authDoc ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
    },
  });
}
