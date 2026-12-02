export const webBotDirectoryPath = '/.well-known/http-message-signatures-directory';

const directoryOrigin = 'https://aeo.io';
const encoder = new TextEncoder();
const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const base64url = (bytes) => base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sha256(value) {
  return crypto.subtle.digest('SHA-256', encoder.encode(value));
}

async function keyPair(secret) {
  const { x, d } = JSON.parse(secret);
  if (![x, d].every((value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value))) {
    throw new Error('Invalid readiness bot signing key');
  }
  const publicJwk = { crv: 'Ed25519', kty: 'OKP', x };
  const privateKey = await crypto.subtle.importKey('jwk', { ...publicJwk, d }, 'Ed25519', false, ['sign']);
  const kid = base64url(await sha256(JSON.stringify(publicJwk)));
  return { privateKey, publicJwk: { ...publicJwk, kid, use: 'sig', alg: 'EdDSA' } };
}

async function signatureHeaders(privateKey, publicJwk, components, tag) {
  const created = Math.floor(Date.now() / 1000);
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const parameters = '(' + components.map(([name]) => name).join(' ') + ')' +
    ';created=' + created + ';expires=' + (created + 60) + ';keyid="' + publicJwk.kid +
    '";alg="ed25519";nonce="' + nonce + '";tag="' + tag + '"';
  const message = [...components, ['"@signature-params"', parameters]]
    .map(([name, value]) => name + ': ' + value).join('\n');
  const signature = await crypto.subtle.sign('Ed25519', privateKey, encoder.encode(message));
  return {
    'signature-input': 'sig1=' + parameters,
    signature: 'sig1=:' + base64(signature) + ':',
  };
}

export async function webBotDirectory(secret, request) {
  const { privateKey, publicJwk } = await keyPair(secret);
  const type = 'application/http-message-signatures-directory+json';
  const body = JSON.stringify({ keys: [publicJwk] });
  const components = [['"@authority";req', new URL(request.url).host], ['"content-type"', type]];
  const headers = {
    'content-type': type,
    'cache-control': 'public, max-age=30',
    'x-content-type-options': 'nosniff',
  };
  if (request.method === 'GET') {
    headers['content-digest'] = 'sha-256=:' + base64(await sha256(body)) + ':';
    components.push(['"content-digest"', headers['content-digest']]);
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: { ...headers, ...await signatureHeaders(privateKey, publicJwk, components, 'http-message-signatures-directory') },
  });
}

export async function webBotHeaders(secret, destination, body) {
  const { privateKey, publicJwk } = await keyPair(secret);
  const url = new URL(destination);
  const signatureAgent = JSON.stringify(directoryOrigin);
  const contentDigest = 'sha-256=:' + base64(await sha256(body)) + ':';
  const components = [
    ['"@method"', 'POST'],
    ['"@authority"', url.host],
    ['"@path"', url.pathname],
    ['"content-digest"', contentDigest],
    ['"signature-agent"', signatureAgent],
  ];
  return {
    'content-digest': contentDigest,
    'signature-agent': signatureAgent,
    ...await signatureHeaders(privateKey, publicJwk, components, 'web-bot-auth'),
    'user-agent': 'AEOReadinessBot/1.0 (+https://aeo.io/agent-readiness)',
  };
}
