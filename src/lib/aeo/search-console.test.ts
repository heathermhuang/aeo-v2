// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { advise, months } from './gsc-insights';
import { shift, parseChart, rowsOf, windowFor } from './search-console-data';
import {
  inspectHome,
  scheduledReport,
  authorizeURL,
  collect,
  propertyFor,
  openCredential,
  seal,
  token,
} from './search-console-google';
const range = windowFor({ surface: 'web', end: '2026-08-31', days: 7 });
const host = 'aeo.io';
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('keeps uploaded zeroes and gaps distinct and rejects ambiguous data', () => {
  const csv = 'Date,Clicks,Impressions,CTR\r\n2026-08-30,0,12,0%';
  const r = parseChart(csv, host, range);
  expect(r.days).toEqual([{ key: '2026-08-30', clicks: 0, impressions: 12 }]);
  expect(r.source).toBe('CSV upload');
  for (const invalid of [
    csv.replace(',0,', ',,'),
    csv.replace('08-30', '06-30'),
    csv + '\n2026-08-30,3,4,75%',
    csv.replace('CTR', 'Position'),
  ])
    expect(() => parseChart(invalid, host, range)).toThrow();
  expect(windowFor({ surface: 'discover', end: '2026-05-20', days: 7 }).periodDays).toBe(7);
  expect(windowFor({ surface: 'discover', end: '2026-05-20', days: 28 }).previousStart).toBe(
    '2026-05-18',
  );
  expect(
    rowsOf({ responseAggregationType: 'byPage' }, host, range.start, range.end, 'date'),
  ).toEqual([]);
  expect(() => rowsOf({ error: {} }, host, range.start, range.end, 'date')).toThrow();
});
it('requests only read-only access with PKCE, binds encrypted credentials and sanitizes failures', async () => {
  vi.stubEnv('APP_SECRET', 'isolated-test')
    .stubEnv('AEO_GSC_CLIENT_SECRET', 'example')
    .stubEnv('AEO_GSC_CLIENT_ID', 'fixture')
    .stubEnv('AEO_PUBLIC_URL', 'https://aeo.io');
  const url = new URL(authorizeURL('sample', 'verifier'));
  expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/webmasters.readonly');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.has('client_secret')).toBe(false);
  const value = seal('private', ['one']);
  expect(openCredential(value, ['one'])).toBe('private');
  expect(() => openCredential(value, ['two'])).toThrow();
  vi.stubGlobal('fetch', async () => Response.json({ error: 'private' }, { status: 400 }));
  await expect(token({ refresh_token: 'private' })).rejects.toThrow(/reconnect/);
});
it('requires an exact, accessible property', async () => {
  const sites = [
    { permissionLevel: 'siteOwner', siteUrl: 'sc-domain:other.com' },
    { permissionLevel: 'siteUnverifiedUser', siteUrl: 'sc-domain:aeo.io' },
  ];
  vi.stubGlobal('fetch', async () => Response.json({ siteEntry: sites }));
  await expect(propertyFor('fixture', host)).rejects.toThrow(/access/);
  sites.push({ permissionLevel: 'siteFullUser', siteUrl: 'https://aeo.io/' });
  expect(await propertyFor('fixture', host)).toBe('https://aeo.io/');
});
it.each(['web', 'discover', 'webMultimodal'] as const)(
  'isolates %s, dates, and pages without storing URL parameters',
  async surface => {
    const requests: any[] = [];
    vi.stubGlobal('fetch', async (url, opts) => {
      const body = JSON.parse(opts.body);
      requests.push(body);
      const key = body.dimensions[0] === 'page' ? 'https://aeo.io/hello?private=old' : range.end;
      return Response.json({ rows: [{ keys: [key], clicks: 0, impressions: 20 }] });
    });
    const result = await collect('test', 'sc-domain:aeo.io', host, { ...range, surface });
    expect(result.pages[0].key).toEqual('/hello (parameters hidden)');
    expect(requests).toHaveLength(3);
    for (const r of requests) {
      expect(r).toMatchObject({ scope: 'generativeAi', dataState: 'final', type: surface });
      const regex = new RegExp(r.dimensionFilterGroups[0].filters[0].expression);
      expect(regex.test('https://aeo.io/hello')).toBe(true);
      expect(regex.test('https://aeoXio/hello')).toBe(false);
    }
    expect(requests[2].endDate).toEqual('2026-08-24');
    vi.stubGlobal('fetch', async () => Response.json({}, { status: 429 }));
    await expect(collect('test', 'sc-domain:aeo.io', host, { ...range, surface })).rejects.toThrow(
      /quota/,
    );
  },
);

it('backfills daily history up to the last reported date and excludes future gaps', async () => {
  const calls: any[] = [];
  vi.stubGlobal('fetch', async (url, opts) => {
    const query = JSON.parse(opts.body);
    calls.push(query);
    if (query.inspectionUrl)
      return Response.json({
        inspectionResult: {
          indexStatusResult: { verdict: 'PASS', coverageState: 'Indexed', extra: 'removed' },
        },
      });
    return Response.json({
      rows:
        query.dimensions[0] === 'date'
          ? Array.from({ length: 80 }, (_, i) => ({
              keys: [shift(query.endDate, i - 81)],
              clicks: 0,
              impressions: 4,
            }))
          : [],
    });
  });
  const result = await scheduledReport('fixture', 'sc-domain:aeo.io', host, 'web');
  expect(result.history).toHaveLength(80);
  expect(result.daily.days).toHaveLength(56);
  expect(result.daily.end).toBe(shift(calls[0].endDate, -2));
  expect(calls[1].endDate).toBe(result.daily.end);
  const inspection = await inspectHome('fixture', 'sc-domain:aeo.io', host);
  expect(inspection.verdict).toBe('PASS');
  expect(inspection).not.toHaveProperty('extra');
  expect(calls[3].inspectionUrl).toBe('https://aeo.io/');
});
it('compares only complete windows, separates low volume, and groups calendar totals', () => {
  const days = Array.from({ length: 14 }, (_, i) => ({
    key: shift(range.previousStart, i),
    clicks: i < 7 ? 4 : 0,
    impressions: i < 7 ? 40 : 20,
  }));
  const r = {
    ...range,
    days,
    pages: [],
    previousPages: [],
    source: 'Google API' as const,
    property: host,
    fetchedAt: new Date().toISOString(),
  };
  expect(advise(r).map(a => a.title)).toEqual([
    'Impressions fell from 280 to 140',
    'Review click-through',
  ]);
  expect(advise({ ...r, days: days.slice(1) })[0].title).toContain('complete');
  expect(advise({ ...r, days: days.map(d => ({ ...d, impressions: 3, clicks: 0 })) })).toHaveLength(
    1,
  );
  expect(months(days)).toEqual([
    { key: '2026-08', clicks: 28, impressions: 420, reported: 14, length: 31 },
  ]);
});
