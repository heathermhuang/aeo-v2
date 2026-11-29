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
