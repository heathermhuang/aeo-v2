import type { SearchReport } from '@/lib/aeo/search-console-data';
import {
  advise,
  months,
  type Archive,
  type Inspection,
  type Schedule,
} from '@/lib/aeo/gsc-insights';
import s from './AeoApp.module.css';

export function Guidance({ report }: { report: SearchReport }) {
  const actions = advise(report);
  if (!actions.length) return null;
  return (
    <div className={s.gscGuidance}>
      <h3>What to check next</h3>
      {actions.map(a => (
        <div key={a.title}>
          <strong>{a.title}</strong>
          <p>{a.detail}</p>
        </div>
      ))}
    </div>
  );
}

export function History({ record }: { record?: Archive }) {
  if (!record?.history.length) return null;
  const rows = months(record.history);
  const max = Math.max(1, ...rows.map(r => r.impressions));
  return (
    <details>
      <summary>Google history · {record.history.length} reported days</summary>
      <p>
        Monthly totals from the Google API, excluding CSV uploads. Incomplete months cover only the
        days listed.
      </p>
      <div className={s.tableWrap}>
        <table>
          <thead>
            <tr>
              <th>Month</th>
              <th>Days</th>
              <th>Impressions</th>
              <th>Clicks</th>
              <th>CTR</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key}>
                <td>
                  {r.key}
                  <span className={s.gscBar} style={{ width: (100 * r.impressions) / max + '%' }} />
                </td>
                <td>
                  {r.reported}/{r.length}
                </td>
                <td>{r.impressions.toLocaleString()}</td>
                <td>{r.clicks.toLocaleString()}</td>
                <td>{r.impressions ? ((r.clicks * 100) / r.impressions).toFixed(2) + '%' : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

const syncMessages: Record<string, string> = {
  running: 'Sync in progress.',
  partial: 'Google returned only some results. Previous data is retained where no rows arrived.',
  reconnect: 'Daily sync needs a new connection. Reconnect Google and enable daily sync again.',
  quota: 'Google quota reached. The next scheduled run will retry.',
  unavailable: 'Refresh failed. Last saved results are unchanged. The next run will retry.',
  interrupted: 'The previous run was interrupted. Check the last successful date below.',
};
export function DailyControls({
  schedule,
  inspection,
  busy,
  canEnable,
  canPause,
  onChange,
}: {
  schedule?: Schedule;
  inspection?: Inspection;
  busy: boolean;
  canEnable: boolean;
  canPause: boolean;
  onChange: (enabled: boolean) => void;
}) {
  if (!schedule && !canEnable && !inspection) return null;
  return (
    <div className={s.gscDaily}>
      <div>
        <strong>Daily sync · {schedule ? 'On' : 'Off'}</strong>
        {schedule?.status && <p role="status">{syncMessages[schedule.status]}</p>}
        {schedule?.successfulAt && (
          <p>Last sync {new Date(schedule.successfulAt).toLocaleString()}</p>
        )}
        {(schedule || canEnable) && (
          <p>
            At 06:15 UTC each day, AEO reads all three search types and Google’s stored homepage
            indexing status. Your team can view and export up to 480 reported days. Manual reports
            stay separate.
          </p>
        )}
      </div>
      {(schedule ? canPause : canEnable) && (
        <button disabled={busy} className={s.secondary} onClick={() => onChange(!schedule)}>
          {schedule ? 'Pause daily sync' : 'Enable daily sync'}
        </button>
      )}
      {inspection && (
        <div>
          <strong>Homepage in Google’s index</strong>
          <p>
            {inspection.coverageState || 'Google did not specify a status.'}{' '}
            {inspection.lastCrawlTime
              ? 'Last crawled ' + new Date(inspection.lastCrawlTime).toLocaleDateString() + '. '
              : ''}
            Checked {new Date(inspection.checkedAt).toLocaleString()}.
          </p>
          {inspection.verdict !== 'PASS' && (
            <p>
              Compare this stored result with a live URL inspection. It can reflect an older version
              of your page.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
