import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AeoError } from './contracts';
import { db, transaction } from './db';
import { surfaces, type Metric, type SearchReport } from './search-console-data';
import * as google from './search-console-google';

const where = 'workspace_id=$1 AND website_id=$2 AND hostname=$3';
export async function saveArchive(
  tx: PoolClient,
  key: string[],
  report: SearchReport,
  days: Metric[],
  scheduled = false,
) {
  const current = (
    await tx.query(
      'SELECT history,daily FROM aeo_gsc_archive WHERE ' + where + ' AND surface=$4 FOR UPDATE',
      [...key, report.surface],
    )
  ).rows[0];
  if (scheduled && current?.daily?.end > report.end)
    throw new AeoError(502, 'Google returned an older report.');
  const series = new Map<string, Metric>();
  for (const row of [...(current?.history ?? []), ...days]) series.set(row.key, row);
  const history = Array.from(series.values())
    .sort((a, b) => a.key.localeCompare(b.key))
    .slice(-480);
  await tx.query(
    `INSERT INTO aeo_gsc_archive(workspace_id,website_id,hostname,surface,daily,history) VALUES($1,$2,$3,$4,$5,$6)
 ON CONFLICT(workspace_id,website_id,hostname,surface) DO UPDATE SET daily=COALESCE(excluded.daily,aeo_gsc_archive.daily),history=excluded.history`,
    [...key, report.surface, scheduled ? report : null, JSON.stringify(history)],
  );
}

// Each run needs a live, site-specific delegated session and its original editor.
// No browser cookies or session tokens are stored by the scheduler.
async function authority(tx: PoolClient, id: string) {
  const row = (
    await tx.query(
      `SELECT s.*,c.property,c.credential,c.editor_id,c.revision,u.password
 FROM aeo_gsc_schedule s JOIN aeo_gsc_connection c USING(workspace_id,website_id,hostname)
 JOIN team_user m ON m.team_user_id=c.editor_id AND m.team_id=s.workspace_id
 JOIN "user" u ON u.user_id=m.user_id JOIN aeo_identity i ON i.user_id=u.user_id AND i.email=u.username
 JOIN team t ON t.team_id=s.workspace_id JOIN website w ON w.website_id=s.website_id AND w.team_id=s.workspace_id AND w.domain=s.hostname
 WHERE s.session_id=$1 AND m.role IN ('team-owner','team-manager')
 AND w.deleted_at IS NULL AND t.deleted_at IS NULL AND u.deleted_at IS NULL
 FOR UPDATE OF s,c FOR SHARE OF m,u,i,t,w`,
      [id],
    )
  ).rows[0];
  if (!row || row.password_hash !== createHash('sha256').update(row.password).digest('hex'))
    return null;
  return {
    key: [row.workspace_id, row.website_id, row.hostname] as string[],
    host: row.hostname as string,
    property: row.property as string,
    editor: row.editor_id as string,
    credential: row.credential as string,
    revision: row.revision as string,
    lease: row.lease as string,
  };
}
export async function runDaily(id: string, provider = google) {
  const lease = randomUUID();
  const job = await transaction(async tx => {
    const ctx = await authority(tx, id);
    if (!ctx) {
      await tx.query(
        "UPDATE aeo_gsc_schedule SET error_kind='reconnect',lease=NULL WHERE session_id=$1",
        [id],
      );
      return null;
    }
    const claimed = await tx.query(
      `UPDATE aeo_gsc_schedule SET attempted_at=clock_timestamp(),lease=$2,error_kind=NULL
   WHERE session_id=$1 AND (attempted_at IS NULL OR attempted_at<date_trunc('day',now()))
   AND error_kind IS DISTINCT FROM 'reconnect'`,
      [id, lease],
    );
    return claimed.rowCount ? ctx : null;
  });
  if (!job) return 'skipped';
  const binding = [...job.key, job.editor, job.property];
  const valid = async (tx: PoolClient) => {
    const current = await authority(tx, id);
    if (!current || current.lease !== lease || current.revision !== job.revision)
      throw new AeoError(409, 'Sync authority changed.');
  };
  try {
    const grant = await provider.token({
      refresh_token: google.openCredential(job.credential, binding),
    });
    const reports = [];
    for (const surface of surfaces.options) {
      await transaction(valid);
      const result = await provider.scheduledReport(
        grant.access_token,
        job.property,
        job.host,
        surface,
      );
      if (result) reports.push(result);
    }
    await transaction(valid);
    const inspection = await provider
      .inspectHome(grant.access_token, job.property, job.host)
      .catch(() => null);
    await transaction(async tx => {
      await valid(tx);
      for (const report of reports)
        await saveArchive(tx, job.key, report.daily, report.history, true);
      if (inspection)
        await tx.query(
          `INSERT INTO aeo_gsc_archive(workspace_id,website_id,hostname,surface,inspection) VALUES($1,$2,$3,'web',$4)
      ON CONFLICT(workspace_id,website_id,hostname,surface) DO UPDATE SET inspection=excluded.inspection`,
          [...job.key, inspection],
        );
      if (grant.refresh_token)
        await tx.query('UPDATE aeo_gsc_connection SET credential=$4,revision=$5 WHERE ' + where, [
          ...job.key,
          google.seal(grant.refresh_token, binding),
          randomUUID(),
        ]);
      await tx.query(
        `UPDATE aeo_gsc_schedule SET lease=NULL,successful_at=clock_timestamp(),error_kind=$2 WHERE session_id=$1`,
        [id, reports.length < 3 || !inspection ? 'partial' : null],
      );
    });
    return reports.length < 3 || !inspection ? 'partial' : 'complete';
  } catch (e) {
    const kind =
      e instanceof AeoError && e.status === 429
        ? 'quota'
        : e instanceof AeoError && e.status === 409 && e.message.includes('reconnect')
          ? 'reconnect'
          : 'unavailable';
    const result = await db.query(
      'UPDATE aeo_gsc_schedule SET lease=NULL,error_kind=$3 WHERE session_id=$1 AND lease=$2',
      [id, lease, kind],
    );
    return result.rowCount ? kind : 'skipped';
  }
}
export async function dueSessions() {
  return (
    await db.query(`SELECT session_id FROM aeo_gsc_schedule WHERE error_kind IS DISTINCT FROM 'reconnect'
 AND (attempted_at IS NULL OR attempted_at<date_trunc('day',now())) ORDER BY attempted_at NULLS FIRST`)
  ).rows.map(r => r.session_id as string);
}
