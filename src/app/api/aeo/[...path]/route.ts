import { searchConsole, finishGoogle } from '@/lib/aeo/search-console';
import { z } from 'zod';
import { checkPublicWebsite, publicCheckUrl } from '@/lib/aeo/public-check';
import { legacyReports, legacyReport } from '@/lib/aeo/legacy';
import { db } from '@/lib/aeo/db';
import { runAnswer, answerJobs } from '@/lib/aeo/answers';
import { agentSearchFor } from '@/lib/aeo/agent-search';
import { AeoError, body, sameOrigin, uuid } from '@/lib/aeo/contracts';
import {
  signup,
  login,
  recover,
  completeIdentity,
  cookie,
  principal,
  tokenFrom,
  digest,
  site,
  rateLimit,
} from '@/lib/aeo/auth';
import {
  account,
  listSites,
  createSite,
  summary,
  members,
  addMember,
  removeMember,
  saveAnswer,
  saveGoal,
  importEvidence,
} from '@/lib/aeo/service';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
};
const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { ...headers, ...extra } });
async function handle(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  try {
    const { path } = await params;
    const method = request.method;
    if (method !== 'GET') sameOrigin(request);
    if (path.join('/') === 'public-check' && method === 'POST') {
      const input = await body(request);
      const target = publicCheckUrl(input);
      // Persist only hashed quota keys, not page contents or private account data.
      await rateLimit('public-check:installation', 60, 3600);
      await rateLimit('public-check:host:' + target.hostname, 3, 900);
      return json(await checkPublicWebsite(input));
    }
    if (path.join('/') === 'health' && method === 'GET') {
      await db.query('SELECT token_hash FROM aeo_session LIMIT 0');
      return json({ status: 'ok', product: 'AEO v2', billingEnabled: false });
    }
    if (path.length === 1 && method === 'POST') {
      if (path[0] === 'signup') return json(await signup(await body(request)), 202);
      if (path[0] === 'recover') return json(await recover(await body(request)), 202);
      if (path[0] === 'login') {
        const token = await login(await body(request));
        return json({ ok: true }, 200, { 'Set-Cookie': cookie(token) });
      }
    }
    if (path.join('/') === 'identity/complete' && method === 'POST') {
      const token = await completeIdentity(await body(request));
      return json({ ok: true }, 200, { 'Set-Cookie': cookie(token) });
    }
    if (path.join('/') === 'search-console/callback' && method === 'GET') {
      // No application scripts, tracking or codes in the return URL. Exchange only on a same-origin POST.
      return new Response(
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Connect Google Search Console</title><p role="status">Finishing your Search Console connection…</p><a href="/">Return to AEO</a>
      <script>
        const params=new URLSearchParams(location.search);
        history.replaceState(null,'',location.pathname);
        async function finish(){
          if(!params.get('code')) throw Error('Connection canceled. Your saved data is unchanged.');
          const r=await fetch('/api/aeo/search-console/finish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:params.get('state'),code:params.get('code')})});
          const result=await r.json();
          if(!r.ok)throw Error(result.error||'Connection failed. Please try again.');
          location.replace('/#gsc='+result.siteId+'&team='+result.workspaceId);
        }
        finish().catch(e=>document.querySelector('p').textContent=e.message);
      </script></html>`,
        {
          headers: {
            ...headers,
            'Content-Type': 'text/html; charset=utf-8',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy':
              "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          },
        },
      );
    }
    const user = await principal(request);
    if (path.join('/') === 'session' && method === 'GET') return json(await account(user));
    if (path.join('/') === 'legacy/reports' && method === 'GET')
      return json({ reports: await legacyReports(user.id) });
    if (path.length === 4 && path[0] === 'legacy' && path[1] === 'reports' && method === 'GET')
      return json(
        await legacyReport(
          user.id,
          uuid.parse(path[2]),
          z
            .string()
            .regex(/^[A-Za-z0-9_-]{1,128}$/)
            .parse(path[3]),
        ),
        200,
        { 'Content-Disposition': 'attachment; filename="aeo-v1-historical-report.json"' },
      );
    if (path.join('/') === 'logout' && method === 'POST') {
      await db.query('DELETE FROM aeo_session WHERE token_hash=$1', [digest(tokenFrom(request))]);
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', true) });
    }
    if (method !== 'GET') await rateLimit('mutation:' + user.id, 100, 60);
    if (path.join('/') === 'search-console/finish' && method === 'POST')
      return json(await finishGoogle(request, await body(request)));
    if (path[0] === 'workspaces' && path.length >= 2) {
      const id = uuid.parse(path[1]);
      if (path.length === 3 && path[2] === 'sites' && method === 'GET')
        return json({ sites: await listSites(user.id, id) });
      if (path[2] === 'members' && path.length === 3) {
        if (method === 'GET') return json({ members: await members(user.id, id) });
        if (method === 'POST') return json(await addMember(user.id, id, await body(request)), 201);
      }
      if (path[2] === 'members' && path.length === 4 && method === 'DELETE')
        return json(await removeMember(user.id, id, uuid.parse(path[3])));
    }
    if (path.join('/') === 'sites' && method === 'POST')
      return json(await createSite(user.id, await body(request)), 201);
    if (path[0] === 'sites' && path[2] === 'agent-search') {
      const checks = agentSearchFor(request, uuid.parse(path[1]));
      if (method === 'GET') {
        if (path.length === 3) return json(await checks.overview());
        if (path.length === 5 && path[3] === 'runs')
          return json(await checks.run(uuid.parse(path[4])));
      }
      if (method === 'POST' && path.length === 4) {
        if(path[3]==='apply')return json(await checks.apply(await body(request)),201);
        if(path[3]==='withdraw')return json(await checks.withdraw());
        if (path[3] === 'challenge') return json(await checks.createProof(), 201);
        if (path[3] === 'verify') return json(await checks.verifyProof());
        if (path[3] === 'runs') return json(await checks.start(await body(request)));
        if (path[3] === 'step') return json(await checks.step(await body(request)));
        if (path[3] === 'review') return json(await checks.review(await body(request)));
      }
    }
    if (path[0] === 'sites' && path.length === 3) {
      const id = uuid.parse(path[1]),
        action = path[2];
      if (action === 'search-console' && (method === 'GET' || method === 'POST'))
        return json(
          await searchConsole(request, id, method === 'POST' ? await body(request) : undefined),
        );
      if (action === 'run-answer' && method === 'POST')
        return json(await runAnswer(user.id, id, await body(request)));
      if (action === 'answer-jobs' && method === 'GET')
        return json({ jobs: await answerJobs(user.id, id) });
      if (action === 'summary' && method === 'GET') return json(await summary(user.id, id));
      if (action === 'export' && method === 'GET')
        return json(await summary(user.id, id), 200, {
          'Content-Disposition': 'attachment; filename="aeo-evidence.json"',
        });
      if (action === 'connection' && method === 'GET') {
        const website = await site(user.id, id);
        const origin = process.env.AEO_PUBLIC_URL || new URL(request.url).origin;
        return json({
          domain: website.domain,
          websiteId: id,
          script: `<script defer src="${origin}/script.js" data-website-id="${id}"></script>`,
          collectionEndpoint: origin + '/api/send',
          note: 'Only install on a website you control. Browser events and crawler logs are separate inputs.',
        });
      }
      if (action === 'answers' && method === 'POST')
        return json(await saveAnswer(user.id, id, await body(request)), 201);
      if (action === 'goal' && method === 'PUT')
        return json(await saveGoal(user.id, id, await body(request)));
      if (['logs', 'catalog'].includes(action) && method === 'POST')
        return json(await importEvidence(user.id, id, action, await body(request)), 201);
    }
    throw new AeoError(404, 'This page could not be found.');
  } catch (error: any) {
    if (error instanceof z.ZodError)
      return json({ error: 'Check the form fields and try again.' }, 400);
    if (error instanceof AeoError)
      return json(
        { error: error.message },
        error.status,
        error.status === 429 ? { 'Retry-After': '900' } : {},
      );
    console.error('AEO request failed', {
      code: typeof error.code === 'string' ? error.code : 'internal',
    });
    return json({ error: 'This request could not be completed. Please try again.' }, 503);
  }
}
export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
