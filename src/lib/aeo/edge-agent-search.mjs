import { boundedText } from './edge-readiness-scan.mjs';

export const searchPath = '/.well-known/search';
export const searchDocsPath = '/docs/agent-search';
const origin = 'https://aeo.io';
const maxQueryLength = 320;
const acceptedQueryTypes = 'text/plain, application/json';

const discovery = {
  instructions: 'Search AEO.io’s public pages and guides with keywords or a natural-language question. Results are ranked Markdown passages with source URLs.',
  endpoint: origin + searchPath + '?q={query}',
  method: 'GET',
  documentation: origin + searchDocsPath,
};

export const agentSearchHtmlMeta = Object.entries(discovery)
  .map(([name, value]) => '<meta name="agent:' + name + '" content="' + value + '">')
  .join('');

const frontMatter = '---\nagent:\n' +
  Object.entries(discovery).map(([name,value]) => '  ' + name + ': ' + JSON.stringify(value)).join('\n') +
  '\n---\n\n';

export function agentSearchMarkdown(markdown) {
  return frontMatter + markdown;
}

const searchDocs = [
  ['Query the endpoint', 'Send GET /.well-known/search?q={query} with a URL-encoded keyword or question. Choose a query of up to 320 characters. HTTP QUERY also accepts a plain-text query or a JSON object with a q string.'],
  ['Read the response', 'Responses are text/markdown. A search heading is followed by up to three ranked passages, with canonical AEO.io source URLs and lexical relevance scores. An empty search result says “No results found.”'],
  ['Public content coverage', 'Search covers the AEO.io homepage, agent readiness checker, repair guide and this documentation. The index is built from the public content served by the current release. Private workspace reports and account routes are excluded.'],
];
const examples = [
  'curl -G --data-urlencode "q=How do I publish a sitemap?" https://aeo.io/.well-known/search',
  "curl -X QUERY -H 'Content-Type: text/plain' --data 'What is WebMCP?' https://aeo.io/.well-known/search",
];

export const agentSearchDocsMarkdown = '# Search AEO.io for agents\n\n' +
  searchDocs.map(([heading, text]) => '## ' + heading + '\n\n' + text).join('\n\n') +
  '\n\n## Examples\n\n' + examples.map(example => '\x60\x60\x60sh\n' + example + '\n\x60\x60\x60').join('\n\n') +
  '\n\n[Agent readiness checker](https://aeo.io/agent-readiness)\n';

const escapeHtml = value => value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

export const agentSearchDocsHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Search AEO.io for agents</title>
<link rel="canonical" href="${origin}${searchDocsPath}">
${agentSearchHtmlMeta}
<style>
:root{font-family:system-ui,sans-serif;color:#172720;background:#f5f7f3;line-height:1.55}
body{margin:0}header{background:#153326;color:#f7fbf5}nav,main{width:min(100% - 2rem,56rem);margin:auto}
nav{display:flex;gap:1.5rem;padding:1rem 0}nav a{color:inherit}main{padding:2.5rem 0 4rem}
h1{font:500 clamp(2.1rem,5.5vw,3.5rem)/1.1 Georgia,serif;letter-spacing:-.04em;margin:0 0 1.25rem}
h2{font-size:1.125rem;margin:1.5rem 0 .35rem}p{max-width:66ch;margin:0}
pre{padding:.85rem 1rem;background:#e6eee6;border-radius:.35rem;white-space:pre-wrap;overflow-wrap:anywhere}
a{text-underline-offset:.2em}
</style>
</head>
<body>
<header><nav aria-label="AEO"><a href="/">AEO.io</a><a href="/agent-readiness">Agent readiness</a></nav></header>
<main>
<h1>Search AEO.io for agents</h1>
${searchDocs.map(([heading, text]) => '<section><h2>' + escapeHtml(heading) + '</h2><p>' + escapeHtml(text) + '</p></section>').join('\n')}
<section><h2>Examples</h2>${examples.map(example => '<pre><code>' + escapeHtml(example) + '</code></pre>').join('\n')}</section>
</main>
</body>
</html>`;

const stopWords = new Set(('a an and are as at be by can could did do does for from how i in is it just me ' +
  'my of on or our should so than that the their then there these this to up use was were what when ' +
  'where which who why will with would you your').split(' '));

function terms(text) {
  return new Set(
    (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter(word => word.length > 1 && !stopWords.has(word))
      .map(word => word.length > 5 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0,-1) : word)
  );
}

export function indexPublicDocuments(documents) {
  return Object.entries(documents).flatMap(([path, markdown]) =>
    markdown.trim().split(/\n(?=#{1,3} )/).map(section => {
      const text = section.trim();
      const heading = text.match(/^#{1,3} ([^\n]+)/)?.[1] ?? '';
      const prose = text.replace(/^\x60{3}[^\n]*\n[\s\S]*?^\x60{3}[^\n]*(?:\n|$)/gm, '');
      return { path, text, words: terms(prose), headingWords: terms(heading) };
    })
  );
}

function search(index, query) {
  const requested = [...terms(query)];
  if (!requested.length) return [];
  const found = new Map();
  for (const section of index) {
    let matched = 0;
    let titleMatches = 0;
    for (const word of requested) {
      if (section.words.has(word)) matched++;
      if (section.headingWords.has(word)) titleMatches++;
    }
    if (!matched) continue;
    const score = (matched + titleMatches * .25) / (requested.length * 1.25);
    const previous = found.get(section.path);
    if (!previous || previous.score < score || previous.score === score && previous.matched < matched) {
      found.set(section.path,{...section, score, matched});
    }
  }
  return [...found.values()].sort((a,b)=>b.score-a.score||b.matched-a.matched).slice(0,3);
}

function errorResponse(request, status, message) {
  return new Response(request.method === 'HEAD' ? null : JSON.stringify({error:message}), {
    status,
    headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','allow':'GET, HEAD, QUERY','x-content-type-options':'nosniff'},
  });
}

export async function servePublicSearch(request, index) {
  const method = request.method;
  if (!['GET','HEAD','QUERY'].includes(method)) return errorResponse(request,405,'Use GET, HEAD, or QUERY.');
  let value;
  if (method === 'QUERY') {
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!['text/plain','application/json'].includes(type)) return errorResponse(request,415,'Send text/plain or application/json.');
    try {
      const text = await boundedText(request,4096);
      value = type === 'text/plain' ? text : JSON.parse(text)?.q;
    } catch { return errorResponse(request,400,'Send a bounded query string or a JSON object with q.'); }
  } else {
    const values = new URL(request.url).searchParams.getAll('q');
    if (values.length === 1) value = values[0];
  }
  if (typeof value !== 'string' || !value.trim() || value.length > maxQueryLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    return errorResponse(request,400,'Provide one nonempty query of at most 320 characters.');
  }
  const query = value.trim().replace(/\s+/g,' ');
  const matches = search(index,query);
  const passages = matches.map(match =>
    '## ' + origin + match.path + ' (score: ' + match.score.toFixed(3) + ')\n\n' + match.text
  );
  const text = '# Search results for: ' + JSON.stringify(query) + '\n\n' +
    (passages.join('\n\n---\n\n') || 'No results found.') + '\n';
  return new Response(method === 'HEAD' ? null : text,{
    headers:{
      'content-type':'text/markdown; charset=utf-8',
      'accept-query':acceptedQueryTypes,
      'cache-control':'no-store',
      'x-content-type-options':'nosniff',
      'access-control-allow-origin':'*',
    },
  });
}
