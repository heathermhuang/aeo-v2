import { z } from 'zod';
import { principal } from '@/lib/aeo/auth';
import { AeoError, email, sameOrigin } from '@/lib/aeo/contracts';
import {
  AgentAccessError, agentJwks, agentScope, approveAgentClaim, assertionGrant, authorizeAgentClient,
  claimGrant, claimPage, completeAgentClaim, exchangeAgentAssertion, exchangeAgentCode,
  isAgentCredential, oauthAuthorizePage, oauthClientId, refreshAgentClaim, revokeAgentCredential,
  revokeAgentRegistrations, startAgentClaim, validLoopbackRedirect,
} from '@/lib/aeo/agent-access';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};
const json = (data: object, status = 200) => Response.json(data, { status, headers });
const origin = () => new URL(process.env.AEO_PUBLIC_URL || 'https://aeo.io').origin;
const maxBytes = 4096;
const routeStart = z.object({ type: z.literal('service_auth'), login_hint: email }).strict();
const claimMessage = z.object({ claim_token: z.string().max(64) }).strict();

async function boundedContent(request: Request, mime: string) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime)
    throw new AgentAccessError('invalid_request', 415);
  if (Number(request.headers.get('content-length')) > maxBytes || !request.body)
    throw new AgentAccessError('invalid_request', 400);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (length + chunk.value.byteLength > maxBytes) {
      await reader.cancel();
      throw new AgentAccessError('invalid_request', 400);
    }
    bytes.set(chunk.value, length);
    length += chunk.value.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
}

async function form(request: Request, allowed: string[]) {
  const params = new URLSearchParams(await boundedContent(request, 'application/x-www-form-urlencoded'));
  for (const key of params.keys())
    if (!allowed.includes(key) || params.getAll(key).length !== 1) throw new AgentAccessError('invalid_request');
  return params;
}

function claimHtml(state: 'sign-in' | 'form' | 'approved' | 'invalid' | 'revoked', status = 200) {
  const display = {
    'sign-in': '<p>Sign in to AEO in a separate tab, then return here and reload this page.</p><p><a href="/" target="_blank" rel="noopener">Open AEO sign-in</a></p>',
    form: '<p>Enter the six-digit code from your agent. Approving it allows the agent to run public website readiness scans for up to eight hours.</p>',
    approved: '<p>Agent access approved. Return to your agent to continue.</p>',
    invalid: '<p role="alert">This code is unavailable for your account. Verify the address you signed in with or request a new code.</p>',
    revoked: '<p>All of your AEO readiness agent access has been revoked.</p>',
  };
  const approve = state === 'form' || state === 'invalid' ? `
<form method="post" action="${claimPage}">
  <input type="hidden" name="action" value="approve">
  <label for="code">Approval code</label>
  <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
  <button type="submit">Approve agent access</button>
</form>` : '';
  const revoke = state === 'sign-in' ? '' : `
<form method="post" action="${claimPage}" class="revoke">
  <input type="hidden" name="action" value="revoke">
  <button type="submit">Revoke all my agent access</button>
</form>`;
  return page(display[state] + approve + revoke, status);
}

function page(content: string, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent access | AEO.io</title>
<style>body{font:1rem/1.55 system-ui,sans-serif;color:#172720;background:#f5f7f3;margin:0}main{max-width:30rem;margin:10vh auto;padding:0 1.25rem}h1{line-height:1.15}a{color:#155e46}label,input,button{display:block}input,button{font:inherit;padding:.55rem .85rem;margin-top:.5rem;border:1px solid #657b6e;border-radius:.4rem}button{background:#155e46;color:white;cursor:pointer}.revoke{margin-top:2rem}.revoke button{color:#155e46;background:transparent}</style>
</head><body><main><a href="/">AEO.io</a><h1>Agent access</h1>${content}</main></body></html>`,
    { status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" } });
}

const authFields = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method'];
const escapeAttribute = (value: string) => value.replace(/[&<>"]/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] || char,
);

async function authorize(request: Request) {
  const fields = request.method === 'POST'
    ? await form(request, [...authFields, 'action'])
    : new URL(request.url).searchParams;
  if (!authFields.every(field => fields.getAll(field).length === 1) ||
      [...fields.keys()].some(field => !authFields.includes(field) && field !== 'action') ||
      fields.get('client_id') !== oauthClientId || fields.get('response_type') !== 'code' ||
      fields.get('scope') !== agentScope || fields.get('code_challenge_method') !== 'S256' ||
      !validLoopbackRedirect(fields.get('redirect_uri') || '') ||
      !/^[A-Za-z0-9_-]{43}$/.test(fields.get('code_challenge') || '') ||
      !/^[A-Za-z0-9_-]{22,128}$/.test(fields.get('state') || '')) return json({ error: 'invalid_request' }, 400);

  if (request.method === 'GET') {
    try { await principal(request); }
    catch (error) { if (error instanceof AeoError && error.status === 401) return claimHtml('sign-in'); throw error; }
    const fieldsHtml = authFields.map(name =>
      '<input type="hidden" name="' + name + '" value="' + escapeAttribute(fields.get(name) || '') + '">',
    ).join('');
    return page('<p>Allow the AEO readiness CLI to run public website readiness scans for up to 15 minutes?</p>' +
      '<form method="post" action="' + oauthAuthorizePage + '">' + fieldsHtml +
      '<button name="action" value="approve">Allow scans</button>' +
      '<button name="action" value="deny">Deny access</button></form>');
  }

  sameOrigin(request);
  const user = await principal(request);
  const callback = new URL(fields.get('redirect_uri') || '');
  callback.searchParams.set('state', fields.get('state') || '');
  if (fields.get('action') === 'approve') {
    callback.searchParams.set('code', await authorizeAgentClient(user.id, fields.get('code_challenge') || '', callback.origin + callback.pathname));
  } else if (fields.get('action') === 'deny') {
    callback.searchParams.set('error', 'access_denied');
  } else {
    return json({ error: 'invalid_request' }, 400);
  }
  return new Response(null, { status: 303, headers: { ...headers, location: callback.href } });
}

async function handleAgentAccess(request: Request, action: string) {
  try {
    if (!process.env.AEO_AGENT_ACCESS_SIGNING_KEY) return json({ error: 'temporarily_unavailable' }, 503);
    if (action === 'jwks' && ['GET', 'HEAD'].includes(request.method)) return json(agentJwks());
    if (action === 'oauth-authorize' && ['GET', 'POST'].includes(request.method)) return await authorize(request);
    if (action === 'authorize') {
      if (request.method === 'GET') {
        try { await principal(request); }
        catch (error) { if (error instanceof AeoError && error.status === 401) return claimHtml('sign-in'); throw error; }
        return claimHtml('form');
      }
      if (request.method === 'POST') {
        sameOrigin(request);
        const user = await principal(request);
        const fields = await form(request, ['action', 'code']);
        if (fields.get('action') === 'revoke') {
          await revokeAgentRegistrations(user.id);
          return claimHtml('revoked');
        }
        if (fields.get('action') !== 'approve') throw new AgentAccessError('invalid_request');
        return await approveAgentClaim(user, fields.get('code') || '') ? claimHtml('approved') : claimHtml('invalid', 400);
      }
    }
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const requestOrigin = request.headers.get('origin');
    if (requestOrigin && requestOrigin !== origin()) throw new AgentAccessError('invalid_request', 403);
    if (action === 'register') {
      const input = routeStart.parse(JSON.parse(await boundedContent(request, 'application/json')));
      return json(await startAgentClaim(input.login_hint, request.headers.get('x-real-ip') || 'unknown'), 201);
    }
    if (action === 'claim') {
      const input = claimMessage.parse(JSON.parse(await boundedContent(request, 'application/json')));
      return json(await refreshAgentClaim(input.claim_token));
    }
    if (action === 'token') {
      const fields = await form(request, ['grant_type', 'claim_token', 'assertion', 'resource', 'scope', 'code', 'code_verifier', 'redirect_uri', 'client_id']);
      if (fields.has('scope') && fields.get('scope') !== agentScope) throw new AgentAccessError('invalid_scope');
      const resource = fields.get('resource');
      if (resource && ![origin(), origin() + '/api/agent-readiness/authorized-scan'].includes(resource))
        throw new AgentAccessError('invalid_target');
      if (fields.get('grant_type') === 'authorization_code') return json(await exchangeAgentCode(
        fields.get('code') || '', fields.get('code_verifier') || '', fields.get('redirect_uri') || '', fields.get('client_id') || '',
      ));
      if (fields.get('grant_type') === claimGrant) return json(await completeAgentClaim(fields.get('claim_token') || ''));
      if (fields.get('grant_type') === assertionGrant) return json(await exchangeAgentAssertion(fields.get('assertion') || ''));
      throw new AgentAccessError('unsupported_grant_type');
    }
    if (action === 'revoke') {
      const fields = await form(request, ['token', 'token_type_hint']);
      const token = fields.get('token');
      if (!token) throw new AgentAccessError('invalid_request');
      await revokeAgentCredential(token);
      return new Response(null, { status: 200, headers });
    }
    if (action === 'verify') {
      const fields = await form(request, ['token']);
      return await isAgentCredential(fields.get('token') || '')
        ? new Response(null, { status: 204, headers }) : json({ error: 'invalid_token' }, 401);
    }
    return json({ error: 'not_found' }, 404);
  } catch (error) {
    if (error instanceof AgentAccessError) return json({ error: error.code }, error.status);
    if (error instanceof AeoError) {
      if (action === 'authorize' && error.status === 401) return claimHtml('sign-in', 401);
      return json({ error: error.status === 429 ? 'rate_limited' : 'invalid_request' }, error.status);
    }
    if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError)
      return json({ error: 'invalid_request' }, 400);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function route(request: Request, { params }: { params: Promise<{ action: string }> }) {
  return handleAgentAccess(request, (await params).action);
}

export const GET = route;
export const POST = route;
