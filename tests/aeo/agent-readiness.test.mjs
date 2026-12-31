import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import edge from '../../deploy/aeo-edge/worker.mjs';
import { publicScanUrl, summarizeReadiness } from '../../src/lib/aeo/edge-readiness-scan.mjs';

const env={
  AEO_AGENT_READINESS:'true',
  AEO_EDGE_MODE:'production',AEO_PREVIEW_AUTH:'Basic preview-test',
  AEO_CANONICAL_ORIGIN:'https://aeo.io',AEO_ORIGIN_URL:'https://staging.aeo.io',
  AEO_EDGE_ORIGIN_KEY:'a'.repeat(64),AEO_READINESS_RATE:{limit:async()=>({success:true})},
};
const base='https://aeo.io';
const successfulResult={
  level:5,levelName:'Agent-Native',targetUrl:base,scannedAt:'2026-11-29T14:00:00Z',
  checks:Object.fromEntries(Object.entries({
    discoverability:['robotsTxt','sitemap','linkHeaders','dnsAid'],
    contentAccessibility:['markdownNegotiation','searchForAgents'],
    botAccessControl:['robotsTxtAiRules','contentSignals','webBotAuth'],
    discovery:['apiCatalog','mcpServerCard','a2aAgentCard','agentSkills','webMcp','ard'],
  }).map(([group,ids])=>[group,Object.fromEntries(ids.map(id=>[id,{status:['searchForAgents','webBotAuth'].includes(id)?'neutral':'pass',message:'Checked evidence',privateEvidence:'synthetic-private-detail'}]))])),
};
const dispatch=(path,options={},bindings=env,origin=base)=>edge.fetch(new Request(origin+path,options),bindings);
const post=(path,body,headers={})=>dispatch(path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
const rpc=(method,params={},id=1)=>({jsonrpc:'2.0',id,method,params});
const read=(path)=>dispatch(path).then(r=>r.json());

test('publishes live protocol descriptors, a sitemap, honest crawler signals, and a retrievable checksummed skill',async()=>{
  const robots=await (await dispatch('/robots.txt')).text();
  assert.match(robots,/User-agent: \*\nContent-Signal: search=yes, ai-input=yes, ai-train=no/);
  assert.match(robots,/Disallow: \/api\//);
  assert.match(robots,/Sitemap: https:\/\/aeo.io\/sitemap.xml/);
  const sitemap=await (await dispatch('/sitemap.xml')).text();
  assert.match(sitemap,/<loc>https:\/\/aeo.io\/agent-readiness<\/loc>/);
  const catalog=await dispatch('/.well-known/api-catalog');
  assert.equal(catalog.headers.get('content-type'),'application/linkset+json');
  const entry=(await catalog.json()).linkset[0];
  const schema=await read(new URL(entry['service-desc'][0].href).pathname);
  assert.ok(schema.paths[new URL(entry.anchor).pathname].post);
  const mcp=await read('/.well-known/mcp/server-card.json');
  assert.equal(mcp.transport.endpoint,base+'/mcp');
  const a2a=await read('/.well-known/agent-card.json');
  assert.equal(a2a.supportedInterfaces[0].url,base+'/a2a');
  const ard=await read('/.well-known/ai-catalog.json');
  assert.equal(ard.entries.length,3);
  for(const item of ard.entries) assert.equal((await dispatch(new URL(item.url).pathname)).status,200);
  assert.equal((await read('/.well-known/did.json')).id,ard.host.identifier);
  const [skill]=(await read('/.well-known/agent-skills/index.json')).skills;
  const bytes=await (await dispatch(skill.url)).arrayBuffer();
  assert.equal(skill.digest,'sha256:'+createHash('sha256').update(Buffer.from(bytes)).digest('hex'));
});

test('negotiates Markdown and keeps readiness surfaces behind the existing preview gate',async()=>{
  const html=await dispatch('/agent-readiness');
  assert.match(await html.text(),/id="readiness-form"/);
  const response=await dispatch('/',{headers:{accept:'text/markdown'}});
  assert.match(response.headers.get('content-type'),/^text\/markdown/);
  assert.match(response.headers.get('vary'),/Accept/i);
  assert.match(response.headers.get('link'),/rel="api-catalog"/);
  assert.match(await response.text(),/agent-readiness/);
  const head=await dispatch('/sitemap.xml',{method:'HEAD'});
  assert.equal(await head.text(),'');
  const preview='https://aeo-v2-edge.synthetic.workers.dev';
  assert.equal((await dispatch('/agent-readiness',{},env,preview)).status,401);
  const allowed=await dispatch('/agent-readiness',{headers:{authorization:env.AEO_PREVIEW_AUTH}},env,preview);
  assert.equal(allowed.status,200);
  assert.match(allowed.headers.get('x-robots-tag'),/noindex/);
  assert.match(allowed.headers.get('cache-control'),/private, no-store/);
  const disabled=await dispatch('/agent-readiness',{}, {...env,AEO_AGENT_READINESS:'false'});
  assert.equal(disabled.status,302);
});

test('normalizes a public site and rejects credentials, private labels, IP literals, and query strings',()=>{
  assert.equal(publicScanUrl('aeo.io/docs').href,base+'/docs');
  for(const bad of ['https://127.0.0.1','https://0x7f000001','https://[::1]','https://host.internal','https://user:key@aeo.io','https://aeo.io/?secret=1','http://aeo.io','https://example.com:1234']){
    assert.throws(()=>publicScanUrl(bad),/HTTPS URL|HTTPS website/);
  }
  const model=summarizeReadiness(successfulResult,base+'/');
  assert.deepEqual(model.coverage,{passed:13,checksReported:13,percent:100});
  assert.ok(!JSON.stringify(model).includes('synthetic-private-detail'));
  assert.throws(()=>summarizeReadiness({...successfulResult,checks:{discoverability:{robotsTxt:{status:'pass'}}}},base+'/'),/omitted/);
});

test('REST, MCP, and A2A invoke the same bounded scanner and retain existing private auth guards',async()=>{
  const original=globalThis.fetch;
  let requests=0, upstreamStatus=200;
  globalThis.fetch=async (url,options)=>{
    requests++;
    assert.equal(url,'https://isitagentready.com/api/scan');
    assert.equal(options.redirect,'manual');
    assert.deepEqual(JSON.parse(options.body),{url:base+'/'});
    assert.equal(options.headers.authorization,undefined);
    assert.equal(options.headers.cookie,undefined);
    return Response.json(upstreamStatus===200?successfulResult:{error:'upstream failed'},{
      status:upstreamStatus,
      headers:upstreamStatus===302?{location:'https://elsewhere.example/'}:{},
    });
  };
  try{
    const init=await (await post('/mcp',rpc('initialize',{protocolVersion:'2025-06-18'}))).json();
    assert.equal(init.result.protocolVersion,'2025-06-18');
    assert.equal((await post('/mcp',{jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
    const listed=await (await post('/mcp',rpc('tools/list'))).json();
    assert.equal(listed.result.tools[0].name,'scan_site');
    const result=await (await post('/mcp',rpc('tools/call',{name:'scan_site',arguments:{url:base}}))).json();
    assert.equal(result.result.structuredContent.level,5);
    const a2a=await (await post('/a2a',rpc('SendMessage',{message:{role:'ROLE_USER',messageId:'test',parts:[{text:base}]}}))).json();
    assert.equal(JSON.parse(a2a.result.message.parts[0].text).level,5);
    assert.equal((await post('/api/agent-readiness/scan',{url:base})).status,200);
    assert.equal((await post('/api/agent-readiness/scan',{url:base},{origin:'https://elsewhere.example'})).status,403);
    assert.equal((await post('/api/aeo/login',{email:'example@gmail.com'},{origin:'https://elsewhere.example'})).status,403);
    assert.equal((await dispatch('/api/agent-readiness/scan',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({url:base})},{...env,AEO_READINESS_RATE:{limit:async()=>({success:false})}})).status,429);
    assert.equal(requests,3);
    upstreamStatus=302;
    assert.equal((await post('/api/agent-readiness/scan',{url:base})).status,503);
    assert.equal(requests,4);
    upstreamStatus=503;
    assert.equal((await post('/api/agent-readiness/scan',{url:base})).status,503);
  }finally{globalThis.fetch=original;}
});

test('serves a real WebMCP tool whose execute callback invokes the public scan API',async()=>{
  const script=await (await dispatch('/agent-readiness.mjs')).text();
  let tool, request;
  runInNewContext(script,{
    document:{querySelector:()=>null,modelContext:{registerTool:value=>{tool=value;}}},
    navigator:{},Map,JSON,Promise,Error,
    fetch:async (path,options)=>{request={path,...options};return Response.json({level:5});},
  });
  assert.equal(tool.name,'scan_site');
  const output=await tool.execute({url:base});
  assert.equal(request.path,'/api/agent-readiness/scan');
  assert.equal(request.credentials,'omit');
  assert.deepEqual(JSON.parse(request.body),{url:base});
  assert.equal(JSON.parse(output.content[0].text).level,5);
});

test('searches the public corpus and ranks a matching public source without exposing workspace routes',async()=>{
 const result=await dispatch('/.well-known/search?q=How+do+I+publish+a+sitemap%3F');
 assert.equal(result.status,200);
 assert.match(result.headers.get('content-type'),/^text\/markdown/);
 assert.equal(result.headers.get('accept-query'),'text/plain, application/json');
 assert.equal(result.headers.get('cache-control'),'no-store');
 const text=await result.text();
 assert.match(text,/^# Search results for: "How do I publish a sitemap\?"/);
 const firstResult = text.split('\n').find(line => line.startsWith('## https://'));
 assert.match(firstResult,/^## https:\/\/aeo.io\/agent-readiness \(score: /);
 assert.match(text,/Serve a sitemap of canonical public URLs/);
 assert.ok(!text.includes('https://aeo.io/api/aeo/'));
 assert.ok((text.match(/^## https:\/\/aeo.io\//gm)??[]).length<=3);
 const none=await dispatch('/.well-known/search?q=quasarxyz-neutronxyz');
 assert.equal(none.status,200);
 assert.match(await none.text(),/No results found\./);
});

test('serves GET, HEAD and documented QUERY requests and rejects malformed or oversized input',async()=>{
 const route='/.well-known/search';
 const get=await (await dispatch(route+'?q=WebMCP')).text();
 for(const [type,body] of [['text/plain','WebMCP\n'],['application/json','{"q":"WebMCP"}']]){
  const reply=await dispatch(route,{method:'QUERY',headers:{'content-type':type},body});
  assert.equal(reply.status,200);
  assert.equal(await reply.text(),get);
 }
 const head=await dispatch(route+'?q=WebMCP',{method:'HEAD'});
 assert.equal(head.status,200);
 assert.equal(await head.text(),'');
 assert.equal((await dispatch(route)).status,400);
 assert.equal((await dispatch(route+'?q=robots&q=sitemap')).status,400);
 assert.equal((await dispatch(route+'?q='+('a'.repeat(321)))).status,400);
 assert.equal((await dispatch(route+'?q=%00sitemap')).status,400);
 assert.equal((await dispatch(route,{method:'POST'})).status,405);
 assert.equal((await dispatch(route,{method:'QUERY',headers:{'content-type':'text/html'},body:'hi'})).status,415);
 assert.equal((await dispatch(route,{method:'QUERY',headers:{'content-type':'text/plain'},body:'z'.repeat(5000)})).status,400);
 assert.equal((await dispatch(route,{method:'QUERY',headers:{'content-type':'application/json'},body:'{"q":5}'})).status,400);
});

test('advertises the search URL in HTML and negotiated Markdown and includes the docs in the sitemap',async()=>{
 const {readinessHead}=await import('../../deploy/aeo-edge/readiness.mjs');
 const htmlSources=[readinessHead];
 for(const path of ['/agent-readiness','/docs/agent-search']) {
  const response=await dispatch(path);
  assert.equal(response.status,200);
  htmlSources.push(await response.text());
 }
 for(const source of htmlSources){
  assert.ok(source.includes('name="agent:endpoint" content="https://aeo.io/.well-known/search?q={query}"'));
  assert.ok(source.includes('name="agent:method" content="GET"'));
  assert.ok(source.includes('name="agent:documentation" content="https://aeo.io/docs/agent-search"'));
  assert.ok(source.includes('name="agent:instructions"'));
 }
 for(const path of ['/','/agent-readiness','/docs/agent-search']){
  const response=await dispatch(path,{headers:{accept:'text/markdown'}});
  const markdown=await response.text();
  assert.ok(markdown.startsWith('---\nagent:\n'));
  assert.ok(markdown.includes('endpoint: "https://aeo.io/.well-known/search?q={query}"'));
  assert.ok(markdown.includes('documentation: "https://aeo.io/docs/agent-search"'));
  assert.match(response.headers.get('vary'),/Accept/i);
 }
 assert.match(await (await dispatch('/sitemap.xml')).text(),/<loc>https:\/\/aeo.io\/docs\/agent-search<\/loc>/);
 const skill=await (await dispatch('/.well-known/agent-skills/improve-agent-readiness/SKILL.md')).text();
 assert.ok(skill.startsWith('---\nname: improve-agent-readiness'));
 const search=await dispatch('/.well-known/search?q=sitemap',{},env,'https://aeo-v2-edge.synthetic.workers.dev');
 assert.equal(search.status,401);
});

test('Poppy discovers and invokes AEO’s signed-out public interfaces', async () => {
  const poppy = await read('/.well-known/poppy.json');
  assert.equal(poppy.protocol_version, '0.1');
  assert.deepEqual(poppy.web, {});
  const current = await read(new URL(poppy.supported_versions['1.0']).pathname);
  assert.equal(current.protocol_version, '1.0');
  assert.deepEqual(current.organization, poppy.organization);
  assert.equal(poppy.organization.domain, 'aeo.io');
  assert.equal((await dispatch(new URL(current.apis[0].url).pathname)).status, 200);

  const { result } = await (await post(new URL(current.apis[1].url).pathname,
    rpc('tools/list'), { 'poppy-session': 'ignored-by-public-interface', 'poppy-version': '1.0' })).json();
  assert.equal(result.tools[0].name, 'scan_site');

  const privateOperation = await dispatch('/api/aeo/logout', {
    method: 'POST', headers: { 'poppy-session': 'ignored-by-public-interface' },
  });
  assert.equal(privateOperation.status, 403);
});

test('verifies both the Web Bot Auth directory and an actual outbound scan request', async () => {
  const signingKey = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  const bindings = { ...env, AEO_READINESS_BOT_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', signingKey.privateKey)) };
  const route = '/.well-known/http-message-signatures-directory';
  assert.equal((await dispatch(route)).status, 404);
  const directory = await dispatch(route, {}, bindings);
  const directoryBody = await directory.text();
  assert.equal(directory.status, 200);
  assert.equal(directory.headers.get('content-type'), 'application/http-message-signatures-directory+json');
  const { keys: [publicJwk] } = JSON.parse(directoryBody);
  assert.equal(publicJwk.d, undefined);
  const key = await crypto.subtle.importKey('jwk', publicJwk, 'Ed25519', false, ['verify']);

  async function verify(headers, components, body, tag) {
    const input = headers.get('signature-input').slice('sig1='.length);
    const signature = Buffer.from(headers.get('signature').match(/^sig1=:([^:]+):$/)[1], 'base64');
    assert.ok(input.includes('keyid="' + publicJwk.kid + '"'));
    assert.match(input, new RegExp('tag="' + tag + '"$'));
    assert.equal(headers.get('content-digest'), 'sha-256=:' + createHash('sha256').update(body).digest('base64') + ':');
    const message = [...components, ['"content-digest"', headers.get('content-digest')]];
    if (tag === 'web-bot-auth') message.push(['"signature-agent"', '"https://aeo.io"']);
    message.push(['"@signature-params"', input]);
    const canonicalized = message.map(([name, value]) => name + ': ' + value).join('\n');
    assert.ok(await crypto.subtle.verify('Ed25519', key, signature, Buffer.from(canonicalized)));
    assert.equal(await crypto.subtle.verify('Ed25519', key, signature, Buffer.from(canonicalized + '!')), false);
  }

  await verify(directory.headers, [['"@authority";req', 'aeo.io'],
    ['"content-type"', directory.headers.get('content-type')]], directoryBody, 'http-message-signatures-directory');
  const { scanReadiness } = await import('../../src/lib/aeo/edge-readiness-scan.mjs');
  await scanReadiness(base, new Request(base), bindings, async (url, request) => {
    assert.equal(url, 'https://isitagentready.com/api/scan');
    assert.equal(new Headers(request.headers).get('signature-agent'), '"https://aeo.io"');
    await verify(new Headers(request.headers), [['"@method"', 'POST'], ['"@authority"', 'isitagentready.com'],
      ['"@path"', '/api/scan']], request.body, 'web-bot-auth');
    return Response.json(successfulResult);
  });
});

test('OAuth discovery routes only to the scoped authorization service and protected scan', async () => {
  const bindings = { ...env, AEO_AGENT_AUTH: 'true' };
  const protectedPath = '/api/agent-readiness/authorized-scan';
  const lookup = '/.well-known/oauth-protected-resource';
  const token = 'aeor_' + 'r'.repeat(43);
  const api = await dispatch(protectedPath, { method: 'POST' }, bindings);
  assert.equal(api.status, 401);
  assert.ok(api.headers.get('www-authenticate').includes(base + lookup + protectedPath));
  assert.equal((await dispatch('/auth.md')).status, 404);
  assert.match(await (await dispatch('/auth.md', {}, bindings)).text(), /^# auth.md/);
  assert.equal((await dispatch('/api/aeo/agent-access/verify', {}, bindings)).status, 404);

  const [prm, scoped, oauth, poppy] = await Promise.all([
    lookup, lookup + protectedPath, '/.well-known/oauth-authorization-server', '/.well-known/poppy-1.0.json',
  ].map(path => dispatch(path, {}, bindings).then(response => response.json())));
  assert.equal(prm.resource, base);
  assert.deepEqual(prm.authorization_servers, [oauth.issuer]);
  assert.equal(scoped.resource, base + protectedPath);
  assert.ok(oauth.protected_resources.includes(base));
  assert.deepEqual(poppy.auth, { issuer: base, disabled: true });
  assert.deepEqual(oauth.code_challenge_methods_supported, ['S256']);

  const original = globalThis.fetch;
  const events = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    events.push(url.host + url.pathname);
    if (url.pathname.endsWith('/verify')) {
      assert.equal(input.headers.get('authorization'), null);
      assert.equal(input.headers.get('cookie'), null);
      assert.equal(new URLSearchParams(await input.text()).get('token'), token);
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/oauth-authorize')) {
      assert.equal(url.searchParams.get('client_id'), 'aeo-readiness-cli');
      assert.equal(input.headers.get('cookie'), 'test-session=1');
      return new Response('Consent');
    }
    assert.equal(url.host, 'isitagentready.com');
    assert.equal(options.headers.authorization, undefined);
    return Response.json(successfulResult);
  };
  try {
    assert.equal(await (await dispatch('/oauth2/authorize?client_id=aeo-readiness-cli',
      { headers: { cookie: 'test-session=1' } }, bindings)).text(), 'Consent');
    const response = await dispatch(protectedPath, { method: 'POST',
      headers: { authorization: 'Bearer ' + token, cookie: 'omit-session=1', 'content-type': 'application/json' },
      body: JSON.stringify({ url: base }) }, bindings);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).level, 5);
    assert.deepEqual(events, ['staging.aeo.io/api/aeo/agent-access/oauth-authorize',
      'staging.aeo.io/api/aeo/agent-access/verify', 'isitagentready.com/api/scan']);
  } finally {
    globalThis.fetch = original;
  }
});

test('both advertised Auth.md registration formats use the same account approval flow', async () => {
  const bindings = { ...env, AEO_AGENT_AUTH: 'true' };
  const discovery = await (await dispatch('/.well-known/oauth-authorization-server', {}, bindings)).json();
  assert.deepEqual(discovery.agent_auth.identity_types_supported, ['service_auth', 'identity_assertion']);
  assert.deepEqual(discovery.agent_auth.identity_assertion.assertion_types_supported, ['verified_email']);
  const modern = { type: 'service_auth', login_hint: 'owner@example.com' };
  const legacy = { type: 'identity_assertion', assertion_type: 'verified_email', assertion: 'owner@example.com' };
  const original = globalThis.fetch;
  try {
    const calls = [];
    globalThis.fetch = async request => {
      assert.equal(new URL(request.url).pathname, '/api/aeo/agent-access/register');
      assert.equal(request.headers.has('cookie'), false);
      const input = await request.json();
      calls.push(input);
      if (input.type !== 'service_auth') return Response.json({ error: 'invalid_request' }, { status: 400 });
      return Response.json({
        registration_type: 'service_auth', claim_token: 'fixture-only',
        claim: { user_code: '123456', verification_uri: base + '/agent/authorize' },
      }, { status: 201 });
    };
    const register = (body, path = '/agent/identity', origin = base) => dispatch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie: 'not-for-agent-registration=1' },
      body: JSON.stringify(body),
    }, bindings);
    const modernReceipt = await register(modern);
    assert.equal(modernReceipt.status, 201);
    assert.equal((await modernReceipt.json()).registration_type, 'service_auth');
    const legacyReceipt = await register(legacy, '/agent/auth');
    assert.equal(legacyReceipt.status, 200);
    const body = await legacyReceipt.json();
    assert.equal(body.registration_type, 'email-verification');
    assert.equal(body.claim.user_code, '123456');
    assert.equal(body.access_token, undefined);
    assert.deepEqual(calls, [modern, modern]);
    assert.equal((await register({ ...legacy, assertion_type: 'id-jag' })).status, 400);
    assert.equal((await register({ ...legacy, bypass: true })).status, 400);
    assert.equal((await register(legacy, '/agent/identity', 'https://unrelated.example')).status, 403);
  } finally {
    globalThis.fetch = original;
  }
});
