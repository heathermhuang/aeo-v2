import { agentSearchHtmlMeta, searchDocsPath } from '../../src/lib/aeo/edge-agent-search.mjs';

export const readinessHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent readiness check | AEO.io</title>
<meta name="description" content="Check whether AI agents can discover and use your website. Get protocol-specific repair guidance and verify your fixes.">
<link rel="canonical" href="https://aeo.io/agent-readiness">
<link rel="ai-catalog" href="/.well-known/ai-catalog.json">
${agentSearchHtmlMeta}
<script type="module" src="/agent-readiness.mjs"></script>
<style>
:root{color-scheme:light;font-family:system-ui,sans-serif;background:#f5f7f3;color:#172720;font-size:16px}
*{box-sizing:border-box}body{margin:0;line-height:1.55}a{color:#1b6446;text-underline-offset:.2em}
.top{background:#153326;color:#f7fbf5}.top nav,main{width:min(100% - 2rem,60rem);margin:auto}
nav{padding:1rem 0;display:flex;justify-content:space-between;align-items:center;gap:1rem}
nav a{color:inherit}.brand{font-weight:750;letter-spacing:-.03em}
main{padding:3rem 0 4rem}h1{font:500 clamp(2.3rem,6vw,3.85rem)/1.05 Georgia,serif;letter-spacing:-.045em;margin:0 0 .7rem}
h2,h3,h4,p{margin:0}h2{font-size:1.35rem}h3{font-size:1rem}h4{font-size:.95rem}
.intro{max-width:49ch;color:#43584b}form{margin:1.7rem 0 .6rem;display:flex;gap:.65rem;align-items:end}
label{display:grid;gap:.32rem;flex:1;font-weight:650}
input,button{font:inherit;min-height:3rem;border:1px solid #afc2b6;border-radius:.45rem;padding:.65rem .8rem}
input{min-width:0;background:#fbfdfb;color:inherit;width:100%}
button{background:#1a5b3e;color:#fff;font-weight:650;border-color:#1a5b3e;cursor:pointer}
button:disabled{opacity:.75;cursor:wait}button:hover:enabled{background:#12472f}
small,.muted{color:#48594f}.status{margin-top:1rem;min-height:1.5em}.status[data-error=true]{color:#84241c}
#results{margin-top:1.5rem}.overview{display:flex;gap:1rem;justify-content:space-between;align-items:center;padding:1rem 0 1.2rem;border-bottom:1px solid #baccc0}
.overview h2,.check h4,.finding{overflow-wrap:anywhere}.coverage{font-size:1.55rem;font-weight:700;white-space:nowrap;color:#214c36}
.category{margin-top:1.35rem}.category>h3{padding-bottom:.55rem;border-bottom:1px solid #baccc0}
.check{padding:.8rem 0;border-bottom:1px solid #d8e2da;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:.18rem .8rem}
.finding,.fix{grid-column:1/-1;max-width:67ch;font-size:.94rem;white-space:pre-wrap}
.fix a{white-space:nowrap}.tag{font-size:.8rem;font-weight:700}.tag[data-status=pass]{color:#215e40}.tag[data-status=fail]{color:#8b301c}
.muted{font-size:.87rem}.note{margin-top:.5rem}.follow{margin-top:2rem;padding-top:1rem;border-top:1px solid #baccc0}
:focus-visible{outline:2px solid #276e4a;outline-offset:3px}
@media(max-width:36rem){main{padding-top:2rem}form{align-items:stretch;flex-direction:column}.overview{align-items:start;flex-wrap:wrap}}
</style>
</head>
<body>
<header class="top"><nav aria-label="AEO"><a class="brand" href="/">AEO.io</a><a href="/openapi/agent-readiness.json">API reference</a></nav></header>
<main>
<h1>Agent readiness</h1>
<p class="intro">See where AI agents can find, read, and use your site. Fix the gaps and scan the same URL again.</p>
<form id="readiness-form" action="/api/agent-readiness/scan" method="post">
<label>Public website <input name="url" type="text" inputmode="url" maxlength="2048" placeholder="example.com" required aria-describedby="scan-help"></label>
<button type="submit">Scan website</button>
</form>
<small id="scan-help">Public HTTPS only. AEO sends the URL to Cloudflare Agent Readiness for the observed level.</small>
<p class="status" id="scan-status" role="status" aria-live="polite"></p>
<section id="results" aria-label="Readiness results" hidden></section>
<noscript><p>Enable JavaScript to use the form, or <a href="/openapi/agent-readiness.json">call the API</a>.</p></noscript>
<p class="follow"><a href="/.well-known/agent-skills/improve-agent-readiness/SKILL.md">Read the repair guide</a> · <a href="/.well-known/ai-catalog.json">Discover agent interfaces</a> · <a href="${searchDocsPath}">Search documentation</a></p>
</main>
</body>
</html>`;

export const readinessScript = String.raw`
const apiPath = '/api/agent-readiness/scan';
let previous;
async function scan(url) {
  const response = await fetch(apiPath, {
    method: 'POST',
    headers: {'content-type':'application/json'},
    credentials: 'omit',
    body: JSON.stringify({url}),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'The scan could not be completed.');
  return payload;
}
function elem(tag,text,style) {
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(style)node.className=style;
  return node;
}
function render(report, root) {
  const header=elem('div','', 'overview');
  const text=elem('div'); text.append(elem('h2',report.scannedUrl));
  text.append(elem('p','Cloudflare level '+report.level+'/5 · '+report.levelName,'muted'));
  if (report.scannedAt) {
    const stamp=new Date(report.scannedAt);
    if(Number.isFinite(+stamp)) text.append(elem('p','Scanned '+stamp.toLocaleString(),'muted note'));
  }
  header.append(text,elem('span',report.coverage.passed+'/'+report.coverage.checksReported+' checks','coverage'));
  const parts=[header];
  if(previous?.checkedUrl===report.checkedUrl) {
    const statuses=new Map(previous.checks.map(check=>[check.id,check.status]));
    const improved=report.checks.filter(check=>check.scored && check.status==='pass' && statuses.has(check.id) && statuses.get(check.id)!=='pass').length;
    const regressed=report.checks.filter(check=>check.scored && check.status!=='pass' && statuses.get(check.id)==='pass').length;
    parts.push(elem('p',improved+' improved · '+regressed+' regressed since your previous scan','muted note'));
  }
  const groups=new Map();
  for(const check of report.checks) {
    if(!groups.has(check.category)){
      const section=elem('section','','category'); section.append(elem('h3',check.category));groups.set(check.category,section);parts.push(section);
    }
    const row=elem('article','','check');
    const state={pass:'Pass',fail:'Needs attention',neutral:'Not detected',skipped:'Skipped',error:'Unavailable'}[check.status]||'Unknown';
    const tag=elem('span',check.scored?state:state+' · Optional','tag');
    tag.dataset.status=check.status;
    row.append(elem('h4',check.label),tag,elem('p',check.finding,'finding'));
    if(check.status!=='pass' && (check.scored || check.status==='fail')){
      const fix=elem('p',check.fix+' ','fix');const reference=elem('a','Reference');reference.href=check.reference;
      fix.append(reference);row.append(fix);
    }
    groups.get(check.category).append(row);
  }
  previous=report;
  root.replaceChildren(...parts);
  root.hidden=false;
}
const form=document.querySelector('#readiness-form');
if(form){
  const root=document.querySelector('#results');
  const status=document.querySelector('#scan-status');
  const button=form.querySelector('button');
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    button.disabled=true;
    status.dataset.error='false';
    status.textContent='Scanning your public website…';
    try{
      render(await scan(new FormData(form).get('url')),root);
      status.textContent='Scan complete.';
    }catch(error){
      status.dataset.error='true';
      status.textContent=error instanceof Error?error.message:'Scan unavailable.';
    }finally{button.disabled=false;}
  });
}
const context = document.modelContext ?? navigator.modelContext;
if(context?.registerTool){
  Promise.resolve(context.registerTool({
    name:'scan_site',
    description:'Scan a public website for agent readiness and obtain check-specific repair guidance.',
    inputSchema:{type:'object',properties:{url:{type:'string',description:'Public HTTPS website URL'}},required:['url'],additionalProperties:false},
    async execute(input){
      const report=await scan(input.url);
      const target=document.querySelector('#results');
      if(target)render(report,target);
      return {content:[{type:'text',text:JSON.stringify(report)}]};
    },
  })).catch(()=>{ /* The web form is available without WebMCP. */ });
}
`;
