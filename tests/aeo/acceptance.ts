import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { db } from '../../src/lib/aeo/db';
import { signup as beginSignup, digest } from '../../src/lib/aeo/auth';
import type { IdentityMessage } from '../../src/lib/aeo/mail';
import { runAnswer } from '../../src/lib/aeo/answers';
const origin = process.env.AEO_PUBLIC_URL!;
if (
  !origin?.startsWith('http://127.0.0.1:') ||
  !process.env.DATABASE_URL?.includes('/aeo_v2_candidate')
)
  throw new Error('Acceptance requires the explicitly isolated candidate environment.');
const stamp = randomUUID().slice(0, 8),
  password = randomBytes(20).toString('hex');
let checks = 0;
function check(condition: unknown, label: string) {
  assert.ok(condition, label);
  checks++;
  console.log('PASS ' + label);
}
type Actor = { email: string; cookie: string; id?: string; workspace?: string; site?: string };
async function request(
  actor: Actor | null,
  path: string,
  method = 'GET',
  data?: unknown,
  expected = 200,
  headerOverrides: Record<string, string> = {},
) {
  const response = await fetch(origin + '/api/aeo/' + path, {
    method,
    headers: {
      origin,
      'Content-Type': 'application/json',
      ...(actor ? { cookie: actor.cookie } : {}),
      ...headerOverrides,
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Non-JSON ${response.status} on ${path}: ${text.slice(0, 100)}`);
  }
  assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(body)}`);
  check(
    response.headers.get('cache-control')?.includes('no-store'),
    'private response is not cacheable: ' + path,
  );
  return { response, body };
}
async function signup(label: string): Promise<Actor> {
  const actor = { email: `aeo-${label}-${stamp}@example.com`, cookie: '' };
  let message: IdentityMessage | undefined;
  await beginSignup(
    { email: actor.email, workspace: `Acceptance ${label} ${stamp}` },
    async mail => {
      message = mail;
    },
  );
  check(Boolean(message), 'synthetic email proof captured without sending mail');
  await request(null, 'login', 'POST', { email: actor.email, password }, 401);
  const { response } = await request(null, 'identity/complete', 'POST', {
    token: message!.token,
    purpose: message!.purpose,
    password,
  });
  actor.cookie = response.headers.get('set-cookie')!.split(';')[0];
  check(response.headers.get('set-cookie')!.includes('HttpOnly'), 'session is HttpOnly');
  const session = (await request(actor, 'session')).body;
  check(!JSON.stringify(session).includes(password), 'session never returns credentials');
  return { ...actor, id: session.user.id, workspace: session.workspaces[0].id };
}
async function main() {
  await request(null, 'health');
  await request(null, 'public-check', 'POST', { url: 'https://127.0.0.1' }, 400);
  await request(null, 'public-check', 'POST', { url: 'https://aeo.io' }, 403, {
    origin: 'https://unrelated.example',
  });
  // Exhaust only a disposable candidate quota; prove anonymous checks are bounded before fetching.
  const quotaKey = digest('public-check:host:aeo.io'),
    bucket = Math.floor(Date.now() / 1000 / 900);
  await db.query(
    'INSERT INTO aeo_rate_limit(key,bucket,attempts) VALUES($1,$2,3) ON CONFLICT(key,bucket) DO UPDATE SET attempts=3',
    [quotaKey, bucket],
  );
  await request(null, 'public-check', 'POST', { url: 'https://aeo.io' }, 429);
  await db.query('DELETE FROM aeo_rate_limit WHERE key=$1', [quotaKey]);
  const a = await signup('alpha'),
    b = await signup('beta'),
    reader = await signup('reader');
  const publicHome = await (await fetch(origin + '/')).text();
  check(
    /<h1[^>]*>Make your website/.test(publicHome),
    'public homepage has readable content before JavaScript',
  );
  check(
    publicHome.includes('href="/privacy"') && publicHome.includes('Connect Google Search Console'),
    'public homepage describes the Google integration and links its policy',
  );
  const signedHome = await (await fetch(origin + '/', { headers: { cookie: a.cookie } })).text();
  check(
    /name="robots" content="noindex/.test(signedHome),
    'signed-in shell stays excluded from search',
  );
  await request(null, 'session', 'GET', undefined, 401);
  await request(
    null,
    'login',
    'POST',
    { email: a.email, password: 'incorrect-test-password' },
    401,
  );
  await request(
    null,
    'signup',
    'POST',
    { email: `injection-${stamp}@example.com`, password, workspace: 'Injected', role: 'admin' },
    400,
  );
  const factory = (
    await db.query(
      `SELECT deleted_at FROM "user" WHERE user_id='41e2b680-648e-4b09-bcd7-3e2b10c06264'`,
    )
  ).rows[0];
  check(Boolean(factory.deleted_at), 'unchanged factory administrator is disabled');
  for (const path of ['/api/auth/login', '/api/users', '/api/teams', '/api/websites']) {
    const response = await fetch(origin + path, {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json', cookie: a.cookie },
      body: JSON.stringify({ username: a.email, password }),
    });
    check(response.status === 404, 'legacy management surface cannot bypass SaaS policy: ' + path);
  }
  await request(
    a,
    'sites',
    'POST',
    { workspaceId: a.workspace, domain: 'alpha-aeo.com', role: 'admin' },
    400,
  );
  a.site = (
    await request(a, 'sites', 'POST', { workspaceId: a.workspace, domain: 'alpha-aeo.com' }, 201)
  ).body.id;
  b.site = (
    await request(b, 'sites', 'POST', { workspaceId: b.workspace, domain: 'www.beta-aeo.com' }, 201)
  ).body.id;
  const searchPath = 'sites/' + a.site + '/agent-search';
  await request(null, searchPath, 'GET', undefined, 401);
  await request(b, searchPath, 'GET', undefined, 404);
  const unenrolled = (await request(a, searchPath)).body;
  check(
    !unenrolled.enrolled && !unenrolled.canCollect && !unenrolled.runs.length,
    'new sites have no Agent search collection or saved evidence',
  );
  await request(a, searchPath + '/challenge', 'POST', undefined, 403);
  await request(a, searchPath + '/challenge', 'POST', undefined, 403, {
    origin: 'https://unrelated.example',
  });
  const policy = (
    await db.query('SELECT allowed_hostnames FROM liekan_collection_policy WHERE website_id=$1', [
      a.site,
    ])
  ).rows[0];
  check(
    JSON.stringify(policy.allowed_hostnames) === JSON.stringify(['alpha-aeo.com']),
    'new sites restrict collection to their declared normalized domain',
  );
  const wwwPolicy = (
    await db.query('SELECT allowed_hostnames FROM liekan_collection_policy WHERE website_id=$1', [
      b.site,
    ])
  ).rows[0];
  check(
    JSON.stringify(wwwPolicy.allowed_hostnames) === JSON.stringify(['beta-aeo.com']),
    'collection policy follows the upstream normalization of www hostnames',
  );
  const foreign = await fetch(origin + `/api/websites/${b.site}`, {
    headers: { cookie: a.cookie },
  });
  check(foreign.status === 404, 'legacy private reads are not exposed by the hosted AEO app');
  for (const suffix of ['summary', 'export', 'connection', 'answer-jobs', 'search-console'])
    await request(b, `sites/${a.site}/${suffix}`, 'GET', undefined, 404);
  await request(b, `workspaces/${a.workspace}/sites`, 'GET', undefined, 404);
  await request(b, `workspaces/${a.workspace}/members`, 'GET', undefined, 404);
  await request(b, `sites/${a.site}/logs`, 'POST', { format: 'json', records: [] }, 404);
  await request(
    b,
    `sites/${a.site}/answers`,
    'POST',
    { question: 'A question?', method: 'manual', answer: 'secret' },
    404,
  );
  await request(a, `sites/${a.site}/summary`, 'GET', undefined, 200, {
    origin: 'https://external.example',
  });
  await request(a, 'sites', 'POST', { workspaceId: a.workspace, domain: 'forged-aeo.com' }, 403, {
    origin: 'https://external.example',
  });
  await request(a, 'sites', 'POST', { workspaceId: a.workspace, domain: '127.0.0.1' }, 400);
  const empty = (await request(a, `sites/${a.site}/summary`)).body;
  check(
    empty.traffic.pageviews === null &&
      empty.crawl.coverage === null &&
      empty.traffic.conversions === null,
    'missing inputs stay null, never observed zero',
  );
  await request(
    a,
    `workspaces/${a.workspace}/members`,
    'POST',
    { email: reader.email, role: 'team-view-only' },
    201,
  );
  await request(reader, `sites/${a.site}/summary`);
  const gscPath = `sites/${a.site}/search-console`;
  const upload = {
    action: 'import',
    surface: 'web',
    host: 'alpha-aeo.com',
    days: 7,
    end: '2026-08-31',
    confirmed: true,
    csv: 'Date,Clicks,Impressions\n2026-08-28,0,17',
  };
  await request(b, gscPath, 'POST', upload, 404);
  await request(reader, gscPath, 'POST', upload, 403);
  await request(reader, gscPath, 'POST', { action: 'schedule', enabled: true }, 403);
  await request(b, gscPath, 'POST', { action: 'schedule', enabled: true }, 404);
  await request(
    reader,
    searchPath + '/apply',
    'POST',
    { consent: true, hostname: 'alpha-aeo.com' },
    403,
  );
  await request(a, gscPath, 'POST', upload, 403, { origin: 'https://external.example' });
  await request(a, gscPath, 'POST', upload);
  check(
    (await request(reader, gscPath)).body.reports[0].days[0].clicks === 0,
    'team reads an explicit zero in Google data',
  );
  await request(reader, gscPath, 'POST', { action: 'disconnect' }, 403);
  await request(a, gscPath, 'POST', { action: 'disconnect' });
  await request(reader, `sites/${a.site}/goal`, 'PUT', { goalEvent: 'signup_completed' }, 403);
  await request(reader, `sites/${a.site}/catalog`, 'POST', { format: 'json', content: '[]' }, 403);
  await request(
    reader,
    `workspaces/${a.workspace}/members`,
    'POST',
    { email: b.email, role: 'team-manager' },
    403,
  );
  await request(a, `workspaces/${a.workspace}/members/${a.id}`, 'DELETE', {}, 403);
  await request(a, `workspaces/${a.workspace}/members/${reader.id}`, 'DELETE', {});
  await request(reader, `sites/${a.site}/summary`, 'GET', undefined, 404);
  check(true, 'membership removal revokes access immediately');
  const inventory = JSON.stringify(
    Array.from({ length: 55 }, (_, i) => ({
      url: `https://alpha-aeo.com/page-${i}`,
      title: `Important page ${i}`,
    })),
  );
  await request(a, `sites/${a.site}/catalog`, 'POST', { format: 'json', content: inventory }, 201);
  const logs = {
    format: 'json',
    records: [
      {
        time: new Date().toISOString(),
        ip: '203.0.113.22',
        path: '/page-0',
        method: 'GET',
        status: 403,
        bytes: 100,
        userAgent: 'Mozilla/5.0 (compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)',
      },
    ],
  };
  const imported = await request(a, `sites/${a.site}/logs`, 'POST', logs, 201);
  const duplicate = await request(a, `sites/${a.site}/logs`, 'POST', logs, 201);
  check(duplicate.body.duplicate === true, 'log import retries deduplicate');
  await request(
    a,
    `sites/${a.site}/answers`,
    'POST',
    {
      question: 'Which service handles our buyer workflow?',
      method: 'Acceptance test fixture',
      answer: 'Synthetic response for acceptance only. <script>alert(1)</script>',
    },
    201,
  );
  await request(a, `sites/${a.site}/goal`, 'PUT', { goalEvent: 'signup_completed' });
  const summary = (await request(a, `sites/${a.site}/summary`)).body;
  check(
    summary.crawl.inventory === 55 && summary.pages.length === 50,
    'inventory denominator is complete while the displayed page list is bounded',
  );
  check(
    summary.answers.length === 1 && summary.answers[0].sourceKind === 'user_import',
    'imported answers cannot claim provider provenance',
  );
  check(summary.crawl.verified === 0, 'a user-agent claim cannot manufacture IP verification');
  check(summary.crawl.errors >= 1, 'imported AI access failures produce actionable findings');
  const exported = (await request(a, `sites/${a.site}/export`)).body;
  check(
    !JSON.stringify(exported).includes('203.0.113.22') &&
      !JSON.stringify(exported).includes('ip_hash'),
    'export omits raw and hashed visitor IPs',
  );
  const receipt = await fetch(origin + '/api/send', {
    method: 'POST',
    headers: {
      origin: 'https://alpha-aeo.com',
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 Synthetic AEO acceptance',
    },
    body: JSON.stringify({
      type: 'event',
      payload: {
        website: a.site,
        hostname: 'alpha-aeo.com',
        url: 'https://alpha-aeo.com/acceptance',
        title: 'Synthetic acceptance only',
        language: 'en',
        screen: '1280x720',
        webdriver: true,
      },
    }),
  });
  check(receipt.status === 200, 'public tracker intake records a synthetic browser event');
  const received = (await request(a, `sites/${a.site}/summary`)).body;
  check(
    Math.abs(Date.now() - Date.parse(received.traffic.lastReceivedAt)) < 60000,
    'received event time has no host-timezone drift',
  );
  check(
    received.traffic.pageviews === null,
    'an automated receipt cannot manufacture qualified traffic',
  );
  // Give both tagged and untagged fixture events otherwise valid browser evidence.
  const operatorTag = 'aeo_operator_qualification';
  for (const event of [
    { name: null, referrer: 'chatgpt.com', tag: null },
    { name: null, referrer: 'www.perplexity.ai', tag: operatorTag },
    { name: 'signup_completed', referrer: null, tag: operatorTag },
  ]) {
    const eventId = randomUUID();
    await db.query(
      `INSERT INTO website_event(event_id,website_id,session_id,visit_id,url_path,hostname,event_type,event_name,referrer_domain,tag)
       SELECT $1,website_id,session_id,$2,'/acceptance','alpha-aeo.com',$3,$4,$5,$6
       FROM website_event WHERE website_id=$7 AND url_path='/acceptance' AND event_id<>$1
       ORDER BY created_at,event_id LIMIT 1`,
      [eventId, randomUUID(), event.name ? 2 : 1, event.name, event.referrer, event.tag, a.site],
    );
    await db.query(
      `INSERT INTO liekan_event_quality(event_id,website_id,classification,source,reasons,rule_version,range_status,hostname)
       VALUES($1,$2,'browser','browser',ARRAY[]::text[],'traffic-quality-v3','missing','alpha-aeo.com')`,
      [eventId, a.site],
    );
    await db.query(
      `INSERT INTO liekan_event_environment(event_id,website_id,scope,identity_version,identity_available)
       VALUES($1,$2,'browser','cookieless-trusted-input-v2',true)`,
      [eventId, a.site],
    );
  }
  const evidence = (await request(a, `sites/${a.site}/export`)).body;
  check(
    evidence.traffic.receivedEvents === 2 &&
      evidence.traffic.qualifiedEvents === 1 &&
      evidence.traffic.pageviews === 1 &&
      evidence.traffic.conversions === 0 &&
      evidence.traffic.aiReferralVisits === 1 &&
      evidence.referrals.length === 1 &&
      evidence.referrals[0].source === 'chatgpt.com',
    'reports exclude qualification receipts, pageviews, referrals and goals while keeping untagged traffic',
  );
  const beta = (await request(b, `sites/${b.site}/summary`)).body;
  check(
    beta.answers.length === 0 && beta.crawl.inventory === 0,
    'independent tenant remains empty',
  );
  const concurrent = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      fetch(origin + '/api/aeo/sites', {
        method: 'POST',
        headers: { origin, 'Content-Type': 'application/json', cookie: a.cookie },
        body: JSON.stringify({ workspaceId: a.workspace, domain: `limit-${stamp}-${i}.com` }),
      }),
    ),
  );
  check(
    concurrent.filter(r => r.status === 201).length === 2 &&
      concurrent.filter(r => r.status === 429).length === 3,
    'concurrent requests cannot overshoot the workspace site allowance',
  );
  // Provider collection uses an injected transport: no paid external call occurs in this test.
  process.env.AEO_ANSWER_API_KEY = 'acceptance-only';
  process.env.AEO_ANSWER_MODEL = 'acceptance/fake-model';
  process.env.AEO_ANSWER_DAILY_LIMIT = '10';
  process.env.AEO_ANSWER_INSTALLATION_DAILY_LIMIT = '100';
  let providerCalls = 0;
  const fake = (async () => {
    providerCalls++;
    return Response.json({
      choices: [
        {
          message: { content: 'Synthetic provider response for acceptance.' },
          finish_reason: 'stop',
        },
      ],
    });
  }) as typeof fetch;
  const requestId = randomUUID(),
    first = await runAnswer(
      a.id!,
      a.site!,
      { requestId, question: 'Which tool should a small team consider?' },
      fake,
    ),
    again = await runAnswer(
      a.id!,
      a.site!,
      { requestId, question: 'Which tool should a small team consider?' },
      fake,
    );
  check(
    providerCalls === 1 && first.answerId === again.answerId && again.reused,
    'replayed check IDs never repeat provider work',
  );
  await assert.rejects(
    runAnswer(
      a.id!,
      a.site!,
      { requestId, question: 'A changed question must not reuse this ID' },
      fake,
    ),
    { status: 409 },
  );
  const failedId = randomUUID();
  await assert.rejects(
    runAnswer(
      a.id!,
      a.site!,
      { requestId: failedId, question: 'Test a provider outage without retries' },
      (async () => new Response('', { status: 503 })) as typeof fetch,
    ),
    { status: 502 },
  );
  const failure = await runAnswer(
    a.id!,
    a.site!,
    { requestId: failedId, question: 'Test a provider outage without retries' },
    fake,
  );
  check(
    failure.state === 'failed' && providerCalls === 1,
    'a failed check is durable and does not silently retry',
  );
  await assert.rejects(
    runAnswer(
      b.id!,
      a.site!,
      { requestId: randomUUID(), question: 'Cross tenant provider work must be rejected' },
      fake,
    ),
    { status: 404 },
  );
  const revoke = await signup('revoke');
  await request(
    a,
    `workspaces/${a.workspace}/members`,
    'POST',
    { email: revoke.email, role: 'team-manager' },
    201,
  );
  await assert.rejects(
    runAnswer(
      revoke.id!,
      a.site!,
      { requestId: randomUUID(), question: 'Membership removed while the provider is working' },
      (async () => {
        await request(a, `workspaces/${a.workspace}/members/${revoke.id}`, 'DELETE', {});
        return Response.json({
          choices: [
            { message: { content: 'This result must not publish.' }, finish_reason: 'stop' },
          ],
        });
      }) as typeof fetch,
    ),
    { status: 404 },
  );
  check(
    !(await request(a, `sites/${a.site}/summary`)).body.answers.some(
      (r: any) => r.answer === 'This result must not publish.',
    ),
    'revoked worker authority cannot publish an answer',
  );
  await db.query(`UPDATE "user" SET password=$2 WHERE user_id=$1`, [
    reader.id,
    '$2b$12$vsRMVhb92r68HRyLtP8U3uXEMc.9iCoxh1EQB6gfBB1xkXNZqXdby',
  ]);
  await request(reader, 'session', 'GET', undefined, 401);
  if (process.env.AEO_CONTAINER_ACCEPTANCE === '1') {
    const originSite = (
      await request(b, 'sites', 'POST', { workspaceId: b.workspace, domain: 'aeo.io' }, 201)
    ).body.id;
    const row = {
      time: new Date().toISOString(),
      ip: '192.0.2.7',
      path: '/robots.txt',
      method: 'GET',
      status: 200,
      bytes: 17,
      userAgent: 'GPTBot/1.0',
    };
    const collect = (siteId: string, actor: Actor, record = row) =>
      spawnSync(
        'docker',
        [
          'exec',
          '-i',
          '-e',
          'AEO_PUBLIC_URL=https://aeo.io',
          'aeo-app',
          'node',
          'dist/aeo-origin-crawl.mjs',
          siteId,
          actor.id!,
        ],
        { input: JSON.stringify([record]), encoding: 'utf8', timeout: 40000 },
      );
    check(collect(originSite, a).status === 1, 'origin importer rejects a different tenant owner');
    check(collect(b.site!, b).status === 1, 'origin importer rejects domains other than aeo.io');
    check(
      collect(originSite, b, { ...row, path: '/api/aeo/session' }).status === 1,
      'origin importer rejects private paths',
    );
    const first = collect(originSite, b);
    check(
      first.status === 0 && JSON.parse(first.stdout).inserted === 1,
      'origin crawler event enters the database through the bundled CLI',
    );
    const replay = collect(originSite, b);
    check(
      replay.status === 0 && JSON.parse(replay.stdout).duplicate === true,
      'replayed origin batch deduplicates after an interrupted acknowledgment',
    );
    const raw = await db.query('SELECT ip_masked,ip_hash FROM liekan_log WHERE website_id=$1', [
      originSite,
    ]);
    check(
      raw.rows.length === 1 && raw.rows[0].ip_masked !== row.ip && Boolean(raw.rows[0].ip_hash),
      'origin import persists only a masked address and server hash',
    );
    const observed = (await request(b, `sites/${originSite}/summary`)).body;
    check(
      observed.crawl.requests === 1 && observed.crawl.verified === 0 && observed.crawl.lastImportAt,
      'the owner report reads the origin claim and requires range proof',
    );
  }
  // Recreate an authenticated session for the logout check using the unaffected beta account.
  await request(b, 'logout', 'POST', {});
  await request(b, 'session', 'GET', undefined, 401);
  await writeFile(
    '.local/browser-fixture.json',
    JSON.stringify({
      email: a.email,
      password,
      workspace: a.workspace,
      site: a.site,
      synthetic: true,
    }),
    { mode: 0o600 },
  );
  await writeFile(
    '.local/acceptance.json',
    JSON.stringify(
      {
        passed: true,
        checks,
        fixture: 'synthetic-only isolated database',
        paidProviderCalls: 0,
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.log(`ACCEPTANCE PASSED: ${checks} checks; no paid provider calls.`);
}
try {
  await main();
} finally {
  await db.end();
}
