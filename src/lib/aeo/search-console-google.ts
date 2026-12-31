import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AeoError } from './contracts';
import {
  earliest,
  rowsOf,
  shift,
  today,
  windowFor,
  type Surface,
  type SearchReport,
} from './search-console-data';

const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
const sites = 'https://www.googleapis.com/webmasters/v3/sites';
export const configured = () =>
  Boolean(
    process.env.AEO_GSC_CLIENT_ID &&
      process.env.AEO_GSC_CLIENT_SECRET &&
      process.env.APP_SECRET &&
      process.env.AEO_PUBLIC_URL,
  );
function config() {
  if (!configured())
    throw new AeoError(503, 'Google sign-in is unavailable. You can import a chart CSV.');
  return {
    client_id: process.env.AEO_GSC_CLIENT_ID!,
    client_secret: process.env.AEO_GSC_CLIENT_SECRET!,
    redirect_uri: new URL('/api/aeo/search-console/callback', process.env.AEO_PUBLIC_URL).href,
  };
}
export function authorizeURL(state: string, verifier: string) {
  const { client_id, redirect_uri } = config();
  const query = new URLSearchParams({
    client_id,
    redirect_uri,
    scope,
    response_type: 'code',
    state,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + query;
}
const reconnect = () =>
  new AeoError(409, 'Check Google property access and reconnect Search Console.');
async function google(url: string, options: RequestInit) {
  try {
    const response = await fetch(url, {
      ...options,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(9500),
    });
    if (response.status === 429) throw new AeoError(429, 'Google quota reached. Try again later.');
    if (
      [401, 403].includes(response.status) ||
      (response.status === 400 && url.includes('oauth2.googleapis.com'))
    )
      throw reconnect();
    if (!response.ok) throw new Error();
    return (await response.json()) as unknown;
  } catch (error) {
    if (error instanceof AeoError) throw error;
    throw new AeoError(
      502,
      'Google could not return this report. Your last saved data is unchanged.',
    );
  }
}
export async function token(
  grant: { code: string; code_verifier: string } | { refresh_token: string },
) {
  const { client_id, client_secret, redirect_uri } = config();
  const params =
    'code' in grant
      ? { grant_type: 'authorization_code', redirect_uri, ...grant }
      : { grant_type: 'refresh_token', ...grant };
  const data = await google('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id, client_secret, ...params }),
  });
  const result = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .safeParse(data);
  if (!result.success || (result.data.scope && !result.data.scope.split(' ').includes(scope)))
    throw reconnect();
  return result.data;
}
export async function propertyFor(access: string, host: string) {
  const result = z
    .object({
      siteEntry: z.array(z.object({ siteUrl: z.string(), permissionLevel: z.string() })).optional(),
    })
    .safeParse(await google(sites, { headers: { Authorization: 'Bearer ' + access } }));
  const permitted = result.success
    ? result.data.siteEntry
        ?.filter(s =>
          ['siteOwner', 'siteFullUser', 'siteRestrictedUser'].includes(s.permissionLevel),
        )
        .map(s => s.siteUrl)
    : [];
  const match = ['https://' + host + '/', 'sc-domain:' + host].find(p => permitted?.includes(p));
  if (!match)
    throw new AeoError(
      403,
      'Select a Google account with access to the exact HTTPS or domain property for ' + host + '.',
    );
  return match;
}
async function googleRows(
  access: string,
  property: string,
  host: string,
  surface: Surface,
  dimension: 'date' | 'page',
  startDate: string,
  endDate: string,
) {
  if (startDate > endDate) return [];
  const request = {
    type: surface,
    scope: 'generativeAi',
    dataState: 'final',
    dimensions: [dimension],
    startDate,
    endDate,
    rowLimit: dimension === 'page' ? 25 : 480,
    dimensionFilterGroups: [
      {
        filters: [
          {
            dimension: 'page',
            operator: 'includingRegex',
            expression: '^https://' + host.replaceAll('.', '\\.') + '/',
          },
        ],
      },
    ],
  };
  const data = await google(sites + '/' + encodeURIComponent(property) + '/searchAnalytics/query', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  return rowsOf(data, host, startDate, endDate, dimension).sort((a, b) =>
    dimension === 'date' ? a.key.localeCompare(b.key) : b.clicks - a.clicks,
  );
}

export async function collect(
  access: string,
  property: string,
  host: string,
  range: ReturnType<typeof windowFor>,
): Promise<SearchReport> {
  const { previousStart, start, end, surface } = range;
  const query = (dimension: 'date' | 'page', from: string, to: string) =>
    googleRows(access, property, host, surface, dimension, from, to);
  const [days, pages, previousPages] = await Promise.all([
    query('date', previousStart, end),
    query('page', start, end),
    query('page', previousStart, shift(start, -1)),
  ]);
  return {
    ...range,
    source: 'Google API',
    property,
    days,
    pages,
    previousPages,
    fetchedAt: new Date().toISOString(),
  };
}
function key() {
  if (!process.env.APP_SECRET) throw reconnect();
  return createHash('sha256')
    .update('aeo:gsc:v1:' + process.env.APP_SECRET)
    .digest();
}
export function seal(raw: string, binding: string[]) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(JSON.stringify(binding)));
  const payload = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  return [iv, payload, cipher.getAuthTag()].map(b => b.toString('base64url')).join('.');
}
export function openCredential(value: string, binding: string[]) {
  try {
    const [iv, payload, tag] = value.split('.').map(s => Buffer.from(s, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', key(), iv);
    decipher.setAAD(Buffer.from(JSON.stringify(binding)));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8');
  } catch {
    throw reconnect();
  }
}

export async function scheduledReport(
  access: string,
  property: string,
  host: string,
  surface: Surface,
) {
  const yesterday = shift(today(), -1);
  const start = [earliest, shift(yesterday, -479)].sort()[1];
  const history = await googleRows(access, property, host, surface, 'date', start, yesterday);
  const end = history.at(-1)?.key;
  if (!end) return null;
  const range = windowFor({ surface, end, days: 28 });
  const page = (from: string, to: string) =>
    googleRows(access, property, host, surface, 'page', from, to);
  const [pages, previousPages] = await Promise.all([
    page(range.start, end),
    page(range.previousStart, shift(range.start, -1)),
  ]);
  const daily: SearchReport = {
    ...range,
    days: history.filter(d => d.key >= range.previousStart),
    pages,
    previousPages,
    property,
    source: 'Google API',
    fetchedAt: new Date().toISOString(),
  };
  return { daily, history };
}

export async function inspectHome(access: string, property: string, host: string) {
  const data = await google('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      siteUrl: property,
      inspectionUrl: 'https://' + host + '/',
      languageCode: 'en-US',
    }),
  });
  const status = z
    .object({
      inspectionResult: z.object({
        indexStatusResult: z.object({
          verdict: z.string().max(48).optional(),
          coverageState: z.string().max(300).optional(),
          lastCrawlTime: z.string().max(64).optional(),
          indexingState: z.string().max(80).optional(),
        }),
      }),
    })
    .parse(data).inspectionResult.indexStatusResult;
  return { ...status, checkedAt: new Date().toISOString() };
}
