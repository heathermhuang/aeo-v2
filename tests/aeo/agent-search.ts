import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { agentSearchFor } from '../../src/lib/aeo/agent-search';
import { digest } from '../../src/lib/aeo/auth';
import { db } from '../../src/lib/aeo/db';
import { createSite } from '../../src/lib/aeo/service';
import type { SearchQuestion } from '../../src/lib/aeo/agent-search-contracts';
import type { collectAgentSearch } from '../../src/lib/aeo/agent-search-transport';

if (
  !/^postgresql:\/\/[^/]+@127\.0\.0\.1:\d+\/aeo_v2_candidate$/.test(process.env.DATABASE_URL || '')
)
  throw new Error('Agent search integration requires the isolated candidate database.');

const ids = {
  owner: randomUUID(),
  manager: randomUUID(),
  reader: randomUUID(),
  foreign: randomUUID(),
};
const workspace = randomUUID();
const otherWorkspace = randomUUID();
const host = 'docs.agent-search.example.com';
const page = `https://${host}/api`;
const question: SearchQuestion = {
  query: 'Which formats does the API accept?',
  facts: [{ fact: 'The API accepts two formats', qualifier: 'Requests may use text or JSON' }],
  sources: [{ canonical: page, aliases: ['docs/api/index.formats.md'] }],
};
type Actor = keyof typeof ids;
const tokens = new Map<Actor, string>();
async function seed() {
  for (const actor of Object.keys(ids) as Actor[]) {
    const email = `agent-search-${ids[actor]}@example.com`;
    const password = 'synthetic-password-hash';
    await db.query(
      `INSERT INTO "user"(user_id,username,password,role,created_at) VALUES($1,$2,$3,'user',now())`,
      [ids[actor], email, password],
    );
    await db.query('INSERT INTO aeo_identity(user_id,email) VALUES($1,$2)', [ids[actor], email]);
    const token = randomBytes(32).toString('base64url');
    tokens.set(actor, token);
    await db.query(
      `INSERT INTO aeo_session(token_hash,user_id,password_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')`,
      [digest(token), ids[actor], digest(password)],
    );
  }
  await db.query(
    "INSERT INTO team(team_id,name,created_at) VALUES($1,'Agent search',now()),($2,'Outside',now())",
    [workspace, otherWorkspace],
  );
  for (const [actor, team, role] of [
    ['owner', workspace, 'team-owner'],
    ['manager', workspace, 'team-manager'],
    ['reader', workspace, 'team-view-only'],
    ['foreign', otherWorkspace, 'team-owner'],
  ] as const)
    await db.query(
      'INSERT INTO team_user(team_user_id,team_id,user_id,role,created_at) VALUES($1,$2,$3,$4,now())',
      [randomUUID(), team, ids[actor], role],
    );
}
const request = (actor: Actor) =>
  new Request('http://127.0.0.1/api/aeo', {
    headers: { cookie: 'aeo_v2_session=' + tokens.get(actor) },
  });
const baselineInput = (questions = [question]) => ({
  kind: 'baseline',
  requestId: randomUUID(),
  questions,
});
const observation = (excerpt: string) => ({
  state: 'retrieved' as const,
  status: 200,
  passages: [
    { rank: 1, reference: 'docs/api/index.formats.md', canonical: page, excerpt, truncated: false },
  ],
});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return { resolve, promise };
};
function deny(promise: Promise<unknown>, status: number) {
  return assert.rejects(promise, { status });
}
const installScope = 'installation';
let initialQuota: number | undefined;
const siteIds: string[] = [];
try {
  await seed();
  const { id } = await createSite(ids.owner, { workspaceId: workspace, domain: host });
  const { id: unapproved } = await createSite(ids.foreign, {
    workspaceId: otherWorkspace,
    domain: host,
  });
  siteIds.push(id, unapproved);
  initialQuota = (
    await db.query('SELECT reserved FROM aeo_agent_search_budget WHERE scope=$1', [installScope])
  ).rows[0]?.reserved;
  await db.query('DELETE FROM aeo_agent_search_budget WHERE scope=$1', [installScope]);
  let proofHash = '';
  let queryCount = 0;
  let response = 'Requests can use JSON only.';
  let afterSend: (() => Promise<void>) | undefined;
  let beforeSend: (() => Promise<void>) | undefined;
  const collect: typeof collectAgentSearch = async (hostname, q, authorize) => {
    assert.equal(hostname, host);
    assert.ok([question.query, 'Does the API accept text?'].includes(q.query));
    await beforeSend?.();
    await authorize();
    queryCount++;
    await afterSend?.();
    return observation(response);
  };
  const check = (actor: Actor, websiteId = id) =>
    agentSearchFor(request(actor), websiteId, {
      hasProof: async (hostname, hash) => hostname === host && hash === proofHash,
      collect,
    });
  const enroll = (site: string, team: string, hostname = host) =>
    db.query(
      'INSERT INTO aeo_agent_search_enrollment(workspace_id,website_id,hostname,enabled) VALUES($1,$2,$3,true)',
      [team, site, hostname],
    );

  assert.equal((await check('owner').overview()).enrolled, false);
  await deny(check('foreign').overview(), 404);
  await enroll(unapproved, otherWorkspace, 'www.' + host);
  process.env.AEO_AGENT_SEARCH_ENABLED = 'true';
  assert.equal((await check('foreign', unapproved).overview()).enrolled, false);
  await deny(check('foreign', unapproved).createProof(), 403);
  await deny(check('reader').apply({ hostname: host, consent: true }), 403);
  await deny(check('manager').apply({ hostname: host, consent: true }), 403);
  await deny(check('owner').apply({ hostname: host, consent: false }), 400);
  await deny(check('owner').apply({ hostname: 'other.example.com', consent: true }), 400);
  await enroll(id, workspace);
  delete process.env.AEO_AGENT_SEARCH_ENABLED;
  await deny(check('owner').createProof(), 403);
  process.env.AEO_AGENT_SEARCH_ENABLED = 'true';
  await deny(check('reader').createProof(), 403);
  await deny(check('owner').start(baselineInput()), 409);
  const challenge = await check('owner').createProof();
  assert.equal(challenge.name, '_liekan-verify.' + host);
  await deny(check('owner').verifyProof(), 409);
  proofHash = digest(challenge.value);
  assert.ok((await check('manager').verifyProof()).verifiedAt);
  assert.ok((await check('reader').overview()).proof?.verifiedAt);
  assert.equal((await check('reader').overview()).remainingRuns, null);
  assert.equal((await check('owner').overview()).remainingRuns, 3);
  assert.equal(JSON.stringify(await check('reader').overview()).includes(challenge.value), false);

  const input = baselineInput();
  const [baseline, replay] = await Promise.all([
    check('owner').start(input),
    check('owner').start(input),
  ]);
  assert.equal(replay.id, baseline.id);
  await deny(
    check('owner').start({
      ...input,
      questions: [{ ...question, query: 'A different question?' }],
    }),
    409,
  );
  await deny(check('manager').start(input), 409);
  await deny(check('foreign').run(baseline.id), 404);
  await deny(check('reader').step({ runId: baseline.id, position: 0 }), 403);
  const step = { runId: baseline.id, position: 0 };
  proofHash = '';
  await deny(check('owner').step(step), 409);
  assert.equal(queryCount, 0);
  proofHash = digest(challenge.value);
  beforeSend = async () => {
    await db.query("UPDATE team_user SET role='team-view-only' WHERE team_id=$1 AND user_id=$2", [
      workspace,
      ids.manager,
    ]);
  };
  await deny(check('manager').step(step), 403);
  assert.equal(queryCount, 0);
  beforeSend = undefined;
  await db.query("UPDATE team_user SET role='team-manager' WHERE team_id=$1 AND user_id=$2", [
    workspace,
    ids.manager,
  ]);
  const entered = deferred(),
    finish = deferred();
  afterSend = async () => {
    entered.resolve();
    await finish.promise;
  };
  const inFlight = check('owner').step(step);
  await entered.promise;
  try {
    assert.equal((await check('owner').step(step))?.receipts[0].state, 'sending');
    assert.equal(queryCount, 1);
  } finally {
    finish.resolve();
  }
  const observed = await inFlight;
  assert.equal(observed?.receipts[0].state, 'retrieved');
  assert.equal((await check('owner').step(step))?.receipts[0].state, 'retrieved');
  assert.equal(queryCount, 1);
  afterSend = undefined;
  const review = {
    ...step,
    facts: [
      {
        verdict: 'stale',
        evidence: [{ rank: 1, quote: 'JSON only' }],
        note: 'Plain text is also supported.',
      },
    ],
  };
  await deny(check('reader').review(review), 403);
  await check('manager').review(review);
  assert.equal((await check('reader').run(baseline.id)).receipts[0].review?.[0].verdict, 'stale');
  console.log('PASS Current role, tenant, proof and concurrent replay checks');

  const now = new Date().toISOString();
  const recheckInput = {
    kind: 'recheck',
    baselineId: baseline.id,
    requestId: randomUUID(),
    change: {
      page,
      evidence: { position: 0, rank: 1, quote: 'JSON only' },
      fix: 'Document text and JSON',
      publishedAt: now,
      observedAt: now,
      freshness: 'confirmed',
      freshnessEvidence: 'Refreshed synthetic index and cache.',
    },
  };
  const recheck = await check('owner').start(recheckInput);
  assert.deepEqual(recheck.questions, baseline.questions);
  assert.equal(recheck.baselineId, baseline.id);
  assert.equal(
    (
      await db.query(
        'SELECT count(*)::int AS count FROM aeo_agent_search_revision WHERE website_id=$1',
        [id],
      )
    ).rows[0].count,
    1,
  );
  await deny(check('owner').review(review), 409);
  response = 'Requests may use text or JSON.';
  const corrected = await check('owner').step({ runId: recheck.id, position: 0 });
  assert.equal(corrected?.receipts[0].passages[0].excerpt, response);
  await check('owner').review({
    runId: recheck.id,
    position: 0,
    facts: [{ verdict: 'present', note: '', evidence: [{ rank: 1, quote: response }] }],
  });

  const last = await check('owner').start(
    baselineInput([question, { ...question, query: 'Does the API accept text?' }]),
  );
  await deny(check('owner').step({ runId: last.id, position: 1 }), 409);
  afterSend = async () => {
    await db.query('DELETE FROM aeo_session WHERE token_hash=$1', [digest(tokens.get('manager')!)]);
  };
  await deny(check('manager').step({ runId: last.id, position: 0 }), 401);
  const interrupted = (await check('owner').run(last.id)).receipts[0];
  assert.equal(interrupted.state, 'interrupted');
  assert.deepEqual(interrupted.passages, []);
  assert.equal(queryCount, 3);
  await check('owner').step({ runId: last.id, position: 0 });
  assert.equal(queryCount, 3);
  await deny(check('owner').start(baselineInput()), 429);
  assert.equal((await check('owner').overview()).remainingRuns, 0);
  // Simulate a terminated process whose claim outlived it.
  await db.query(
    `UPDATE aeo_agent_search_receipt SET state='sending',observed_at=NULL,
    started_at=clock_timestamp()-interval '1 minute' WHERE run_id=$1 AND position=0`,
    [last.id],
  );
  assert.equal((await check('reader').run(last.id)).receipts[0].state, 'interrupted');
  await check('owner').step({ runId: last.id, position: 0 });
  assert.equal(
    (
      await db.query('SELECT state FROM aeo_agent_search_receipt WHERE run_id=$1 AND position=0', [
        last.id,
      ])
    ).rows[0].state,
    'interrupted',
  );
  assert.equal(queryCount, 3);
  afterSend = undefined;
  const resumed = await check('owner').step({ runId: last.id, position: 1 });
  assert.equal(resumed?.remaining, 0);
  assert.deepEqual(
    resumed?.receipts.map(r => r.state),
    ['interrupted', 'retrieved'],
  );
  assert.equal(queryCount, 4);
  console.log('PASS Frozen baseline, paired review and resumable interrupted batches');

  await check('foreign', unapproved).apply({ hostname: host, consent: true });
  await deny(check('foreign', unapproved).start(baselineInput()), 403);
  await deny(check('foreign', unapproved).apply({ hostname: host, consent: true }), 409);
  const outsideProof = await check('foreign', unapproved).createProof();
  proofHash = digest(outsideProof.value);
  await check('foreign', unapproved).verifyProof();
  await db.query('UPDATE aeo_agent_search_budget SET reserved=300 WHERE scope=$1', [installScope]);
  await deny(check('foreign', unapproved).start(baselineInput()), 429);
  assert.equal((await check('foreign', unapproved).overview()).runs.length, 0);
  assert.equal(
    (await db.query('SELECT 1 FROM aeo_agent_search_budget WHERE scope=$1', ['site:' + unapproved]))
      .rowCount,
    0,
  );
  await db.query('UPDATE aeo_agent_search_budget SET reserved=299 WHERE scope=$1', [installScope]);
  const finalSlot = await check('foreign', unapproved).start(baselineInput());
  await check('foreign', unapproved).withdraw();
  await deny(check('foreign', unapproved).step({ runId: finalSlot.id, position: 0 }), 403);
  await deny(check('foreign', unapproved).createProof(), 403);
  assert.equal((await check('foreign', unapproved).overview()).canCollect, false);
  delete process.env.AEO_AGENT_SEARCH_ENABLED;
  await deny(check('foreign', unapproved).step({ runId: finalSlot.id, position: 0 }), 403);
  assert.equal((await check('reader').overview()).canCollect, false);
  assert.equal((await check('reader').run(recheck.id)).receipts[0].review?.[0].verdict, 'present');
  await db.query('DELETE FROM team_user WHERE team_id=$1 AND user_id=$2', [workspace, ids.reader]);
  await deny(check('reader').run(recheck.id), 404);
  console.log('PASS Transactional allowances, pause and private retained readback');
} finally {
  try {
    if (siteIds.length) {
      await db.query('DELETE FROM liekan_collection_policy WHERE website_id=ANY($1)', [siteIds]);
      await db.query('DELETE FROM liekan_crawler_domain_verification WHERE website_id=ANY($1)', [
        siteIds,
      ]);
      await db.query('DELETE FROM website WHERE website_id=ANY($1)', [siteIds]);
      await db.query('DELETE FROM aeo_agent_search_budget WHERE scope=ANY($1)', [
        siteIds.map(id => 'site:' + id),
      ]);
    }
    await db.query('DELETE FROM aeo_agent_search_budget WHERE scope=$1', [installScope]);
    if (initialQuota !== undefined)
      await db.query('INSERT INTO aeo_agent_search_budget(scope,reserved) VALUES($1,$2)', [
        installScope,
        initialQuota,
      ]);
    await db.query('DELETE FROM team_user WHERE team_id=ANY($1)', [[workspace, otherWorkspace]]);
    await db.query('DELETE FROM team WHERE team_id=ANY($1)', [[workspace, otherWorkspace]]);
    await db.query('DELETE FROM "user" WHERE user_id=ANY($1)', [Object.values(ids)]);
  } finally {
    await db.end();
  }
}
