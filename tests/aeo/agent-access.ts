import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { signup, digest } from '../../src/lib/aeo/auth';
import { db } from '../../src/lib/aeo/db';
import { agentScope, assertionGrant, claimGrant, oauthClientId } from '../../src/lib/aeo/agent-access';
import type { IdentityMessage } from '../../src/lib/aeo/mail';

const origin = new URL(process.env.AEO_PUBLIC_URL || '').origin;
const database = new URL(process.env.DATABASE_URL || '');
if (!origin.startsWith('http://127.0.0.1:') || database.hostname !== '127.0.0.1' ||
    database.pathname !== '/aeo_v2_candidate') throw new Error('Use the isolated AEO candidate server and database.');

async function request(path: string, method: string, data?: object | URLSearchParams, session?: string, siteOrigin = origin) {
  const body = data instanceof URLSearchParams ? data : data ? JSON.stringify(data) : undefined;
  return fetch(origin + '/api/aeo/' + path, { method, body, redirect: 'manual',
    signal: AbortSignal.timeout(8000),
    headers: { origin: siteOrigin, ...(session ? { cookie: session } : {}),
      'content-type': data instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json' } });
}
const call = (action: string, data: object | URLSearchParams, session?: string) =>
  request('agent-access/' + action, 'POST', data, session);
const fields = (data: Record<string, string>) => new URLSearchParams(data);
const password = randomBytes(20).toString('hex');
async function owner(label: string) {
  const email = 'agent-' + label + '-' + randomUUID() + '@example.com';
  let message: IdentityMessage | undefined;
  await signup({ email, workspace: 'Agent access acceptance' }, async sent => { message = sent; });
  assert.ok(message);
  const signIn = await request('identity/complete', 'POST', { token: message.token, purpose: message.purpose, password });
  assert.equal(signIn.status, 200);
  return { email, cookie: signIn.headers.get('set-cookie')!.split(';')[0] };
}
async function oauthError(response: Response, code: string) {
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, code);
}
const verify = (token: string) => call('verify', fields({ token }));

try {
  const a = await owner('alpha');
  const b = await owner('beta');
  const jwks = await request('agent-access/jwks', 'GET');
  assert.equal(jwks.status, 200);
  const { keys: [key] } = await jwks.json();
  assert.equal(key.crv, 'Ed25519');
  assert.equal(key.d, undefined);
  const started = await call('register', { type: 'service_auth', login_hint: a.email });
  assert.equal(started.status, 201);
  const registration = await started.json();
  assert.match(registration.claim.user_code, /^\d{6}$/);
  assert.equal(registration.identity_assertion, undefined);
  const claim = fields({ grant_type: claimGrant, claim_token: registration.claim_token });
  await oauthError(await call('token', claim), 'authorization_pending');
  await oauthError(await call('token', claim), 'slow_down');
  const approval = fields({ action: 'approve', code: registration.claim.user_code });
  assert.equal((await call('authorize', approval)).status, 401);
  assert.equal((await call('authorize', approval, b.cookie)).status, 400);
  assert.equal((await request('agent-access/authorize', 'POST', approval, a.cookie, 'https://unrelated.example')).status, 403);
  assert.equal((await call('authorize', approval, a.cookie)).status, 200);
  assert.equal((await call('authorize', approval, a.cookie)).status, 400);
  await db.query('UPDATE aeo_agent_registration SET next_poll_at=now() WHERE claim_hash=$1', [digest(registration.claim_token)]);
  const race = await Promise.all([call('token', claim), call('token', claim)]);
  assert.deepEqual(race.map(response => response.status).sort(), [200, 400]);
  const result = await race.find(response => response.ok)!.json();
  assert.equal(result.scope, agentScope);
  assert.ok(result.identity_assertion);
  assert.equal((await verify(result.access_token)).status, 204);
  const bearerWorkspace = await fetch(origin + '/api/aeo/session', {
    headers: { authorization: 'Bearer ' + result.access_token },
  });
  assert.equal(bearerWorkspace.status, 401);
  const exchange = fields({ grant_type: assertionGrant, assertion: result.identity_assertion });
  const wrongAudience = fields({ grant_type: assertionGrant, assertion: result.identity_assertion, resource: 'https://unrelated.example' });
  await oauthError(await call('token', wrongAudience), 'invalid_target');
  const tampered = fields({ grant_type: assertionGrant, assertion: result.identity_assertion + '.invalid' });
  await oauthError(await call('token', tampered), 'invalid_grant');
  const reissued = await call('token', exchange);
  assert.equal(reissued.status, 200);
  const reissuedToken = (await reissued.json()).access_token;
  assert.equal((await call('revoke', fields({ token: result.access_token }))).status, 200);
  assert.equal((await verify(result.access_token)).status, 401);
  assert.equal((await verify(reissuedToken)).status, 204);
  assert.equal((await call('authorize', fields({ action: 'revoke' }), b.cookie)).status, 200);
  assert.equal((await verify(reissuedToken)).status, 204);
  assert.equal((await call('authorize', fields({ action: 'revoke' }), a.cookie)).status, 200);
  assert.equal((await verify(reissuedToken)).status, 401);
  await oauthError(await call('token', exchange), 'invalid_grant');

  const expired = await (await call('register', { type: 'service_auth', login_hint: a.email })).json();
  await db.query("UPDATE aeo_agent_registration SET claim_expires_at=now()-interval '1 second' WHERE claim_hash=$1", [digest(expired.claim_token)]);
  await oauthError(await call('token', fields({ grant_type: claimGrant, claim_token: expired.claim_token })), 'expired_token');
  const renewed = await call('claim', { claim_token: expired.claim_token });
  assert.equal(renewed.status, 200);
  assert.match((await renewed.json()).user_code, /^\d{6}$/);
  assert.equal((await call('claim', { claim_token: expired.claim_token })).status, 400);

  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const redirect = 'http://127.0.0.1:28433/callback';
  const parameters = { response_type: 'code', client_id: oauthClientId, redirect_uri: redirect,
    scope: agentScope, state, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256' };
  const authorize = 'agent-access/oauth-authorize';
  const consent = await request(authorize + '?' + fields(parameters), 'GET', undefined, a.cookie);
  assert.equal(consent.status, 200);
  assert.match(await consent.text(), /Allow scans/);
  const externalRedirect = await call('oauth-authorize', fields({ ...parameters, redirect_uri: 'https://unrelated.example/callback', action: 'approve' }), a.cookie);
  assert.equal(externalRedirect.status, 400);
  assert.equal(externalRedirect.headers.get('location'), null);
  const allowed = await call('oauth-authorize', fields({ ...parameters, action: 'approve' }), a.cookie);
  assert.equal(allowed.status, 303);
  const callback = new URL(allowed.headers.get('location')!);
  assert.equal(callback.origin + callback.pathname, redirect);
  assert.equal(callback.searchParams.get('state'), state);
  const code = callback.searchParams.get('code')!;
  const tokenRequest = { grant_type: 'authorization_code', client_id: oauthClientId, redirect_uri: redirect, code };
  await oauthError(await call('token', fields({ ...tokenRequest, code_verifier: randomBytes(32).toString('base64url') })), 'invalid_grant');
  const authorized = await call('token', fields({ ...tokenRequest, code_verifier: verifier }));
  assert.equal(authorized.status, 200);
  const access = await authorized.json();
  assert.equal(access.scope, agentScope);
  assert.equal((await verify(access.access_token)).status, 204);
  await oauthError(await call('token', fields({ ...tokenRequest, code_verifier: verifier })), 'invalid_grant');
  await db.query(`UPDATE aeo_agent_credential SET expires_at=now() WHERE token_hash=$1`, [digest(access.access_token)]);
  assert.equal((await verify(access.access_token)).status, 401);
  console.log('PASS agent access consent, PKCE, claim isolation, concurrency, scope, expiry and revocation');
} finally {
  await db.end();
}
