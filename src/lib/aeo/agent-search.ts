import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  crawlerProofName,
  crawlerProofValue,
  hasCrawlerProof,
} from '../liekan/crawler-control/domain-proof';
import { digest, principal, site } from './auth';
import { AeoError } from './contracts';
import { db, transaction } from './db';
import {
  searchReviewInput,
  startSearchInput,
  stepSearchInput,
  validateSearchReview,
  type SearchChange,
  type SearchOverview,
  type SearchQuestion,
  type SearchReceipt,
  type SearchRun,
  type SearchRunSummary,
} from './agent-search-contracts';
import { collectAgentSearch } from './agent-search-transport';

const siteLimit = 3;
const installationLimit = 300;
const collecting = () => process.env.AEO_AGENT_SEARCH_ENABLED === 'true';
const scopeFilter = 'workspace_id=$1 AND website_id=$2 AND hostname=$3';
const scopeRun = 'r.workspace_id=$1 AND r.website_id=$2 AND r.hostname=$3';
const receiptFields = `position,
  CASE WHEN state='sending' AND started_at <= clock_timestamp()-interval '45 seconds'
    THEN 'interrupted' ELSE state END AS state,
  observed_at AS "observedAt", status, passages, review, reviewed_at AS "reviewedAt"`;
const active = `(state='pending' OR
  (state='sending' AND started_at > clock_timestamp()-interval '45 seconds'))`;

export function agentSearchFor(
  request: Request,
  siteId: string,
  { hasProof = hasCrawlerProof, collect = collectAgentSearch } = {},
) {
  async function scoped(tx: PoolClient, write = false) {
    const user = await principal(request, tx, true);
    const website = await site(user.id, siteId, write, tx, true);
    return {
      userId: user.id,
      owner: website.role === 'team-owner',
      hostname: website.domain as string,
      canManage: ['team-owner', 'team-manager'].includes(website.role),
      key: [website.workspaceId as string, siteId, website.domain as string],
    };
  }
  type Scope = Awaited<ReturnType<typeof scoped>>;

  async function enrollment(tx: PoolClient, scope: Scope) {
    return (
      await tx.query(
        `SELECT enabled FROM aeo_agent_search_enrollment WHERE ${scopeFilter} FOR SHARE`,
        scope.key,
      )
    ).rows[0] as { enabled: boolean } | undefined;
  }

  async function signup(tx: PoolClient, scope: Scope) {
    return (
      await tx.query(
        'SELECT owner_id,verified_at,withdrawn_at FROM aeo_pilot_signup WHERE ' + scopeFilter,
        scope.key,
      )
    ).rows[0];
  }
  async function proofAccess(tx: PoolClient, scope: Scope) {
    const entry = await signup(tx, scope);
    if (
      collecting() &&
      scope.owner &&
      entry?.owner_id === scope.userId &&
      !entry.verified_at &&
      !entry.withdrawn_at
    )
      return true;
    await requireCollection(tx, scope);
    return false;
  }
  async function admit(tx: PoolClient, scope: Scope) {
    await tx.query('SELECT pg_advisory_xact_lock(12800049)');
    const entry = await signup(tx, scope);
    if (!entry || entry.withdrawn_at || entry.owner_id !== scope.userId || entry.verified_at)
      throw new AeoError(409, 'Pilot request changed. Reload this website.');
    const slots = (
      await tx.query(
        'SELECT owner_id,workspace_id,hostname FROM aeo_pilot_signup WHERE verified_at IS NOT NULL AND withdrawn_at IS NULL',
      )
    ).rows;
    if (slots.length >= 3)
      throw new AeoError(409, 'All three places are filled. Your request is on the waiting list.');
    if (
      slots.some(
        row =>
          row.owner_id === scope.userId ||
          row.workspace_id === scope.key[0] ||
          row.hostname === scope.hostname,
      )
    )
      throw new AeoError(409, 'The pilot allows one place per owner, team and hostname.');
    await tx.query('UPDATE aeo_pilot_signup SET verified_at=now() WHERE ' + scopeFilter, scope.key);
    await tx.query(
      `INSERT INTO aeo_agent_search_enrollment(workspace_id,website_id,hostname,enabled) VALUES($1,$2,$3,true)
    ON CONFLICT(workspace_id,website_id,hostname) DO NOTHING`,
      scope.key,
    );
  }

  async function requireCollection(tx: PoolClient, scope: Scope) {
    const pilot = await enrollment(tx, scope);
    if (!pilot?.enabled || !collecting())
      throw new AeoError(403, 'Agent search collection is paused for this website.');
  }

  async function proof(tx: PoolClient, scope: Scope) {
    return (
      await tx.query(
        `SELECT challenge_hash AS "challengeHash", expires_at AS "expiresAt", verified_at AS "verifiedAt",
        expires_at > clock_timestamp() AS active
       FROM liekan_crawler_domain_verification WHERE website_id=$1 AND hostname=$2 FOR SHARE`,
        [siteId, scope.hostname],
      )
    ).rows[0] as
      | {
          challengeHash: string;
          expiresAt: string;
          verifiedAt: string | null;
          active: boolean;
        }
      | undefined;
  }

  async function verified(tx: PoolClient, scope: Scope, expected?: string) {
    const record = await proof(tx, scope);
    if (!record?.verifiedAt || (expected && record.challengeHash !== expected))
      throw new AeoError(409, 'Verify current control of this hostname with the DNS TXT record.');
    return record.challengeHash;
  }

  async function readRun(
    tx: PoolClient,
    scope: Scope,
    id: string,
    lock = false,
  ): Promise<SearchRun> {
    const run = (
      await tx.query(
        `SELECT r.id,r.hostname,r.created_at AS "createdAt",r.baseline_id AS "baselineId",
        r.change,v.questions FROM aeo_agent_search_run r
       JOIN aeo_agent_search_revision v ON v.id=r.revision_id
       WHERE ${scopeRun} AND r.id=$4` + (lock ? ' FOR UPDATE OF r' : ''),
        [...scope.key, id],
      )
    ).rows[0];
    if (!run) throw new AeoError(404, 'Search check not found.');
    const { rows: receipts } = await tx.query<SearchReceipt>(
      `SELECT ${receiptFields} FROM aeo_agent_search_receipt WHERE run_id=$1 ORDER BY position`,
      [id],
    );
    return {
      ...run,
      receipts,
      remaining: receipts.filter(r => r.state === 'pending' || r.state === 'sending').length,
    } as SearchRun;
  }

  async function reserve(tx: PoolClient, key: string, amount: number, limit: number) {
    const result = await tx.query(
      `INSERT INTO aeo_agent_search_budget(scope,reserved) VALUES($1,$2)
       ON CONFLICT(scope) DO UPDATE SET reserved=aeo_agent_search_budget.reserved+EXCLUDED.reserved
       WHERE aeo_agent_search_budget.reserved+EXCLUDED.reserved <= $3 RETURNING reserved`,
      [key, amount, limit],
    );
    if (!result.rowCount)
      throw new AeoError(429, 'The Agent search pilot allowance has been used.');
  }

  return {
    overview: () =>
      transaction(async tx => {
        const scope = await scoped(tx);
        const pilot = await enrollment(tx, scope);
        const entry = await signup(tx, scope);
        const ownEntry = entry && scope.owner && scope.userId === entry.owner_id;
        const pending = ownEntry && !entry.withdrawn_at && !entry.verified_at;
        const domain = (pilot || pending) && (await proof(tx, scope));
        const used =
          pilot && scope.canManage
            ? ((
                await tx.query('SELECT reserved FROM aeo_agent_search_budget WHERE scope=$1', [
                  'site:' + siteId,
                ])
              ).rows[0]?.reserved ?? 0)
            : null;
        const { rows: runs } = await tx.query<SearchRunSummary>(
          `SELECT r.id,r.created_at AS "createdAt",r.baseline_id AS "baselineId",
          (SELECT count(*)::int FROM aeo_agent_search_receipt WHERE run_id=r.id AND ${active}) AS remaining
         FROM aeo_agent_search_run r WHERE ${scopeRun} ORDER BY r.created_at DESC`,
          scope.key,
        );
        return {
          hostname: scope.hostname,
          enrolled: Boolean(pilot),
          canApply: Boolean(
            scope.owner &&
              collecting() &&
              !entry &&
              !pilot &&
              !/(^|\.)aeo\.io$/i.test(scope.hostname),
          ),
          applicant: Boolean(ownEntry && !entry.withdrawn_at),
          pending: Boolean(pending && collecting()),
          canManage: scope.canManage,
          canCollect: Boolean(pilot?.enabled && collecting()),
          remainingRuns: used === null ? null : Math.max(0, siteLimit - used),
          proof: domain
            ? {
                name: crawlerProofName(scope.hostname),
                expiresAt: domain.expiresAt,
                verifiedAt: domain.verifiedAt,
              }
            : null,
          runs,
        } satisfies SearchOverview;
      }),
    run: (id: string) => transaction(async tx => readRun(tx, await scoped(tx), id)),
    async apply(input: unknown) {
      return transaction(async tx => {
        const scope = await scoped(tx, true);
        const data = input as { hostname?: string; consent?: boolean };
        if (!collecting() || !scope.owner || /(^|\.)aeo\.io$/i.test(scope.hostname))
          throw new AeoError(403, 'Only an independent site owner can apply.');
        if (data?.hostname !== scope.hostname || data?.consent !== true)
          throw new AeoError(400, 'Confirm your hostname and pilot consent.');
        await tx.query('SELECT pg_advisory_xact_lock(12800049)');
        if ((await enrollment(tx, scope)) || (await signup(tx, scope)))
          throw new AeoError(
            409,
            'This website has a prior pilot record. Contact support for help.',
          );
        await tx.query(
          'INSERT INTO aeo_pilot_signup(workspace_id,website_id,hostname,owner_id) VALUES($1,$2,$3,$4)',
          [...scope.key, scope.userId],
        );
        return { pending: true };
      });
    },
    async withdraw() {
      return transaction(async tx => {
        const scope = await scoped(tx, true);
        await tx.query('SELECT pg_advisory_xact_lock(12800049)');
        const entry = await signup(tx, scope);
        if (!scope.owner || entry?.owner_id !== scope.userId)
          throw new AeoError(403, 'Only the enrolling owner can withdraw.');
        await tx.query(
          'UPDATE aeo_pilot_signup SET withdrawn_at=now() WHERE ' + scopeFilter,
          scope.key,
        );
        await tx.query(
          'UPDATE aeo_agent_search_enrollment SET enabled=false WHERE ' + scopeFilter,
          scope.key,
        );
        return { withdrawn: true };
      });
    },
    async createProof() {
      return transaction(async tx => {
        const scope = await scoped(tx, true);
        await proofAccess(tx, scope);
        const value = crawlerProofValue(siteId);
        // Reuse the crawler proof store with the exact hostname as declared in AEO.
        const { rows } = await tx.query(
          `INSERT INTO liekan_crawler_domain_verification(website_id,hostname,challenge_hash,expires_at,created_by)
           VALUES($1,$2,$3,now()+interval '24 hours',$4)
           ON CONFLICT(website_id,hostname) DO UPDATE SET challenge_hash=EXCLUDED.challenge_hash,
             expires_at=EXCLUDED.expires_at,verified_at=NULL,created_by=EXCLUDED.created_by,created_at=now()
           RETURNING expires_at AS "expiresAt"`,
          [siteId, scope.hostname, digest(value), scope.userId],
        );
        return {
          name: crawlerProofName(scope.hostname),
          value,
          expiresAt: rows[0].expiresAt,
          verifiedAt: null,
        };
      });
    },
    async verifyProof() {
      const prepared = await transaction(async tx => {
        const scope = await scoped(tx, true);
        await proofAccess(tx, scope);
        const record = await proof(tx, scope);
        if (!record || (!record.active && !record.verifiedAt))
          throw new AeoError(409, 'Create a new DNS challenge.');
        return { key: scope.key, host: scope.hostname, hash: record.challengeHash };
      });
      if (!(await hasProof(prepared.host, prepared.hash)))
        throw new AeoError(
          409,
          'The DNS TXT record could not be verified. Check it and try again.',
        );
      return transaction(async tx => {
        const scope = await scoped(tx, true);
        const pending = await proofAccess(tx, scope);
        if (scope.key.join('/') !== prepared.key.join('/'))
          throw new AeoError(409, 'The website changed. Verify the current hostname.');
        const result = await tx.query(
          `UPDATE liekan_crawler_domain_verification SET verified_at=clock_timestamp()
           WHERE website_id=$1 AND hostname=$2 AND challenge_hash=$3
             AND (verified_at IS NOT NULL OR expires_at>clock_timestamp())
           RETURNING expires_at AS "expiresAt", verified_at AS "verifiedAt"`,
          [siteId, scope.hostname, prepared.hash],
        );
        if (!result.rowCount)
          throw new AeoError(409, 'The DNS challenge changed. Verify the current record.');
        if (pending) await admit(tx, scope);
        return { name: crawlerProofName(scope.hostname), ...result.rows[0] };
      });
    },
    async start(input: unknown) {
      const parsed = startSearchInput.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const message =
          issue.code === 'custom' && issue.message !== 'Invalid input'
            ? issue.message
            : issue.path.includes('canonical')
              ? 'Enter a valid HTTPS URL for each canonical source.'
              : 'Check the question, evidence and source fields, then try again.';
        throw new AeoError(400, message);
      }
      const data = parsed.data;
      const { requestId, ...payload } = data;
      const hash = digest(JSON.stringify(payload));
      return transaction(async tx => {
        // Serialize request-key lookup and reservation for this site, including
        // enrollments of the same site under a different hostname.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,12800007))', [siteId]);
        const scope = await scoped(tx, true);
        const existing = (
          await tx.query(
            `SELECT id,request_hash,created_by FROM aeo_agent_search_run WHERE ${scopeFilter}
           AND request_id=$4`,
            [...scope.key, requestId],
          )
        ).rows[0];
        if (existing) {
          if (existing.request_hash !== hash || existing.created_by !== scope.userId)
            throw new AeoError(409, 'This request ID already belongs to another search check.');
          return readRun(tx, scope, existing.id);
        }
        await requireCollection(tx, scope);
        await verified(tx, scope);
        let questions: SearchQuestion[];
        let revision: string | undefined;
        let change: SearchChange | null = null;
        if (data.kind === 'baseline') {
          questions = data.questions;
        } else {
          const baseline = await readRun(tx, scope, data.baselineId, true);
          if (
            baseline.baselineId ||
            baseline.remaining ||
            baseline.receipts.some(r => ['retrieved', 'no_results'].includes(r.state) && !r.review)
          )
            throw new AeoError(409, 'Finish reviewing the baseline before running a recheck.');
          const { evidence, page } = data.change;
          const receipt = baseline.receipts[evidence.position];
          const supported =
            'quote' in evidence
              ? receipt?.passages.some(
                  p => p.rank === evidence.rank && p.excerpt.includes(evidence.quote),
                )
              : receipt && !receipt.passages.some(p => p.canonical === page);
          if (
            !baseline.questions[evidence.position]?.sources.some(s => s.canonical === page) ||
            !receipt?.review?.some(f => f.verdict !== 'present') ||
            !supported
          )
            throw new AeoError(
              400,
              'Select an approved correction page and quote the saved baseline evidence.',
            );
          if (
            +new Date(data.change.publishedAt) <
            Math.max(
              +new Date(baseline.createdAt),
              ...baseline.receipts.map(r => (r.observedAt ? +new Date(r.observedAt) : 0)),
            )
          )
            throw new AeoError(400, 'The correction must be published after baseline collection.');
          questions = data.revised?.questions ?? baseline.questions;
          if (
            questions.length !== baseline.questions.length ||
            questions.some((q, i) => q.query !== baseline.questions[i].query)
          )
            throw new AeoError(
              400,
              'A recheck must use the baseline questions in their original order.',
            );
          if (!data.revised) {
            revision = (
              await tx.query('SELECT revision_id FROM aeo_agent_search_run WHERE id=$1', [
                baseline.id,
              ])
            ).rows[0].revision_id;
          }
          change = { ...data.change, revisionReason: data.revised?.reason };
        }
        await reserve(tx, 'site:' + siteId, 1, siteLimit);
        await reserve(tx, 'installation', questions.length, installationLimit);
        if (!revision) {
          revision = randomUUID();
          await tx.query(
            `INSERT INTO aeo_agent_search_revision(id,workspace_id,website_id,hostname,questions,created_by)
             VALUES($1,$2,$3,$4,$5,$6)`,
            [revision, ...scope.key, JSON.stringify(questions), scope.userId],
          );
        }
        const id = randomUUID();
        await tx.query(
          `INSERT INTO aeo_agent_search_run(id,workspace_id,website_id,hostname,revision_id,
             baseline_id,request_id,request_hash,change,created_by)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            id,
            ...scope.key,
            revision,
            data.kind === 'recheck' ? data.baselineId : null,
            requestId,
            hash,
            change ? JSON.stringify(change) : null,
            scope.userId,
          ],
        );
        await tx.query(
          'INSERT INTO aeo_agent_search_receipt(run_id,position) SELECT $1,generate_series(0,$2::int-1)',
          [id, questions.length],
        );
        return readRun(tx, scope, id);
      });
    },
    async step(input: unknown) {
      const { runId, position } = stepSearchInput.parse(input);
      const attempt = randomUUID();
      const prepared = await transaction(async tx => {
        const scope = await scoped(tx, true);
        const run = await readRun(tx, scope, runId);
        const receipt = run.receipts[position];
        if (!receipt) throw new AeoError(404, 'Search question not found.');
        if (receipt.state === 'interrupted') {
          await tx.query(
            `UPDATE aeo_agent_search_receipt SET state='interrupted', observed_at=clock_timestamp()
             WHERE run_id=$1 AND position=$2 AND state='sending'
             AND started_at <= clock_timestamp()-interval '45 seconds'`,
            [runId, position],
          );
          return { run: await readRun(tx, scope, runId) };
        }
        if (receipt.state !== 'pending') return { run };
        if (
          run.receipts.some(r => r.position < position && ['pending', 'sending'].includes(r.state))
        )
          throw new AeoError(409, 'Finish the previous question before continuing.');
        await requireCollection(tx, scope);
        const challengeHash = await verified(tx, scope);
        return {
          host: scope.hostname,
          key: scope.key,
          challengeHash,
          question: run.questions[position],
        };
      });
      if ('run' in prepared) return prepared.run;
      const { key, host, challengeHash, question } = prepared;

      async function guard(tx: PoolClient) {
        const scope = await scoped(tx, true);
        if (scope.key.join('/') !== key.join('/'))
          throw new AeoError(404, 'Search check not found.');
        await requireCollection(tx, scope);
        await verified(tx, scope, challengeHash);
        return scope;
      }

      // The pending receipt is reserved by the run. Atomically claim exactly
      // this slot immediately before HTTPS, after checking live TXT.
      let dispatched = false;
      let duplicate = false;
      try {
        const outcome = await collect(host, question, async () => {
          if (!(await hasProof(host, challengeHash)))
            throw new AeoError(409, 'The DNS TXT proof is missing. Restore it before continuing.');
          await transaction(async tx => {
            await guard(tx);
            const claim = await tx.query(
              `UPDATE aeo_agent_search_receipt SET state='sending',attempt_id=$3,started_at=clock_timestamp()
               WHERE run_id=$1 AND position=$2 AND state='pending' RETURNING position`,
              [runId, position, attempt],
            );
            if (!claim.rowCount) {
              duplicate = true;
              throw new AeoError(409, 'This question already has an attempt.');
            }
          });
          dispatched = true;
        }).catch(error => {
          if (duplicate) return null;
          throw error;
        });

        return await transaction(async tx => {
          const scope = await scoped(tx, true);
          if (scope.key.join('/') !== key.join('/'))
            throw new AeoError(404, 'Search check not found.');
          if (outcome && dispatched) {
            await guard(tx);
            await tx.query(
              `UPDATE aeo_agent_search_receipt SET state=$4,status=$5,passages=$6,observed_at=clock_timestamp()
               WHERE run_id=$1 AND position=$2 AND attempt_id=$3 AND state='sending'
               AND started_at > clock_timestamp()-interval '45 seconds'`,
              [
                runId,
                position,
                attempt,
                outcome.state,
                outcome.status,
                JSON.stringify(outcome.passages),
              ],
            );
          } else if (outcome) {
            // DNS or the probe deadline may fail before opening the connection.
            await guard(tx);
            await tx.query(
              `UPDATE aeo_agent_search_receipt SET state=$3,status=$4,observed_at=clock_timestamp()
               WHERE run_id=$1 AND position=$2 AND state='pending'`,
              [runId, position, outcome.state, outcome.status],
            );
          }
          return readRun(tx, scope, runId);
        });
      } catch (error) {
        // A claimed request may have reached the endpoint. Retire only that
        // attempt, discarding the response if current access changed.
        if (dispatched)
          await db
            .query(
              `UPDATE aeo_agent_search_receipt SET state='interrupted',observed_at=clock_timestamp()
           WHERE run_id=$1 AND position=$2 AND attempt_id=$3 AND state='sending'`,
              [runId, position, attempt],
            )
            .catch(() => {}); // The expired lease also handles a database outage.
        throw error;
      }
    },
    async review(input: unknown) {
      const { runId, position, facts } = searchReviewInput.parse(input);
      return transaction(async tx => {
        const scope = await scoped(tx, true);
        const run = await readRun(tx, scope, runId, true);
        const receipt = run.receipts[position];
        if (!receipt) throw new AeoError(404, 'Search question not found.');
        if (
          (
            await tx.query('SELECT 1 FROM aeo_agent_search_run WHERE baseline_id=$1 LIMIT 1', [
              runId,
            ])
          ).rowCount
        )
          throw new AeoError(409, 'A recheck already uses this baseline review.');
        validateSearchReview(run.questions[position], receipt, facts);
        await tx.query(
          `UPDATE aeo_agent_search_receipt SET review=$3,reviewed_by=$4,reviewed_at=clock_timestamp()
           WHERE run_id=$1 AND position=$2`,
          [runId, position, JSON.stringify(facts), scope.userId],
        );
        return readRun(tx, scope, runId);
      });
    },
  };
}
