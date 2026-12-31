'use client';
import { useEffect, useState } from 'react';
import type { Metric, SearchReport, Surface } from '@/lib/aeo/search-console-data';
import s from './AeoApp.module.css';
import type { Archive, Schedule } from '@/lib/aeo/gsc-insights';
import { DailyControls, History, Guidance } from './SearchHistory';

const labels = { web: 'Web · text', webMultimodal: 'Web · multimodal', discover: 'Discover' };
type State = {
  configured: boolean;
  property: string | null;
  mine: boolean;
  reports: SearchReport[];
  archive: Archive[];
  schedule?: Schedule;
};
function shift(date: string, n: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
const count = (n: number) => n.toLocaleString();
function ctr(row: Pick<Metric, 'clicks' | 'impressions'>) {
  return row.impressions ? ((row.clicks * 100) / row.impressions).toFixed(2) + '%' : '—';
}
function total(rows: Metric[]) {
  return rows.length
    ? rows.reduce(
        (a, b) => ({ clicks: a.clicks + b.clicks, impressions: a.impressions + b.impressions }),
        { clicks: 0, impressions: 0 },
      )
    : null;
}
function Results({ report: r }: { report: SearchReport }) {
  const current = r.days.filter(d => d.key >= r.start),
    before = r.days.filter(d => d.key < r.start);
  const now = total(current),
    prior = total(before);
  const span = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const length = span(r.start, r.end) + 1,
    previous = span(r.previousStart, r.start);
  const complete = length === current.length && previous === length && previous === before.length;
  const max = Math.max(1, ...r.days.map(d => d.clicks));
  const dates = Array.from({ length: length + previous }, (_, i) => shift(r.previousStart, i));
  return (
    <>
      <p>
        <strong>
          {labels[r.surface]} · {r.source}
        </strong>{' '}
        · {r.property}
        <br />
        {r.start} – {r.end} (Pacific) · Saved {new Date(r.fetchedAt).toLocaleString()}
      </p>
      {!now && (
        <p role="status">No daily rows for this period. Clicks and impressions are unknown.</p>
      )}
      {now && (
        <div className={s.metrics}>
          {[
            ['Impressions', count(now.impressions), prior && count(prior.impressions)],
            ['Clicks', count(now.clicks), prior && count(prior.clicks)],
            ['CTR', ctr(now), prior && ctr(prior)],
          ].map(([title, n, prev]) => (
            <div key={title} className={s.metric}>
              <span>{title}</span>
              <strong>{n}</strong>
              <small>{complete ? 'Prior ' + prev : 'Reported days'}</small>
            </div>
          ))}
        </div>
      )}
      <p>
        {current.length} of {length} days reported.
        {previous > 0 &&
          ' Previous period ' +
            r.previousStart +
            ' – ' +
            shift(r.start, -1) +
            ' · ' +
            before.length +
            ' of ' +
            previous +
            ' days.'}{' '}
        {!complete && 'Missing days are unknown. Compare only complete periods.'}
      </p>
      {r.days.length > 0 && (
        <>
          <div>
            <small>Daily clicks · gray for previous period, green for current</small>
            <div className={s.gscTrend} aria-hidden="true">
              {dates.map(key => {
                const day = r.days.find(d => d.key === key);
                return (
                  <span
                    key={key}
                    title={key + ' · ' + (day ? count(day.clicks) + ' clicks' : 'No data')}
                    style={{
                      height: day ? Math.max(2, (day.clicks / max) * 100) + '%' : '0',
                      background: key < r.start ? 'var(--muted)' : 'var(--accent)',
                    }}
                  />
                );
              })}
            </div>
          </div>
          <details>
            <summary>Daily results</summary>
            <div className={s.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Date (Pacific)</th>
                    <th>Clicks</th>
                    <th>Impressions</th>
                    <th>CTR</th>
                  </tr>
                </thead>
                <tbody>
                  {dates
                    .slice()
                    .reverse()
                    .map(key => {
                      const d = r.days.find(day => day.key === key);
                      return (
                        <tr key={key}>
                          <td>{key}</td>
                          <td>{d ? count(d.clicks) : '—'}</td>
                          <td>{d ? count(d.impressions) : '—'}</td>
                          <td>{d ? ctr(d) : '—'}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      {r.pages !== null &&
        (r.pages.length ? (
          <div>
            <h3>Top pages by clicks</h3>
            <p>
              Up to 25 pages per period. Query strings are hidden. Prior clicks appear only for
              unambiguous matches in complete periods.
            </p>
            <div className={s.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Page</th>
                    <th>Clicks</th>
                    <th>Prior clicks</th>
                    <th>Impressions</th>
                    <th>CTR</th>
                  </tr>
                </thead>
                <tbody>
                  {r.pages.map((page, i) => {
                    const matches = r.previousPages?.filter(p => p.key === page.key) || [];
                    const comparable =
                      complete &&
                      !page.key.endsWith(' (parameters hidden)') &&
                      matches.length === 1 &&
                      r.pages.filter(p => p.key === page.key).length === 1;
                    return (
                      <tr key={i}>
                        <td>{page.key}</td>
                        <td>{count(page.clicks)}</td>
                        <td>{comparable ? count(matches[0].clicks) : '—'}</td>
                        <td>{count(page.impressions)}</td>
                        <td>{ctr(page)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p>No page rows returned.</p>
        ))}
    </>
  );
}
export default function SearchConsole({
  siteId,
  host,
  readOnly,
  api,
}: {
  siteId: string;
  host: string;
  readOnly: boolean;
  api: (path: string, options?: RequestInit) => Promise<any>;
}) {
  const [state, setState] = useState<State>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const [manual, setManual] = useState(false);
  const [surface, setSurface] = useState<Surface>('web'),
    [days, setDays] = useState(28);
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(
    new Date(),
  );
  const [end, setEnd] = useState(() => shift(today, -3));
  const path = 'sites/' + siteId + '/search-console';
  function selectReport(type: Surface, data: State, manualOnly = false) {
    setSurface(type);
    const selected = data.reports.find(r => r.surface === type);
    const daily = data.archive.find(r => r.surface === type)?.daily;
    const showManual = !!selected && (manualOnly || !daily);
    setManual(showManual);
    const report = showManual ? selected : daily;
    if (!report) return;
    // Older snapshots only recorded boundaries. A clipped first week can be ambiguous.
    setDays(report.periodDays ?? (shift(report.end, -6) === report.start ? 7 : 28));
    setEnd(report.end);
  }
  useEffect(() => {
    let active = true;
    api(path)
      .then(data => {
        if (active) {
          setState(data);
          const reports: SearchReport[] = data.reports;
          selectReport(
            reports.some(r => r.surface === 'web') ? 'web' : (reports[0]?.surface ?? 'web'),
            data,
          );
        }
      })
      .catch(e => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [path, api]);
  const selected = state?.reports.find(r => r.surface === surface);
  const record = state?.archive.find(r => r.surface === surface);
  const saved = manual ? selected : (record?.daily ?? selected);
  const index = state?.archive.find(r => r.surface === 'web')?.inspection;
  async function act(action: string, file?: File, enabled?: boolean) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (file && file.size > 50000) throw Error('Choose a daily chart CSV under 50 KB.');
      const data = await api(path, {
        method: 'POST',
        body: JSON.stringify({
          action,
          enabled,
          ...(['sync', 'import'].includes(action) ? { surface, end, days } : {}),
          ...(file ? { host, csv: await file.text(), confirmed: true } : {}),
        }),
      });
      if (action === 'connect') {
        window.location.assign(data.url);
        return;
      }
      const next = await api(path);
      setState(next);
      if (action === 'schedule') {
        setMessage(
          enabled
            ? 'Daily sync enabled. The next scheduled run will collect your reports.'
            : 'Daily sync paused. Saved history is still available.',
        );
        return;
      }
      setManual(action !== 'disconnect');
      setMessage(
        action === 'disconnect'
          ? 'Cleared the connection and saved reports.'
          : 'Saved the report for ' + labels[surface] + '.',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={s.setup + ' ' + s.gsc} aria-label="Google Search Console">
      <div className={s.sectionHeading}>
        <h2>Google Search Console</h2>
        <span>{state?.property || host}</span>
      </div>
      <p>
        See clicks and impressions from Google’s AI features. A click can lead to a visit. Only your
        website tracking can confirm visits and conversions.{' '}
        <a href="/privacy#google" target="_blank" rel="noreferrer">
          How AEO uses Google data
        </a>
      </p>
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {!state && !error && <p role="status">Loading Search Console…</p>}
      {state && (
        <>
          {!readOnly && state.configured && !state.mine && (
            <div>
              <p>
                Google allows read-only access to your verified sites. AEO matches {host} and saves
                reports for your team to view and export. Connecting replaces this site’s previous
                connection. Only you can refresh it.
              </p>
              <button className={s.primary} disabled={busy} onClick={() => act('connect')}>
                Connect Google
              </button>
            </div>
          )}
          {!readOnly && !state.configured && (
            <p>Google sign-in is unavailable. Import a Search Console chart below.</p>
          )}
          <DailyControls
            schedule={state.schedule}
            inspection={index}
            busy={busy}
            canEnable={!readOnly && state.mine && state.configured}
            canPause={!readOnly}
            onChange={enabled => act('schedule', undefined, enabled)}
          />
          <div className={s.gscForm}>
            <label>
              Search type
              <select
                value={surface}
                disabled={busy}
                onChange={e => {
                  selectReport(e.target.value as Surface, state);
                  setMessage('');
                  setError('');
                }}
              >
                {Object.entries(labels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                    {state.reports.some(r => r.surface === id) ||
                    state.archive.some(r => r.surface === id && r.daily)
                      ? ' · saved'
                      : ''}
                  </option>
                ))}
              </select>
            </label>
            {!readOnly && (
              <>
                <label>
                  Period
                  <select
                    disabled={busy}
                    value={days}
                    onChange={e => setDays(Number(e.target.value))}
                  >
                    <option value={7}>7 days</option>
                    <option value={28}>28 days</option>
                  </select>
                </label>
                <label>
                  End date (Pacific)
                  <input
                    type="date"
                    disabled={busy}
                    min="2026-05-18"
                    max={today}
                    value={end}
                    onChange={e => setEnd(e.target.value)}
                  />
                </label>
                {state.mine && state.configured && (
                  <button className={s.primary} disabled={busy || !end} onClick={() => act('sync')}>
                    {busy ? 'Working…' : 'Refresh from Google'}
                  </button>
                )}
              </>
            )}
          </div>
          {!readOnly && (
            <small>
              Each refresh or upload replaces this search type’s manual report. Google API results
              use finalized data for https://{host}/ from May 18, 2026 onward.
            </small>
          )}
          {message && <p role="status">{message}</p>}
          {record?.daily && selected && (
            <div className={s.gscForm}>
              <button
                className={s.secondary}
                aria-pressed={!manual}
                disabled={busy}
                onClick={() => {
                  setMessage('');
                  selectReport(surface, state);
                }}
              >
                Daily report
              </button>
              <button
                className={s.secondary}
                aria-pressed={manual}
                disabled={busy}
                onClick={() => {
                  setMessage('');
                  selectReport(surface, state, true);
                }}
              >
                Manual report
              </button>
            </div>
          )}
          {saved ? (
            <>
              <Results report={saved} />
              <Guidance report={saved} />
            </>
          ) : (
            <p>No report saved for {labels[surface]}.</p>
          )}
          <History record={record} />
          {!readOnly && (
            <details>
              <summary>Import a daily chart CSV</summary>
              <p>
                In Search Console, export the English generative AI performance chart for {host}.
                Choose the daily CSV with Date, Clicks and Impressions. Include dates from{' '}
                {end && end >= '2026-05-18'
                  ? [shift(end, 1 - 2 * days), '2026-05-18'].sort().at(-1)
                  : 'the prior period'}{' '}
                through {end}. AEO labels this as an upload and cannot verify its source.
              </p>
              <form
                key={surface + days + end}
                onSubmit={e => {
                  e.preventDefault();
                  const file = new FormData(e.currentTarget).get('chart');
                  if (file instanceof File) void act('import', file);
                }}
              >
                <label>
                  Daily CSV
                  <input type="file" name="chart" accept=".csv,text/csv" required />
                </label>
                <label className={s.gscConfirm}>
                  <input type="checkbox" required />I confirm this is {labels[surface]} AI data for{' '}
                  {host}.
                </label>
                <button className={s.secondary} disabled={busy || !end}>
                  Save CSV report
                </button>
              </form>
            </details>
          )}
          {!readOnly && (state.property || state.reports.length > 0) && (
            <details>
              <summary>Manage Search Console data</summary>
              <p>
                Disconnecting removes this site’s stored Google credential and all saved Search
                Console reports and history for everyone on this team. Reconnecting pauses daily
                sync. You can also revoke Google access in{' '}
                <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">
                  your Google account
                </a>
                .
              </p>
              {state.mine && state.configured && (
                <button className={s.secondary} disabled={busy} onClick={() => act('connect')}>
                  Reconnect Google
                </button>
              )}
              <button
                className={s.textButton}
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      'Disconnect Google and remove all Search Console reports for ' + host + '?',
                    )
                  )
                    void act('disconnect');
                }}
              >
                Disconnect and clear reports
              </button>
            </details>
          )}
        </>
      )}
    </section>
  );
}
