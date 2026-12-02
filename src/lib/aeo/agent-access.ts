import { createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, randomInt, randomUUID, sign, verify } from 'node:crypto';
import { digest, rateLimit } from './auth';
import { db, transaction } from './db';

export const agentScope = 'readiness:scan';
export const claimGrant = 'urn:workos:agent-auth:grant-type:claim';
export const assertionGrant = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const claimPage = '/agent/authorize';
export const oauthAuthorizePage = '/oauth2/authorize';
export const oauthClientId = 'aeo-readiness-cli';
const claimSeconds = 600;
const pollInterval = 5;
const accessSeconds = 900;
const registrationHours = 8;
const claimPattern = /^clm_[A-Za-z0-9_-]{43}$/;
const authorizationCodePattern = /^aec_[A-Za-z0-9_-]{43}$/;
const accessPattern = /^aeor_[A-Za-z0-9_-]{43}$/;
const registrationPattern = /^reg_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const tokenEndpoint = '/oauth2/token';

const issuer = () => new URL(process.env.AEO_PUBLIC_URL || 'https://aeo.io').origin;
const opaque = (prefix: string) => prefix + randomBytes(32).toString('base64url');
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

export class AgentAccessError extends Error {
  constructor(public code: string, public status = 400) {
    super(code);
  }
}

function indexHash(value: string) {
  const secret = process.env.APP_SECRET;
  if (!secret) throw new AgentAccessError('temporarily_unavailable', 503);
  return createHmac('sha256', secret).update('aeo-agent-access\0' + value).digest('hex');
}

function signingKeys() {
  const secret = process.env.AEO_AGENT_ACCESS_SIGNING_KEY;
  if (!secret) throw new AgentAccessError('temporarily_unavailable', 503);
  const privateKey = createPrivateKey({ type: 'pkcs8', format: 'der', key: Buffer.from(secret, 'base64') });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new AgentAccessError('temporarily_unavailable', 503);
  const publicKey = createPublicKey(privateKey);
  const { crv, kty, x } = publicKey.export({ format: 'jwk' });
  const jwk = { crv, kty, x };
  const kid = createHash('sha256').update(JSON.stringify(jwk)).digest('base64url');
  return { privateKey, publicKey, jwk: { ...jwk, kid, alg: 'EdDSA', use: 'sig' } };
}

export function agentJwks() {
  return { keys: [signingKeys().jwk] };
}

export async function startAgentClaim(login: string, clientKey: string) {
  signingKeys();
  await rateLimit('agent-register:installation', 100, 3600);
  await rateLimit('agent-register:client:' + clientKey, 12, 3600);
  const loginHash = indexHash('login:' + login);
  await rateLimit('agent-register:login:' + loginHash, 5, 600);

  await db.query(`DELETE FROM aeo_agent_registration WHERE allowed_until IS NULL AND claim_expires_at<=now()-interval '20 minutes'`);
  await db.query('DELETE FROM aeo_agent_registration WHERE allowed_until<=now()');
  await db.query('DELETE FROM aeo_agent_credential WHERE expires_at<=now()');
  const id = randomUUID();
  const claimToken = opaque('clm_');
  for (let attempt = 0; attempt < 3; attempt++) {
    const userCode = String(randomInt(1000000)).padStart(6, '0');
    const codeHash = indexHash('code:' + loginHash + ':' + userCode);
    const { rows } = await db.query<{ claim_expires_at: Date }>(
      `INSERT INTO aeo_agent_registration(id,claim_hash,code_hash,login_hash,claim_expires_at)
       VALUES($1,$2,$3,$4,now()+$5*interval '1 second')
       ON CONFLICT(code_hash) DO NOTHING RETURNING claim_expires_at`,
      [id, digest(claimToken), codeHash, loginHash, claimSeconds],
    );
    if (rows.length) return {
      registration_id: 'reg_' + id, registration_type: 'service_auth',
      claim_token: claimToken, claim_url: issuer() + '/agent/identity/claim',
      claim_token_expires: rows[0].claim_expires_at.toISOString(),
      post_claim_scopes: [agentScope],
      claim: { user_code: userCode, verification_uri: issuer() + claimPage, expires_in: claimSeconds, interval: pollInterval },
    };
  }
  throw new AgentAccessError('temporarily_unavailable', 503);
}

export async function refreshAgentClaim(claimToken: string) {
  if (!claimPattern.test(claimToken)) throw new AgentAccessError('invalid_grant');
  const claimHash = digest(claimToken);
  const { rows: [claim] } = await db.query<{ login_hash: string }>(
    `SELECT login_hash FROM aeo_agent_registration WHERE claim_hash=$1 AND user_id IS NULL
     AND claim_expires_at<=now() AND created_at>now()-interval '20 minutes'`, [claimHash],
  );
  if (!claim) throw new AgentAccessError('invalid_grant');
  const code = String(randomInt(1000000)).padStart(6, '0');
  const renewed = await db.query(
    `UPDATE aeo_agent_registration SET code_hash=$2,claim_expires_at=now()+$3*interval '1 second'
     WHERE claim_hash=$1 AND user_id IS NULL AND claim_expires_at<=now()`,
    [claimHash, indexHash('code:' + claim.login_hash + ':' + code), claimSeconds],
  );
  if (!renewed.rowCount) throw new AgentAccessError('invalid_grant');
  return { user_code: code, verification_uri: issuer() + claimPage, expires_in: claimSeconds, interval: pollInterval };
}

export async function approveAgentClaim(user: { id: string; email: string }, code: string) {
  await rateLimit('agent-approval:' + user.id, 6, 600);
  if (!/^\d{6}$/.test(code)) return false;
  const loginHash = indexHash('login:' + user.email.toLowerCase());
  const { rowCount } = await db.query(
    `UPDATE aeo_agent_registration SET user_id=$1,approved_at=now(),code_hash=NULL,
       allowed_until=now()+$4*interval '1 hour'
     WHERE code_hash=$2 AND login_hash=$3 AND user_id IS NULL AND claim_expires_at>now()`,
    [user.id, indexHash('code:' + loginHash + ':' + code), loginHash, registrationHours],
  );
  return rowCount === 1;
}

export async function revokeAgentRegistrations(userId: string) {
  await db.query('UPDATE aeo_agent_registration SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);
}

function makeAssertion(id: string, expiry: Date) {
  const { privateKey, jwk } = signingKeys();
  const issued = Math.floor(Date.now() / 1000);
  const body = encode({
    iss: issuer(), sub: 'reg_' + id, aud: issuer() + tokenEndpoint,
    jti: randomUUID(), iat: issued, exp: Math.floor(expiry.getTime() / 1000), scope: agentScope,
  });
  const data = encode({ typ: 'oauth-id-jag+jwt', alg: 'EdDSA', kid: jwk.kid }) + '.' + body;
  return data + '.' + sign(null, Buffer.from(data), privateKey).toString('base64url');
}

function assertionRegistration(assertion: string) {
  if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/.test(assertion)) return null;
  const { publicKey, jwk } = signingKeys();
  try {
    const [header, body, signature] = assertion.split('.');
    if (!verify(null, Buffer.from(header + '.' + body), publicKey, Buffer.from(signature, 'base64url'))) return null;
    const type = JSON.parse(Buffer.from(header, 'base64url').toString());
    if (type.typ !== 'oauth-id-jag+jwt' || type.alg !== 'EdDSA' || type.kid !== jwk.kid) return null;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (claims.iss !== issuer() || claims.aud !== issuer() + tokenEndpoint || claims.scope !== agentScope ||
        !Number.isInteger(claims.exp) || claims.exp <= Date.now() / 1000 ||
        typeof claims.sub !== 'string' || !registrationPattern.test(claims.sub)) return null;
    return claims.sub.slice(4) as string;
  } catch {
    return null;
  }
}

const liveAccount = `EXISTS (
  SELECT 1 FROM "user" u JOIN aeo_identity i ON i.user_id=u.user_id AND i.email=u.username
  WHERE u.user_id=r.user_id AND u.deleted_at IS NULL
)`;

type AgentClient = Pick<typeof db, 'query'>;
async function issueAccess(client: AgentClient, registrationId: string) {
  const token = opaque('aeor_');
  const issued = await client.query<{ expires_in: number }>(
    `INSERT INTO aeo_agent_credential(token_hash,registration_id,expires_at)
     SELECT $1,r.id,least(now()+$3*interval '1 second',r.allowed_until) FROM aeo_agent_registration r
     WHERE r.id=$2 AND r.revoked_at IS NULL AND r.allowed_until>now() AND ${liveAccount}
     RETURNING floor(extract(epoch FROM expires_at-now()))::integer AS expires_in`,
    [digest(token), registrationId, accessSeconds],
  );
  if (!issued.rows.length) throw new AgentAccessError('invalid_grant');
  return { access_token: token, token_type: 'Bearer', scope: agentScope, expires_in: issued.rows[0].expires_in };
}

export async function completeAgentClaim(claimToken: string) {
  if (!claimPattern.test(claimToken)) throw new AgentAccessError('invalid_grant');
  const result = await transaction(async client => {
    const { rows: [claim] } = await client.query<{
      id: string; expired: boolean; too_soon: boolean; allowed_until: Date | null;
      delivered_at: Date | null; revoked_at: Date | null;
    }>(
      `SELECT id,claim_expires_at<=now() AS expired,next_poll_at>now() AS too_soon,
        allowed_until,delivered_at,revoked_at FROM aeo_agent_registration
       WHERE claim_hash=$1 FOR UPDATE`,
      [digest(claimToken)],
    );
    if (!claim || claim.delivered_at || claim.revoked_at) return { error: 'invalid_grant' } as const;
    if (claim.expired) return { error: 'expired_token' } as const;
    if (claim.too_soon) return { error: 'slow_down' } as const;
    if (!claim.allowed_until) {
      await client.query(`UPDATE aeo_agent_registration SET next_poll_at=now()+$2*interval '1 second' WHERE id=$1`,
        [claim.id, pollInterval]);
      return { error: 'authorization_pending' } as const;
    }
    const access = await issueAccess(client, claim.id);
    await client.query('UPDATE aeo_agent_registration SET delivered_at=now() WHERE id=$1', [claim.id]);
    return { response: { ...access, identity_assertion: makeAssertion(claim.id, claim.allowed_until),
      assertion_expires: claim.allowed_until.toISOString(), scopes: [agentScope] } };
  });
  if (result.error) throw new AgentAccessError(result.error);
  return result.response;
}

export async function exchangeAgentAssertion(assertion: string) {
  const id = assertionRegistration(assertion);
  if (!id) throw new AgentAccessError('invalid_grant');
  await rateLimit('agent-assertion:' + id, 6, 60);
  return issueAccess(db, id);
}

export function validLoopbackRedirect(uri: string) {
  const port = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/callback$/.exec(uri)?.[1];
  return !!port && Number(port) >= 1024 && Number(port) <= 65535 && !port.startsWith('0');
}

export async function authorizeAgentClient(userId: string, challenge: string, redirect: string) {
  signingKeys();
  await rateLimit('agent-oauth-approval:' + userId, 10, 3600);
  const code = opaque('aec_');
  await db.query(
    `INSERT INTO aeo_agent_registration(id,claim_hash,login_hash,claim_expires_at,
       user_id,approved_at,allowed_until,oauth_challenge,oauth_redirect)
     VALUES($1,$2,$3,now()+interval '2 minutes',$4,now(),now()+interval '15 minutes',$5,$6)`,
    [randomUUID(), digest(code), indexHash('oauth-account:' + userId), userId, challenge, redirect],
  );
  return code;
}

export async function exchangeAgentCode(code: string, verifier: string, redirect: string, clientId: string) {
  if (clientId !== oauthClientId || !validLoopbackRedirect(redirect) ||
      !authorizationCodePattern.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
    throw new AgentAccessError('invalid_grant');
  }
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return transaction(async client => {
    const { rows: [registration] } = await client.query<{id: string}>(
      `UPDATE aeo_agent_registration SET delivered_at=now()
       WHERE claim_hash=$1 AND oauth_challenge=$2 AND oauth_redirect=$3 AND delivered_at IS NULL
         AND claim_expires_at>now() AND revoked_at IS NULL RETURNING id`,
      [digest(code), challenge, redirect],
    );
    if (!registration) throw new AgentAccessError('invalid_grant');
    return issueAccess(client, registration.id);
  });
}

export async function revokeAgentCredential(token: string) {
  if (accessPattern.test(token)) await db.query('DELETE FROM aeo_agent_credential WHERE token_hash=$1', [digest(token)]);
}

export async function isAgentCredential(token: string) {
  if (!accessPattern.test(token)) return false;
  const result = await db.query(
    `SELECT 1 FROM aeo_agent_credential c JOIN aeo_agent_registration r ON r.id=c.registration_id
     WHERE c.token_hash=$1 AND c.expires_at>now() AND r.allowed_until>now() AND r.revoked_at IS NULL AND ${liveAccount}`,
    [digest(token)],
  );
  return result.rowCount === 1;
}
