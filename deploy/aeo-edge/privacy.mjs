// Public, server-rendered and independent of session cookies or workspace data.
const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy policy | AEO.io</title>
<link rel="canonical" href="https://aeo.io/privacy">
<meta name="description" content="How AEO.io handles website checks, workspace data and optional Google Search Console access.">
<style>
*{box-sizing:border-box}
body{margin:0;background:#fbfcfa;color:#17241e;font:16px/1.65 system-ui,sans-serif}
main,header,footer{max-width:48rem;margin:auto;padding:1.4rem clamp(1.25rem,5vw,3rem)}
header,footer{border-bottom:1px solid #dce3dd;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
header a:first-child{font-size:1.45rem;font-weight:650;text-decoration:none;color:#17241e}
a{color:#216542;text-underline-offset:3px;overflow-wrap:anywhere}
a:focus-visible{outline:3px solid #27764f;outline-offset:4px}
h1,h2{line-height:1.2;font-weight:560;letter-spacing:-.025em}
h1{font-size:clamp(2rem,6vw,3rem);margin:.6em 0 .3em}
h2{font-size:1.35rem;margin:1.6em 0 .55em}
p{margin:.7rem 0}small{color:#53665b}li{margin:.5rem 0}
footer{border-top:1px solid #dce3dd;border-bottom:0;font-size:.9rem}
</style>
</head>
<body>
<header><a href="/">aeo ↗</a><a href="#google">Google Search Console</a></header>
<main>
<h1>Privacy policy</h1>
<small>Effective December 31, 2026</small>
<p>AEO.io helps you check public websites, understand how people find them and compare results over time. You can check a public page without connecting a Google account.</p>
<h2 id="google">Google Search Console</h2>
<p>When you choose Connect Google, AEO.io requests read-only access to Search Console data for your verified sites. Google grants this permission at the account level. AEO reads the list of properties and your permission levels to find the HTTPS or domain property matching the website you selected. It cannot change your Google settings or submit pages to Google with this permission.</p>
<p>When you refresh a report or enable optional daily sync, AEO requests daily and page-level clicks, impressions and click-through rates for Google AI features on the selected HTTPS host. We use those results to show trends, compare periods and provide exports. We remove page query strings and fragments before saving the report.</p>
<p>We store the property identifier, an encrypted refresh credential and a manual report for each search type. We keep up to 480 reported days of Google API history per type. When the connected editor enables daily sync, AEO also reads Google’s stored homepage indexing status and updates a separate 28-day report for each type. This runs after you sign out until paused, disconnected or authorization ends. Only the person who connected the account can refresh that connection. Current team members can view and export saved reports. Team owners and managers can replace a connection or clear reports for the team. Google credentials are excluded from reports and exports.</p>
<h2>How to remove Google data</h2>
<ol>
<li>In AEO.io, select the website, open <strong>Traffic &amp; conversions</strong> and expand <strong>Manage Search Console data</strong>. Choose <strong>Disconnect and clear reports</strong> to remove the website’s stored credential and all its saved Search Console reports, indexing results and history from the active workspace.</li>
<li>To revoke Google’s permission for the app, remove AEO.io in <a href="https://myaccount.google.com/connections">your Google account connections</a>. Revoking permission stops future access. Use the first step to clear previously saved reports.</li>
</ol>
<p>Pausing daily sync stops future scheduled collection and preserves saved reports. Each manual refresh or CSV import replaces the manual report for that search type. Removing the member who connected Google removes their stored connection. Reports stay available to the team until replaced or cleared. Previously downloaded exports remain with the people who downloaded them. Protected recovery backups may retain earlier copies.</p>
<h2>Other information we use</h2>
<p>We use your email address, password hash, session cookie and team membership to secure your account and deliver verification and recovery emails. We store website settings, uploaded files’ report data, answers and other evidence you choose to save so you and your team can review it.</p>
<p>Public checks contact the website you enter. The agent readiness checker sends the public URL to Cloudflare. If you opt into the documentation pilot, we record your consent, site and domain verification status to administer participation. Each search check sends the approved question to the verified site. Your team can read questions, excerpts and reviews. Withdrawal stops new checks and keeps saved reports. If you enable website tracking, AEO processes page views, referrers and configured events to report visits and conversions.</p>
<p>We use first-party analytics and Google Analytics on the AEO homepage to understand traffic and product use. Hosting and security services process technical information such as IP addresses, request times and browser details to deliver the service and limit abuse.</p>
<h2>Sharing and protection</h2>
<p>We use Cloudflare and DigitalOcean for delivery and hosting. We share data with service providers as needed to operate and secure AEO.io, with the team you choose, or as required by law. We do not sell Google user data, use it for advertising or send it to AI models for training. AEO.io’s use and transfer of information received from Google APIs follow the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p>
<h2>Questions and deletion requests</h2>
<p>To request access, a correction, account deletion or help clearing your data, email <a href="mailto:support@aeo.io">support@aeo.io</a> from your account address. Include the website involved. Keep passwords and access tokens out of your message.</p>
</main>
<footer><a href="/">Return to AEO.io</a><a href="mailto:support@aeo.io">Contact support</a></footer>
</body></html>`;

export function privacyResponse(request) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  return new Response(request.method === 'HEAD' ? null : page, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
