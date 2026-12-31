import { webBotDirectory, webBotDirectoryPath } from '../../src/lib/aeo/edge-web-bot-auth.mjs';
import {
  agentSearchDocsHtml, agentSearchDocsMarkdown, agentSearchHtmlMeta, agentSearchMarkdown,
  indexPublicDocuments, searchDocsPath, searchPath, servePublicSearch,
} from '../../src/lib/aeo/edge-agent-search.mjs';
import { boundedJson, ReadinessError, readinessRepairMarkdown, scanReadiness } from '../../src/lib/aeo/edge-readiness-scan.mjs';
import { readinessHtml, readinessScript } from './readiness-page.mjs';

const base = 'https://aeo.io';
const version = '1.0.0';
const toolName = 'scan_site';
const description = 'Check a public website for AI-agent readiness and return evidence and repair guidance.';
const uiPath = '/agent-readiness';
const apiPath = '/api/agent-readiness/scan';
const skillsPath = '/.well-known/agent-skills/index.json';
const skillPath = '/.well-known/agent-skills/improve-agent-readiness/SKILL.md';
const catalogPath = '/.well-known/api-catalog';
const mcpCardPath = '/.well-known/mcp/server-card.json';
const a2aCardPath = '/.well-known/agent-card.json';
const aiCatalogPath = '/.well-known/ai-catalog.json';
const openapiPath = '/openapi/agent-readiness.json';
const scriptPath = '/agent-readiness.mjs';
const commonHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export const readinessLinks = [
  `<${catalogPath}>; rel="api-catalog"; type="application/linkset+json"`,
  `<${openapiPath}>; rel="service-desc"; type="application/json"`,
  `<${uiPath}>; rel="service-doc"; type="text/html"`,
  `<${mcpCardPath}>; rel="mcp-server-card"; type="application/json"`,
  `<${aiCatalogPath}>; rel="ai-catalog"; type="application/json"`,
].join(', ');

export const readinessHead = `<link rel="ai-catalog" href="${aiCatalogPath}">${agentSearchHtmlMeta}<script type="module" src="${scriptPath}"></script>`;
export const readinessFooter = '<a href="/agent-readiness">Agent readiness check</a>';

const skills = `---
name: improve-agent-readiness
description: Measure a website’s agent readiness, repair applicable public discovery gaps, and verify changes with a fresh scan.
---

# Improve agent readiness

1. Scan the public website in [AEO Agent readiness](https://aeo.io/agent-readiness) or call \`scan_site\` on the [AEO MCP server](https://aeo.io/mcp).
2. Repair failed scored checks using each check's reference. Preserve intentional crawler, training, and authentication policies. Publish only real service descriptions.
3. Deploy the changes and scan the same public URL again. Check the reported scan time and review any failed or unavailable check.
4. For a site search change, hold the question and expected facts constant. Save the original ranked passages and repeat the question after verifying indexing freshness.

The service accepts a public HTTPS URL without a query string or credentials and returns the scanner’s observed level, per-check result, and remediation guidance. It does not need access to your workspace or source code.
`;

const pageMarkdown = `# AEO Agent readiness

Scan a public website for agent discovery, content access, crawler policy, and protocol support. Review each finding, apply the fixes that fit your site, then rerun the scan.

- [Run an agent readiness check](${base}${uiPath})
- [Read the API description](${base}${openapiPath})
- [Discover agent interfaces](${base}${aiCatalogPath})
- [Read the repair skill](${base}${skillPath})
- [Search AEO.io for agents](${base}${searchDocsPath})

AEO uses Cloudflare Agent Readiness for the observed level. AEO organizes the checks and points to public protocol documentation. Only public, credential-free HTTPS URLs are accepted.

Agent readiness measures public technical capabilities. In the AEO workspace, search checks help verified site owners review ranked passages and compare a correction after fresh indexing.
`;

const checkerMarkdown = pageMarkdown + '\n## Repair guidance\n\n' + readinessRepairMarkdown() + '\n';
const publicPages = { '/': pageMarkdown, [uiPath]: checkerMarkdown, [searchDocsPath]: agentSearchDocsMarkdown };
const publicSearchIndex = indexPublicDocuments({ ...publicPages, [skillPath]: skills });

const inputSchema = {
  type: 'object', properties: { url: { type: 'string', description: 'Public HTTPS URL without credentials or query parameters.' } },
  required: ['url'], additionalProperties: false,
};
const tool = { name: toolName, title: 'Scan website readiness', description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: true } };
const mcpCard = {
  serverInfo: {name:'AEO Agent Readiness', version, description},
  protocolVersion: '2025-06-18',
  transport: { type: 'streamable-http', endpoint: base+'/mcp' },
  capabilities: {tools:{}},
  authentication: {required:false},
  tools:[tool],
};
const a2aCard = {
  name:'AEO Agent Readiness', description, version, documentationUrl:base+uiPath,
  supportedInterfaces:[{url:base+'/a2a',protocolBinding:'JSONRPC',protocolVersion:'1.0'}],
  capabilities:{streaming:false,pushNotifications:false,extendedAgentCard:false},
  defaultInputModes:['text/plain'], defaultOutputModes:['text/plain','application/json'],
  skills:[{id:toolName,name:'Scan website readiness',description,tags:['agent-readiness','website-audit'],examples:['Scan https://aeo.io for agent readiness.']}],
};
const apiCatalog = {
  linkset: [{anchor:base+apiPath,
    'service-desc':[{href:base+openapiPath,type:'application/json',title:'AEO Readiness OpenAPI'}],
    'service-doc':[{href:base+uiPath,type:'text/html',title:'AEO Agent readiness'}],
    status:[{href:base+'/api/aeo/health',type:'application/json'}],
  }],
};
const openapi = {
  openapi:'3.1.0',
  info:{title:'AEO Agent Readiness API',description,version},
  servers:[{url:base}],
  paths:{
    [apiPath]:{post:{
      operationId:toolName, summary:'Scan one public website',
      requestBody:{required:true,content:{'application/json':{schema:inputSchema}}},
      responses:{
        200:{description:'Observed agent readiness report',content:{'application/json':{schema:{
          type:'object',required:['checkedUrl','provider','level','coverage','checks'],
          properties:{
            checkedUrl:{type:'string',format:'uri'},scannedUrl:{type:'string',format:'uri'},
            scannedAt:{type:['string','null']},provider:{type:'string'},level:{type:'integer',minimum:0,maximum:5},
            levelName:{type:'string'},coverage:{type:'object',properties:{passed:{type:'integer'},checksReported:{type:'integer'},percent:{type:'integer'}}},
            checks:{type:'array',items:{type:'object',properties:{id:{type:'string'},label:{type:'string'},category:{type:'string'},status:{type:'string'},scored:{type:'boolean'},finding:{type:'string'},fix:{type:'string'},reference:{type:'string',format:'uri'}}}},
          },
        }}}},
        400:{description:'Invalid public URL or request body'},
        429:{description:'Scan limit reached'},
        503:{description:'Upstream scanner unavailable'},
      },
    }},
  },
};
const poppyPath = '/.well-known/poppy.json';
const poppyCurrentPath = '/.well-known/poppy-1.0.json';
const poppyManifest = {
  organization: { name: 'AEO.io', domain: 'aeo.io', logo_uri: base + '/aeo-icon.svg' },
  apis: [
    { type: 'openapi', url: base + openapiPath, description: 'Audit public websites for agent readiness and get evidence and repair guidance.' },
    { type: 'mcp', url: base + '/mcp', description: 'Run the public scan_site tool.' },
  ],
  web: {},
};
const aiCatalog = {
  specVersion:'1.0',
  host:{displayName:'AEO',identifier:'did:web:aeo.io'},
  entries:[
    ['mcp','application/mcp-server-card+json',mcpCardPath],
    ['a2a','application/a2a-agent-card+json',a2aCardPath],
    ['api','application/vnd.oai.openapi+json',openapiPath],
  ].map(([name,type,path])=>({
    identifier:'urn:air:aeo.io:readiness:'+name,displayName:'AEO Agent Readiness '+name.toUpperCase(),type,url:base+path,
    representativeQueries:['Check a public website for agent readiness','Find and fix a website’s AI-agent discovery gaps'],
  })),
};
const did = {
  '@context':'https://www.w3.org/ns/did/v1',id:'did:web:aeo.io',
  service:[{id:'did:web:aeo.io#readiness',type:'AgentReadiness',serviceEndpoint:base+aiCatalogPath}],
};

function resource(request, body, type, extra = {}) {
  const headers = {...commonHeaders,'content-type':type,'cache-control':'public, max-age=300','access-control-allow-origin':'*',...extra};
  return new Response(request.method === 'HEAD' ? null : body,{headers});
}
function document(request,data,type='application/json; charset=utf-8'){
  return resource(request,JSON.stringify(data),type);
}
function json(data,status=200,extra={}){
  return Response.json(data,{status,headers:{...commonHeaders,'cache-control':'no-store',...extra}});
}

export function wantsMarkdown(accept) {
  const media = (accept || '').split(',').map(value => {
    const [type,...params] = value.toLowerCase().trim().split(';');
    const quality = params.find(p=>p.trim().startsWith('q='));
    return {type:type.trim(),q:quality===undefined?1:Number(quality.trim().slice(2))};
  });
  const md = media.find(v=>v.type==='text/markdown');
  const html = media.find(v=>v.type==='text/html');
  return Boolean(md && md.q > 0 && (!html || md.q >= html.q));
}

const publicResources = new Set([
  '/robots.txt','/sitemap.xml','/llms.txt',uiPath,scriptPath,catalogPath,mcpCardPath,searchPath,searchDocsPath,
  '/.well-known/mcp.json',a2aCardPath,skillsPath,skillPath,aiCatalogPath,openapiPath,'/.well-known/did.json',
  poppyPath,poppyCurrentPath,webBotDirectoryPath,
]);
const endpoints = new Set([apiPath,'/mcp','/a2a']);
export function readinessApplies(path, request) {
  return publicResources.has(path) || endpoints.has(path) ||
    path === '/' && ['GET','HEAD'].includes(request.method) && wantsMarkdown(request.headers.get('accept'));
}
const supportedVersions = new Set(['2024-11-05','2025-03-26','2025-06-18','2025-11-25']);
function rpcError(id,code,message){return json({jsonrpc:'2.0',id:id??null,error:{code,message}});}
function rpcResult(id,result){return json({jsonrpc:'2.0',id,result});}

async function protocol(path,data,request,env){
  if (data?.jsonrpc!=='2.0' || typeof data.method!=='string') return rpcError(null,-32600,'Invalid Request');
  const {id,method,params}=data;
  if(path==='/mcp') {
    if(method.startsWith('notifications/')&&id===undefined) return new Response(null,{status:202});
    if(typeof id!=='string'&&typeof id!=='number') return rpcError(null,-32600,'Request requires an ID');
    if(method==='initialize') return rpcResult(id,{
      protocolVersion:supportedVersions.has(params?.protocolVersion)?params.protocolVersion:'2025-06-18',
      capabilities:mcpCard.capabilities, serverInfo:{name:'aeo-agent-readiness',version},
    });
    if(method==='ping') return rpcResult(id,{});
    if(method==='tools/list') return rpcResult(id,{tools:[tool]});
    if(method==='tools/call'&&params?.name===toolName) {
      try {
        const report=await scanReadiness(params.arguments?.url,request,env);
        return rpcResult(id,{content:[{type:'text',text:JSON.stringify(report)}],structuredContent:report});
      } catch(error) {
        if (!(error instanceof ReadinessError)) throw error;
        return rpcResult(id,{isError:true,content:[{type:'text',text:error.message}]});
      }
    }
  } else if(path==='/a2a'&&method==='SendMessage') {
    if(typeof id!=='string'&&typeof id!=='number') return rpcError(null,-32600,'Request requires an ID');
    const requestedVersion=request.headers.get('a2a-version');
    if (requestedVersion && requestedVersion!=='1.0') return rpcError(id,-32602,'Supported A2A protocol version: 1.0.');
    const msg=params?.message;
    if(msg?.role!=='ROLE_USER' || !msg.messageId || !Array.isArray(msg.parts)) {
      return rpcError(id,-32602,'Send a user message with a messageId and text part.');
    }
    const part=msg.parts.find(p=>typeof p?.text==='string');
    const url=part?.text.match(/https:\/\/[^\s<>"']+/i)?.[0];
    if (!url) return rpcError(id,-32602,'Send a text part containing a public HTTPS URL.');
    try {
      const report=await scanReadiness(url,request,env);
      return rpcResult(id,{message:{messageId:crypto.randomUUID(),role:'ROLE_AGENT',parts:[{text:JSON.stringify(report)}]}});
    } catch(error){
      if(!(error instanceof ReadinessError)) throw error;
      return rpcError(id,-32000,error.message);
    }
  }
  return rpcError(id,-32601,'Method not supported');
}

export async function handleReadiness(request,env,path){
  const markdown = 'text/markdown; charset=utf-8';
  if (path === searchPath) return servePublicSearch(request, publicSearchIndex);
  if (endpoints.has(path)) {
    if (request.method !== 'POST') return json({error:'Use POST.'},405,{allow:'POST'});
    const origin=request.headers.get('origin');
    if (origin && origin!==new URL(request.url).origin) return json({error:'Use the same website origin.'},403);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json') {
      return json({error:'Send application/json.'},415);
    }
    let input;
    try { input=await boundedJson(request,8192); } catch { return json({error:'Send a valid, bounded JSON body.'},400); }
    if(path!==apiPath) return protocol(path,input,request,env);
    try { return json(await scanReadiness(input?.url,request,env)); }
    catch(error) {
      if (error instanceof ReadinessError) return json({error:error.message},error.status,error.status===429?{'retry-after':'60'}:{});
      throw error;
    }
  }
  if (!['GET','HEAD'].includes(request.method)) return json({error:'Use GET or HEAD.'},405,{allow:'GET, HEAD'});
  if(path==='/'||path==='/llms.txt') return resource(request,path==='/' ? agentSearchMarkdown(pageMarkdown) : pageMarkdown,markdown,{
    link:readinessLinks,vary:'Accept',...(path==='/'?{'cache-control':'private, no-store'}:{}),
  });
  if(path===uiPath || path===searchDocsPath) {
    if(wantsMarkdown(request.headers.get('accept'))) {
      return resource(request,agentSearchMarkdown(publicPages[path]),markdown,{vary:'Accept',link:readinessLinks});
    }
    return resource(request,path === uiPath ? readinessHtml : agentSearchDocsHtml,'text/html; charset=utf-8',{vary:'Accept',link:readinessLinks,
      'content-security-policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    });
  }
  if(path===scriptPath) return resource(request,readinessScript,'text/javascript; charset=utf-8');
  if(path==='/robots.txt') return resource(request,
    `User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: /\nDisallow: /api/\nAllow: /api/agent-readiness/\n\nSitemap: ${base}/sitemap.xml\nAgentmap: ${base}${aiCatalogPath}\n`,'text/plain; charset=utf-8');
  if(path==='/sitemap.xml') return resource(request,
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.keys(publicPages).map(path => `<url><loc>${base}${path}</loc></url>`).join('')}</urlset>\n`,
    'application/xml; charset=utf-8');
  if(path===catalogPath) return document(request,apiCatalog,'application/linkset+json');
  if(path===poppyPath || path===poppyCurrentPath) {
    if(path === poppyPath) return document(request,{
      protocol_version: '0.1',
      supported_versions: { '1.0': base + poppyCurrentPath },
      organization: poppyManifest.organization,
      web: poppyManifest.web,
    });
    const auth = env.AEO_AGENT_AUTH === 'true' ? { auth: { issuer: base, disabled: true } } : {};
    return document(request,{protocol_version:'1.0',...poppyManifest,...auth});
  }
  if(path===webBotDirectoryPath) {
    if(!env.AEO_READINESS_BOT_KEY) return json({error:'No signing key configured.'},404);
    return webBotDirectory(env.AEO_READINESS_BOT_KEY,request);
  }
  if(path===mcpCardPath||path==='/.well-known/mcp.json') return document(request,mcpCard);
  if(path===a2aCardPath) return document(request,a2aCard);
  if(path===aiCatalogPath) return document(request,aiCatalog);
  if(path===openapiPath) return document(request,openapi);
  if(path==='/.well-known/did.json') return document(request,did,'application/did+json');
  if(path===skillPath) return resource(request,skills,markdown);
  if(path===skillsPath) {
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(skills));
    const digest = 'sha256:'+[...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
    return document(request,{
      $schema:'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
      skills:[{name:'improve-agent-readiness',type:'skill-md',description:'Audit and improve a public site’s AI-agent readiness.',url:skillPath,digest}],
    });
  }
  return json({error:'Resource not found.'},404);
}
