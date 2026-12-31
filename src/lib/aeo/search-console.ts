import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { principal, tokenFrom, digest, rateLimit, site } from './auth';
import { transaction } from './db';
import { AeoError } from './contracts';
import { period, windowFor, parseChart, type SearchReport } from './search-console-data';
import * as google from './search-console-google';

const filter = 'workspace_id=$1 AND website_id=$2 AND hostname=$3';
const stale = () => new AeoError(409, 'The connection changed. Reload this site and try again.');
async function scoped(tx: PoolClient, request: Request, id: string, write = true) {
  const user = await principal(request, tx, true);
  const web = await site(user.id, id, write, tx, true);
  const key: string[] = [web.workspaceId, id, web.domain];
  if (write) await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1239))', [id]);
  const editor = (
    await tx.query('SELECT team_user_id FROM team_user WHERE team_id=$1 AND user_id=$2', [
      key[0],
      user.id,
    ])
  ).rows[0].team_user_id as string;
  return { key, editor, host: key[2], session: digest(tokenFrom(request)) };
}
type Context = Awaited<ReturnType<typeof scoped>>;
const same = (a: Context, b: Context) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw stale();
};
export async function reportsFor(
  website: { id: string; workspaceId: string; domain: string },
  tx: Pick<PoolClient, 'query'>,
) {
  const result = await tx.query(
    'SELECT report FROM aeo_gsc_report WHERE ' + filter + ' ORDER BY surface',
    [website.workspaceId, website.id, website.domain],
  );
  return result.rows.map(r => r.report as SearchReport);
}
async function save(tx: PoolClient, ctx: Context, report: SearchReport) {
  await tx.query(
    `INSERT INTO aeo_gsc_report(workspace_id,website_id,hostname,surface,report)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,website_id,hostname,surface)
    DO UPDATE SET report=EXCLUDED.report`,
    [...ctx.key, report.surface, report],
  );
}
const finishInput = z
  .object({ state: z.string().regex(/^[\w-]{43}$/), code: z.string().min(1).max(4096) })
  .strict();
export async function finishGoogle(request: Request, input: unknown) {
  const { state, code } = finishInput.parse(input);
  const { ctx, verifier, id } = await transaction(async tx => {
    const pending = (
      await tx.query(
        `SELECT * FROM aeo_gsc_pending WHERE state_hash=$1 AND session_hash=$2 AND expires_at>clock_timestamp() AND verifier<>''`,
        [digest(state), digest(tokenFrom(request))],
      )
    ).rows[0];
    if (!pending)
      throw new AeoError(409, 'This link expired. Connect again from the original browser.');
    const id: string = pending.website_id,
      ctx = await scoped(tx, request, id);
    if (ctx.key[0] !== pending.workspace_id || ctx.host !== pending.hostname) throw stale();
    const claimed = await tx.query(
      "UPDATE aeo_gsc_pending SET verifier='' WHERE state_hash=$1 AND verifier<>''",
      [digest(state)],
    );
    if (!claimed.rowCount) throw stale();
    return { ctx, verifier: pending.verifier as string, id };
  });
  const grant = await google.token({ code, code_verifier: verifier });
  if (!grant.refresh_token)
    throw new AeoError(409, 'Google did not grant offline access. Reconnect to continue.');
  const property = await google.propertyFor(grant.access_token, ctx.host);
  const credential = google.seal(grant.refresh_token, [...ctx.key, ctx.editor, property]);
  return transaction(async tx => {
    same(ctx, await scoped(tx, request, id));
    const pending = await tx.query(
      "DELETE FROM aeo_gsc_pending WHERE state_hash=$1 AND expires_at>clock_timestamp() AND verifier=''",
      [digest(state)],
    );
    if (!pending.rowCount) throw stale();
    await tx.query(
      `INSERT INTO aeo_gsc_connection(workspace_id,website_id,hostname,editor_id,property,credential,revision) VALUES($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT(workspace_id,website_id,hostname) DO UPDATE SET editor_id=EXCLUDED.editor_id,property=EXCLUDED.property,credential=EXCLUDED.credential,revision=EXCLUDED.revision`,
      [...ctx.key, ctx.editor, property, credential, randomUUID()],
    );
    return { workspaceId: ctx.key[0], siteId: id };
  });
}
export async function searchConsole(request: Request, id: string, input?: unknown) {
  if (input === undefined)
    return transaction(async tx => {
      const ctx = await scoped(tx, request, id, false);
      const row = (
        await tx.query(
          'SELECT property,editor_id=$4 AS mine FROM aeo_gsc_connection WHERE ' + filter,
          [...ctx.key, ctx.editor],
        )
      ).rows[0];
      return {
        configured: google.configured(),
        property: row?.property ?? null,
        mine: row?.mine ?? false,
        reports: await reportsFor({ workspaceId: ctx.key[0], id, domain: ctx.host }, tx),
      };
    });
  const action = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('connect') }).strict(),
      z.object({ action: z.literal('disconnect') }).strict(),
      period.extend({ action: z.literal('sync') }),
      period.extend({
        action: z.literal('import'),
        csv: z.string().max(50000),
        host: z.string(),
        confirmed: z.literal(true),
      }),
    ])
    .parse(input);
  if (action.action === 'connect')
    return transaction(async tx => {
      const ctx = await scoped(tx, request, id);
      const state = randomBytes(32).toString('base64url'),
        verifier = randomBytes(32).toString('base64url');
      await tx.query(`DELETE FROM aeo_gsc_pending WHERE expires_at<=now() OR website_id=$1`, [id]);
      await tx.query(
        `INSERT INTO aeo_gsc_pending(workspace_id,website_id,hostname,state_hash,session_hash,verifier,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')`,
        [...ctx.key, digest(state), ctx.session, verifier],
      );
      return { url: google.authorizeURL(state, verifier) };
    });
  if (action.action === 'disconnect')
    return transaction(async tx => {
      const ctx = await scoped(tx, request, id);
      await tx.query('DELETE FROM aeo_gsc_pending WHERE ' + filter, ctx.key);
      await tx.query('DELETE FROM aeo_gsc_connection WHERE ' + filter, ctx.key);
      await tx.query('DELETE FROM aeo_gsc_report WHERE ' + filter, ctx.key);
      return { ok: true };
    });
  const range = windowFor(action);
  if (action.action === 'import')
    return transaction(async tx => {
      const ctx = await scoped(tx, request, id);
      if (ctx.host !== action.host) throw stale();
      const report = parseChart(action.csv, ctx.host, range);
      await save(tx, ctx, report);
      return { report };
    });
  const { ctx, row } = await transaction(async tx => {
    const ctx = await scoped(tx, request, id);
    const row = (
      await tx.query(
        'SELECT credential,property,revision FROM aeo_gsc_connection WHERE ' +
          filter +
          ' AND editor_id=$4',
        [...ctx.key, ctx.editor],
      )
    ).rows[0];
    if (!row) throw new AeoError(403, 'Connect your Google account before refreshing.');
    return { ctx, row };
  });
  await rateLimit('gsc:' + id, 12, 900);
  const binding = [...ctx.key, ctx.editor, row.property];
  const grant = await google.token({
    refresh_token: google.openCredential(row.credential, binding),
  });
  const report = await google.collect(grant.access_token, row.property, ctx.host, range);
  return transaction(async tx => {
    same(ctx, await scoped(tx, request, id));
    const updated = await tx.query(
      'UPDATE aeo_gsc_connection SET revision=$5,credential=$6 WHERE ' +
        filter +
        ' AND revision=$4',
      [
        ...ctx.key,
        row.revision,
        randomUUID(),
        grant.refresh_token ? google.seal(grant.refresh_token, binding) : row.credential,
      ],
    );
    if (!updated.rowCount) throw stale();
    await save(tx, ctx, report);
    return { report };
  });
}
