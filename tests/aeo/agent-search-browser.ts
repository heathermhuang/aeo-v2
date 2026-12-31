import { runDaily } from '../../src/lib/aeo/gsc-daily';
import * as google from '../../src/lib/aeo/search-console-google';
import { shift, windowFor } from '../../src/lib/aeo/search-console-data';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { open, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, type Page } from '@playwright/test';
import { signup } from '../../src/lib/aeo/auth';
import { db } from '../../src/lib/aeo/db';
import type { IdentityMessage } from '../../src/lib/aeo/mail';

const origin = 'http://127.0.0.1:3103';
const host = 'docs.agent-search-fixture.example.com';
const docs = 'https://' + host + '/api';
const query = 'Which formats does the fixture API accept?';
if (
  !/^postgresql:\/\/[^/]+@127\.0\.0\.1:\d+\/aeo_v2_candidate$/.test(process.env.DATABASE_URL || '')
)
  throw new Error('The browser journey requires the isolated candidate database.');
const output = await mkdtemp(join(tmpdir(), 'aeo-agent-search-browser-'));
const state = join(output, 'fixture.json');
const serverLog = await open(join(output, 'server.log'), 'w', 0o600);
await writeFile(state, JSON.stringify({}), { mode: 0o600 });
const fixture = resolve('tests/aeo/agent-search-network-fixture.cjs');
const app = spawn(process.execPath, ['--require', fixture, '.next/standalone/server.js'], {
  env: {
    ...process.env,
    HOSTNAME: '127.0.0.1',
    PORT: '3103',
    AEO_PUBLIC_URL: origin,
    APP_SECRET: 'isolated-browser-fixture-only',
    AEO_SIGNUP_ENABLED: 'true',
    AEO_AGENT_SEARCH_ENABLED: 'true',
    AEO_BROWSER_FIXTURE_FILE: state,
    AEO_GSC_CLIENT_ID: 'fixture-google',
    AEO_GSC_CLIENT_SECRET: 'fixture-only',
  },
  stdio: ['ignore', serverLog.fd, serverLog.fd],
});
process.env.AEO_SIGNUP_ENABLED = 'true';
const secondTeam = randomUUID();
let workspace = '';
let user = '';
let site = '';
let otherSite = '';
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const headers = { origin };

async function chooseTeam(page: Page, team: string) {
  const selector = page.getByLabel('Team', { exact: true });
  await expect(selector).toBeVisible();
  if ((await selector.inputValue()) !== team) await selector.selectOption(team);
}
async function crawl(page: Page) {
  await page.getByRole('button', { name: /^Crawl( access)?$/ }).click();
}
const checkPanel = (page: Page) => page.getByRole('region', { name: 'Agent search checks' });
async function openReport(page: Page, id: string) {
  await crawl(page);
  await checkPanel(page).getByLabel('Saved checks').selectOption(id);
}

try {
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(origin + '/api/aeo/health')).status;
        } catch {
          return 0;
        }
      },
      { timeout: 30000 },
    )
    .toBe(200);
  browser = await chromium.launch();
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const first = await desktop.newPage();
  let resume: () => void;
  const pausedScripts = new Promise<void>(resolve => {
    resume = resolve;
  });
  await first.route('**/_next/static/**/*.js', async route => {
    await pausedScripts;
    await route.continue();
  });
  await first.goto(origin + '/#pilot', { waitUntil: 'commit' });
  const signin = first.getByRole('button', { name: 'Sign in', exact: true });
  try {
    await expect(first.getByRole('heading', { name: /Make your website/ })).toBeVisible();
    await expect(signin).toBeDisabled();
    await expect(first.getByRole('button', { name: 'Check website' })).toBeDisabled();
  } finally {
    resume!();
  }
  await expect(first.getByText('Create a pilot workspace')).toBeVisible();
  await signin.click();
  await expect(first.getByRole('heading', { name: 'Welcome back.' })).toBeVisible();
  await first.close();
  console.log('PASS Anonymous HTML, delayed scripts and first interactive sign-in click');
  const email = `agent-browser-${randomUUID()}@example.com`;
  const password = randomBytes(16).toString('hex');
  let identity: IdentityMessage | undefined;
  await signup({ email, workspace: 'Agent Search Browser' }, async message => {
    identity = message;
  });
  assert.ok(identity);
  const joined = await desktop.request.post(origin + '/api/aeo/identity/complete', {
    headers,
    data: { token: identity.token, purpose: identity.purpose, password },
  });
  assert.equal(joined.status(), 200);
  const setCookie = joined.headers()['set-cookie'];
  assert.match(setCookie, /; HttpOnly/);
  assert.match(setCookie, /; Secure/);
  const [name, value] = setCookie.split(';')[0].split('=');
  // The production server emits Secure. This loopback HTTP fixture imports
  // that exact synthetic session into the browser's local cookie jar.
  await desktop.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Lax' }]);
  const sessionResult = await desktop.request.get(origin + '/api/aeo/session');
  assert.equal(sessionResult.status(), 200, 'candidate browser session');
  const session = await sessionResult.json();
  workspace = session.workspaces[0].id;
  user = session.user.id;
  await db.query(
    "INSERT INTO team(team_id,name,created_at) VALUES($1,'Other Preview Team',now())",
    [secondTeam],
  );
  await db.query(
    "INSERT INTO team_user(team_user_id,team_id,user_id,role,created_at) VALUES($1,$2,$3,'team-owner',now())",
    [randomUUID(), secondTeam, user],
  );
  const create = async (workspaceId: string, domain: string) => {
    const response = await desktop.request.post(origin + '/api/aeo/sites', {
      headers,
      data: { workspaceId, domain },
    });
    assert.equal(response.status(), 201);
    return (await response.json()).id as string;
  };
  site = await create(workspace, host);
  otherSite = await create(secondTeam, 'other.agent-search-fixture.example.com');
  const page = await desktop.newPage();
  await page.goto(origin);
  await chooseTeam(page, workspace);
  await crawl(page);
  const application = page.getByRole('region', { name: 'Agent search pilot' });
  await application.getByRole('checkbox').check();
  await application.getByRole('button', { name: 'Start domain verification' }).click();
  const panel = checkPanel(page);
  await expect(panel.getByText('Pilot application · DNS required')).toBeVisible();
  assert.equal(
    (await db.query('SELECT 1 FROM aeo_agent_search_enrollment WHERE website_id=$1', [site]))
      .rowCount,
    0,
  );
  console.log('PASS Owner opt-in waits for domain verification');
  await panel.getByRole('button', { name: 'Create DNS challenge' }).click();
  await expect(panel.getByText('_liekan-verify.' + host)).toBeVisible();
  const txt = await panel.locator('dd code').last().textContent();
  assert.match(txt || '', /^liekan=/);
  await writeFile(state, JSON.stringify({ txt, published: false }));
  await panel.getByRole('button', { name: 'Verify TXT record' }).click();
  await expect(panel.getByText(/DNS verified/)).toBeVisible();
  await panel.getByRole('button', { name: 'Set up a baseline' }).click();
  await panel.getByLabel('Approved question').fill(query);
  await panel.getByLabel('Expected fact').fill('The API accepts two formats');
  await panel.getByLabel('Required qualifier, if any').fill('Text or JSON');
  await panel.getByLabel('Canonical source URL').fill(docs);
  await panel.getByLabel('Approved source aliases, one per line').fill('docs/api/index.formats.md');
  await expect(panel.getByText('3 pilot runs left')).toBeVisible();
  page.once('dialog', dialog => dialog.dismiss());
  await panel.getByRole('button', { name: 'Close setup' }).click();
  await expect(panel.getByLabel('Approved question')).toHaveValue(query);
  await panel.getByLabel('Canonical source URL').fill(docs.replace('https:', 'http:'));
  await panel.getByRole('button', { name: 'Run check', exact: true }).click();
  await expect(panel.getByRole('alert')).toHaveText(
    'Enter a valid HTTPS URL for each canonical source.',
  );
  await expect(panel.getByLabel('Expected fact')).toHaveValue('The API accepts two formats');
  await panel.getByLabel('Canonical source URL').fill(docs);

  let firstRequestId: string | undefined;
  let replayRequestId: string | undefined;
  await page.route('**/agent-search/runs', async route => {
    const id = route.request().postDataJSON().requestId;
    if (!firstRequestId) {
      firstRequestId = id;
      const result = await route.fetch();
      assert.equal(result.status(), 200);
      await route.abort(); // The server committed, but the response was lost.
    } else {
      replayRequestId = id;
      await route.continue();
    }
  });
  await panel.getByRole('button', { name: 'Run check', exact: true }).click();
  await expect(
    panel.getByText('The request may have started. Retry to recover the same check.'),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Retry run request' }).click();
  await expect(panel.getByRole('heading', { name: 'Awaiting review' })).toBeVisible();
  assert.ok(firstRequestId);
  assert.equal(replayRequestId, firstRequestId);
  await page.unroute('**/agent-search/runs');
  await expect(panel.getByText('2 pilot runs left')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Awaiting review' })).toBeVisible();
  const savedChecks = panel.getByLabel('Saved checks');
  await expect(savedChecks).not.toHaveValue('');
  const baseline = await savedChecks.inputValue();
  await panel.getByRole('button', { name: 'Review next question' }).click();
  await expect(panel.getByLabel('Verdict')).toBeFocused();
  await expect(panel.getByRole('heading', { name: 'Passages to review' })).toBeVisible();
  await panel.getByLabel('Verdict').selectOption('stale');
  await panel.getByLabel('Add quote from a passage').selectOption('1');
  await panel.getByLabel('Exact quote from rank 1').fill('JSON only');
  await panel.getByLabel('Review note').fill('The API also accepts text.');
  await panel.getByRole('button', { name: 'Save fact review' }).click();
  await expect(panel.getByText('Incorrect or stale evidence', { exact: true })).toBeVisible();

  await writeFile(state, JSON.stringify({ txt, published: true }));
  await panel.getByRole('button', { name: 'Record correction and recheck' }).click();
  await panel.getByLabel('Corrected page').selectOption(docs);
  await panel.getByLabel('Exact baseline quote').fill('JSON only');
  await panel.getByLabel('What changed?').fill('Documented both supported formats.');
  const localDateTime = (value: Date) =>
    new Date(+value - value.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  const available = new Date(Date.now() + 1000);
  const publishedAt = localDateTime(available);
  await panel.getByLabel('Published at (your local time)').fill(publishedAt);
  await expect(
    panel.getByText('This recheck uses one pilot run. Its comparison will be marked inconclusive.'),
  ).toBeVisible();
  await panel.getByLabel('Index and cache freshness').selectOption('confirmed');
  await panel.getByLabel('Observed refresh at (your local time)').fill(publishedAt);
  await panel
    .getByLabel('What did you observe about the index or cache?')
    .fill('Synthetic index and cache refresh completed.');
  await expect.poll(() => Date.now() > +available).toBe(true);
  await panel.getByRole('button', { name: 'Run check', exact: true }).click();
  await expect(panel.getByText('Published correction')).toBeVisible();
  await expect(savedChecks).not.toHaveValue('');
  await expect(savedChecks).not.toHaveValue(baseline);
  const recheck = await savedChecks.inputValue();
  assert.notEqual(recheck, baseline);
  await panel.getByRole('button', { name: 'Review next question' }).click();
  await panel.getByLabel('Verdict').selectOption('present');
  await panel.getByLabel('Add quote from a passage').selectOption('1');
  await panel.getByLabel('Exact quote from rank 1').fill('The fixture API accepts text or JSON.');
  await panel.getByRole('button', { name: 'Save fact review' }).click();
  await expect(panel.getByText('Improvement', { exact: true })).toBeVisible();
  const desktopBaseline = panel.getByRole('region', { name: 'Baseline evidence' });
  const desktopRecheck = panel.getByRole('region', { name: 'Recheck evidence' });
  await expect(desktopBaseline.getByText('“JSON only”', { exact: true })).toBeVisible();
  await expect(
    desktopRecheck.getByText('“The fixture API accepts text or JSON.”', { exact: true }),
  ).toBeVisible();
  assert.ok((await desktopRecheck.boundingBox())!.x > (await desktopBaseline.boundingBox())!.x);
  await panel.screenshot({ path: join(output, 'desktop.png') });
  console.log(
    'PASS Desktop baseline, correction and fresh synthetic recheck through the actual private app',
  );

  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    deviceScaleFactor: 2,
    hasTouch: true,
    storageState: await desktop.storageState(),
  });
  const mobile = await phone.newPage();
  await mobile.goto(origin);
  await chooseTeam(mobile, workspace);
  await crawl(mobile);
  await expect(checkPanel(mobile).getByLabel('Saved checks')).toHaveValue(recheck);
  await expect(checkPanel(mobile).getByText('Improvement', { exact: true })).toBeVisible();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const phonePanel = checkPanel(mobile);
  const phoneBaseline = phonePanel.getByRole('region', { name: 'Baseline evidence' });
  const phoneRecheck = phonePanel.getByRole('region', { name: 'Recheck evidence' });
  await expect
    .poll(async () => {
      const before = await phoneBaseline.boundingBox();
      const after = await phoneRecheck.boundingBox();
      return Boolean(before && after && after.y >= before.y + before.height);
    })
    .toBe(true);
  await expect(mobile.getByRole('link', { name: 'Skip to content' })).toHaveCSS(
    'clip-path',
    'inset(50%)',
  );
  await phonePanel.screenshot({ path: join(output, 'phone.png') });
  await chooseTeam(mobile, secondTeam);
  await crawl(mobile);
  await expect(checkPanel(mobile)).toHaveCount(0);
  await expect(mobile.getByText(query, { exact: true })).toHaveCount(0);
  await chooseTeam(mobile, workspace);
  await openReport(mobile, recheck);
  await expect(checkPanel(mobile).getByText('Improvement', { exact: true })).toBeVisible();
  console.log('PASS Phone layout, saved report readback and workspace switching');
  await phonePanel.getByRole('button', { name: 'New baseline' }).click();
  for (let index = 1; index <= 10; index++) {
    const inputs = phonePanel.getByRole('group', { name: `Question ${index}`, exact: true });
    await inputs
      .getByLabel('Approved question')
      .fill(`Which formats does fixture example ${index} accept?`);
    await inputs.getByLabel('Expected fact', { exact: true }).fill('The API accepts text or JSON');
    await inputs.getByLabel('Canonical source URL').fill(docs);
    await inputs
      .getByLabel('Approved source aliases, one per line')
      .fill('docs/api/index.formats.md');
    if (index < 10)
      await phonePanel.getByRole('button', { name: 'Add question', exact: true }).click();
  }
  await phonePanel.getByRole('button', { name: 'Run check', exact: true }).click();
  await expect(phonePanel.getByText('0 of 10 questions reviewed')).toBeVisible();
  await expect(
    phonePanel.getByText('Pilot allowance used. Saved checks are still available.'),
  ).toBeVisible();
  await expect(phonePanel.getByRole('button', { name: 'New baseline' })).toHaveCount(0);
  await phonePanel.getByLabel('Jump to question').selectOption('9');
  await expect(
    phonePanel.getByRole('heading', { name: 'Which formats does fixture example 10 accept?' }),
  ).toBeFocused();
  await phonePanel.getByRole('button', { name: 'Review next question' }).click();
  for (let index = 1; index <= 10; index++) {
    const review = phonePanel.getByRole('article').filter({
      has: mobile.getByRole('heading', {
        name: `Which formats does fixture example ${index} accept?`,
        exact: true,
      }),
    });
    await expect(review.getByLabel('Verdict')).toBeFocused();
    await review.getByLabel('Verdict').selectOption('present');
    await review.getByLabel('Add quote from a passage').selectOption('1');
    await review
      .getByLabel('Exact quote from rank 1')
      .fill('The fixture API accepts text or JSON.');
    await review.getByRole('button', { name: 'Save fact review' }).click();
    await expect(phonePanel.getByText(`${index} of 10 questions reviewed`)).toBeVisible();
  }
  await expect(phonePanel.getByRole('status').filter({ hasText: 'Review saved.' })).toBeVisible();
  const tenQuestionRun = await phonePanel.getByLabel('Saved checks').inputValue();
  await db.query(
    "UPDATE aeo_agent_search_receipt SET state='timeout', review=NULL, passages='[]' WHERE run_id=$1 AND position=9",
    [tenQuestionRun],
  );
  await mobile.reload();
  await chooseTeam(mobile, workspace);
  await crawl(mobile);
  await expect(phonePanel.getByText('9 of 10 questions reviewed')).toBeVisible();
  await expect(phonePanel.getByText('1 question without reviewable evidence')).toBeVisible();
  console.log('PASS Ten-question phone review, keyboard focus and pilot allowance');
  await db.query('UPDATE aeo_agent_search_enrollment SET enabled=false WHERE website_id=$1', [
    site,
  ]);
  await mobile.reload();
  await chooseTeam(mobile, workspace);
  await openReport(mobile, recheck);
  await expect(checkPanel(mobile).getByText(/Collection paused/)).toBeVisible();
  await expect(checkPanel(mobile).getByText('Improvement', { exact: true })).toBeVisible();
  const paused = await desktop.request.post(
    origin + '/api/aeo/sites/' + site + '/agent-search/challenge',
    { headers },
  );
  assert.equal(paused.status(), 403);
  const traffic = async (p: Page) =>
    p.getByRole('button', { name: /^Traffic( & conversions)?$/ }).click();
  const gsc = (p: Page) => p.getByRole('region', { name: 'Google Search Console' });
  await traffic(page);
  await expect(gsc(page).getByRole('link', { name: 'How AEO uses Google data' })).toHaveAttribute(
    'href',
    '/privacy#google',
  );
  const connect = page.waitForRequest(req =>
    req.url().startsWith('https://accounts.google.com/o/oauth2/'),
  );
  await page.route('https://accounts.google.com/**', route =>
    route.fulfill({ contentType: 'text/html', body: 'Google consent fixture' }),
  );
  await gsc(page).getByRole('button', { name: 'Connect Google' }).click();
  const auth = new URL((await connect).url());
  const oauthState = auth.searchParams.get('state')!;
  assert.equal(auth.searchParams.get('redirect_uri'), origin + '/api/aeo/search-console/callback');
  const finish = origin + '/api/aeo/search-console/finish';
  const grant = { state: oauthState, code: 'only-browser-test' };
  assert.equal(
    (
      await desktop.request.post(finish, { headers, data: { ...grant, state: 'x'.repeat(43) } })
    ).status(),
    409,
  );
  await page.goto(auth.searchParams.get('redirect_uri') + '?' + new URLSearchParams(grant));
  await expect(gsc(page).getByText('Refresh from Google')).toBeVisible();
  assert.equal((await desktop.request.post(finish, { headers, data: grant })).status(), 409);
  await gsc(page).getByLabel('End date (Pacific)').fill('2026-11-24');
  await gsc(page).getByText('Refresh from Google').click();
  await expect(
    gsc(page).getByText('/docs/guide (parameters hidden)', { exact: true }),
  ).toBeVisible();
  await expect(gsc(page).getByText('5.00%', { exact: true }).first()).toBeVisible();
  const evidence = await desktop.request.get(origin + '/api/aeo/sites/' + site + '/export');
  const saved = await evidence.json();
  assert.equal(saved.searchConsole[0].days.length, 56);
  assert.doesNotMatch(JSON.stringify(saved), /private-test-value|private=hidden|fixture-access/);
  const connection = await db.query(
    'SELECT credential FROM aeo_gsc_connection WHERE website_id=$1',
    [site],
  );
  assert.doesNotMatch(connection.rows[0].credential, /private-test-value/);
  await page.screenshot({ path: join(output, 'google-desktop.png'), fullPage: true });
  await traffic(mobile);
  await expect(
    gsc(mobile).getByText('/docs/guide (parameters hidden)', { exact: true }),
  ).toBeVisible();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mobile.screenshot({ path: join(output, 'google-phone.png'), fullPage: true });
  await expect(gsc(mobile).getByLabel('End date (Pacific)')).toHaveValue('2026-11-24');
  await gsc(mobile).getByLabel('Search type').selectOption('discover');
  await gsc(mobile).getByLabel('Period').selectOption('7');
  await gsc(mobile).getByText('Refresh from Google').click();
  await expect(gsc(mobile).getByText(/No daily rows/)).toBeVisible();
  await gsc(mobile).getByText('Import a daily chart CSV').click();
  await gsc(mobile).getByLabel('End date (Pacific)').fill('2026-08-31');
  await gsc(mobile)
    .getByLabel('Daily CSV')
    .setInputFiles({
      name: 'Chart.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Date,Clicks,Impressions,CTR\n2026-08-29,0,11,0%'),
    });
  await gsc(mobile).getByRole('checkbox').check();
  await gsc(mobile).getByText('Save CSV report').click();
  await expect(gsc(mobile).getByText(/Discover · CSV upload/)).toBeVisible();
  await mobile.reload();
  await chooseTeam(mobile, workspace);
  await traffic(mobile);
  await expect(gsc(mobile).getByLabel('End date (Pacific)')).toHaveValue('2026-11-24');
  await expect(gsc(mobile).getByLabel('Period')).toHaveValue('28');
  await gsc(mobile).getByLabel('Search type').selectOption('discover');
  await expect(gsc(mobile).getByLabel('End date (Pacific)')).toHaveValue('2026-08-31');
  await expect(gsc(mobile).getByLabel('Period')).toHaveValue('7');
  console.log('PASS Saved dates and periods restored after reload and search type change');
  await gsc(mobile).getByText('Enable daily sync').click();
  await expect(gsc(mobile).getByText('Pause daily sync')).toBeVisible();
  const sessionId = (
    await db.query('SELECT session_id FROM aeo_gsc_schedule WHERE website_id=$1', [site])
  ).rows[0].session_id;
  process.env.APP_SECRET = 'isolated-browser-fixture-only';
  const provider: typeof google = {
    ...google,
    token: async params => {
      assert.ok('refresh_token' in params && params.refresh_token === 'private-test-value');
      return { access_token: 'fixture-access' };
    },
    scheduledReport: async (access, property, hostname, surface) => {
      assert.equal(hostname, host);
      assert.equal(access, 'fixture-access');
      const range = windowFor({ end: '2026-12-20', days: 28, surface });
      const days = Array.from({ length: 56 }, (_, i) => ({
        key: shift(range.previousStart, i),
        clicks: i < 28 ? 5 : 0,
        impressions: i < 28 ? 30 : 15,
      }));
      const pages = [{ key: '/docs', impressions: 150, clicks: 0 }];
      return {
        daily: {
          ...range,
          source: 'Google API',
          property,
          fetchedAt: new Date().toISOString(),
          days,
          pages,
          previousPages: pages,
        },
        history: days,
      };
    },
    inspectHome: async () => ({
      checkedAt: new Date().toISOString(),
      verdict: 'PASS',
      coverageState: 'Indexed by Google',
    }),
  };
  const results = await Promise.all([runDaily(sessionId, provider), runDaily(sessionId, provider)]);
  assert.deepEqual(results.sort(), ['complete', 'skipped']);
  await mobile.reload();
  await chooseTeam(mobile, workspace);
  await traffic(mobile);
  await expect(gsc(mobile).getByText('Indexed by Google', { exact: false })).toBeVisible();
  await expect(gsc(mobile).getByText(/Impressions fell from 840 to 420/)).toBeVisible();
  await expect(gsc(mobile).getByText('Review click-through on /docs')).toBeVisible();
  await gsc(mobile)
    .getByText(/Google history/)
    .click();
  await expect(gsc(mobile).getByText('2026-12', { exact: true })).toBeVisible();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mobile.screenshot({ path: join(output, 'daily-phone.png'), fullPage: true });
  await gsc(mobile).getByRole('button', { name: 'Manual report' }).click();
  await expect(gsc(mobile).getByLabel('End date (Pacific)')).toHaveValue('2026-11-24');
  const history = (
    await (await desktop.request.get(origin + '/api/aeo/sites/' + site + '/export')).json()
  ).searchConsoleHistory;
  assert.equal(history.length, 3);
  const web = history.find(r => r.surface === 'web');
  assert.equal(web.history.length, new Set(web.history.map(d => d.key)).size);
  assert.equal(web.history.length, 82);
  await gsc(mobile).getByText('Pause daily sync').click();
  await expect(gsc(mobile).getByText('Enable daily sync')).toBeVisible();
  assert.equal(await runDaily(sessionId, provider), 'skipped');
  await gsc(mobile).getByText('Enable daily sync').click();
  await expect(gsc(mobile).getByText('Pause daily sync')).toBeVisible();
  const nextId = (
    await db.query('SELECT session_id FROM aeo_gsc_schedule WHERE website_id=$1', [site])
  ).rows[0].session_id;
  const denied = await runDaily(nextId, {
    ...provider,
    token: async () => {
      await db.query("UPDATE team_user SET role='team-view-only' WHERE team_id=$1 AND user_id=$2", [
        workspace,
        user,
      ]);
      return { access_token: 'revoked' };
    },
  });
  assert.equal(denied, 'unavailable');
  assert.equal(
    (await db.query('SELECT successful_at FROM aeo_gsc_schedule WHERE session_id=$1', [nextId]))
      .rows[0].successful_at,
    null,
  );
  await db.query("UPDATE team_user SET role='team-owner' WHERE team_id=$1 AND user_id=$2", [
    workspace,
    user,
  ]);
  console.log(
    'PASS Daily session, concurrent run, monthly trends, recommendations, pause and role removal',
  );
  await gsc(mobile).getByText('Manage Search Console data').click();
  mobile.once('dialog', d => d.accept());
  await gsc(mobile).getByText('Disconnect and clear reports').click();
  await expect(gsc(mobile).getByText(/Cleared the connection/)).toBeVisible();
  assert.deepEqual(
    (
      await (
        await desktop.request.get(origin + '/api/aeo/sites/' + site + '/search-console')
      ).json()
    ).reports,
    [],
  );
  assert.equal(
    (await db.query('SELECT 1 FROM aeo_gsc_archive WHERE website_id=$1', [site])).rowCount,
    0,
  );
  assert.equal(
    (await db.query('SELECT 1 FROM aeo_gsc_schedule WHERE website_id=$1', [site])).rowCount,
    0,
  );
  console.log('PASS Synthetic Google consent, refresh, export, replay, phone CSV and disconnect');
  const log = await readFile(join(output, 'server.log'), 'utf8');
  assert.equal(log.includes(query) || log.includes('The fixture API accepts JSON only.'), false);
  console.log('PASS Live pause leaves saved evidence private and readable');

  console.log('Local synthetic browser receipts saved to ' + output);
} finally {
  await browser?.close();
  app.kill();
  await serverLog.close();
  try {
    const sites = [site, otherSite].filter(Boolean);
    if (sites.length) {
      const count = (
        await db.query(
          'SELECT count(*)::int AS n FROM aeo_agent_search_receipt WHERE run_id IN (SELECT id FROM aeo_agent_search_run WHERE website_id=ANY($1))',
          [sites],
        )
      ).rows[0].n;
      await db.query('UPDATE aeo_agent_search_budget SET reserved=reserved-$1 WHERE scope=$2', [
        count,
        'installation',
      ]);
      await db.query('DELETE FROM aeo_agent_search_budget WHERE scope=ANY($1)', [
        sites.map(id => 'site:' + id),
      ]);
      await db.query('DELETE FROM liekan_collection_policy WHERE website_id=ANY($1)', [sites]);
      await db.query('DELETE FROM liekan_crawler_domain_verification WHERE website_id=ANY($1)', [
        sites,
      ]);
      await db.query('DELETE FROM website WHERE website_id=ANY($1)', [sites]);
    }
    const teams = [workspace, secondTeam].filter(Boolean);
    await db.query('DELETE FROM team_user WHERE team_id=ANY($1)', [teams]);
    await db.query('DELETE FROM team WHERE team_id=ANY($1)', [teams]);
    if (user) await db.query('DELETE FROM "user" WHERE user_id=$1', [user]);
  } finally {
    await db.end();
  }
}
