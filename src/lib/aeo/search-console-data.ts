import { z } from 'zod';
import { AeoError } from './contracts';

export const surfaces = z.enum(['web', 'webMultimodal', 'discover']);
export type Surface = z.infer<typeof surfaces>;
export type Metric = { key: string; clicks: number; impressions: number };
export type SearchReport = {
  source: 'Google API' | 'CSV upload';
  surface: Surface;
  property: string;
  fetchedAt: string;
  start: string;
  end: string;
  previousStart: string;
  periodDays?: 7 | 28;
  days: Metric[];
  pages: Metric[] | null;
  previousPages: Metric[] | null;
};
export const earliest = '2026-05-18';
export function shift(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
}
export function today() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date());
}
export const period = z
  .object({
    surface: surfaces,
    end: z.iso.date().refine(d => d >= earliest && d <= today()),
    days: z.union([z.literal(7), z.literal(28)]),
  })
  .strict();
export function windowFor(input: z.infer<typeof period>) {
  const clip = (date: string) => (date < earliest ? earliest : date);
  return {
    surface: input.surface,
    periodDays: input.days,
    end: input.end,
    start: clip(shift(input.end, 1 - input.days)),
    previousStart: clip(shift(input.end, 1 - 2 * input.days)),
  };
}
const count = z.number().int().nonnegative().max(1e12);
const row = z.object({
  keys: z.array(z.string().max(4096)).length(1),
  clicks: count,
  impressions: count,
});
const response = z
  .object({
    rows: z.array(row).max(480).optional(),
    responseAggregationType: z.string().optional(),
  })
  .refine(d => d.rows !== undefined || d.responseAggregationType !== undefined);
export function rowsOf(
  data: unknown,
  host: string,
  start: string,
  end: string,
  dimension: 'date' | 'page',
): Metric[] {
  const parsed = response.safeParse(data);
  if (!parsed.success)
    throw new AeoError(502, 'Unexpected Search Console response. The saved report is unchanged.');
  const seen = new Set<string>();
  return (parsed.data.rows || []).map(({ keys: [key], clicks, impressions }) => {
    if (dimension === 'page') {
      let url: URL;
      try {
        url = new URL(key);
      } catch {
        throw new AeoError(502, 'Invalid page in Google response.');
      }
      if (url.origin !== 'https://' + host || url.username || url.password)
        throw new AeoError(502, 'Google returned a different host.');
      // Remove query strings and fragments before storage. Do not pool paths with distinct query strings.
      key = url.pathname + (url.search ? ' (parameters hidden)' : '');
    } else if (!z.iso.date().safeParse(key).success || key < start || key > end || seen.has(key))
      throw new AeoError(502, 'Unexpected dates in Search Console response.');
    seen.add(key);
    return { key, clicks, impressions };
  });
}

// Date-only Search Console chart exports. Scope and host are editor attestations.
export function parseChart(
  text: string,
  host: string,
  range: ReturnType<typeof windowFor>,
): SearchReport {
  const fail = () =>
    new AeoError(
      400,
      'Choose an English Google AI chart CSV with Date, Clicks and Impressions, one row per day in the selected periods.',
    );
  const [header, ...records] = text.trim().split(/\r?\n/);
  const fields = (line: string) => line.split(',').map(s => s.trim().replace(/^"([^"]*)"$/, '$1'));
  const names = fields(header).map(v => v.toLowerCase());
  if (
    !['date', 'clicks', 'impressions'].every(n => names.includes(n)) ||
    names.some(n => !['date', 'clicks', 'impressions', 'ctr', 'average ctr'].includes(n)) ||
    new Set(names).size !== names.length ||
    !records.length ||
    records.length > 56
  )
    throw fail();
  const seen = new Set<string>();
  const days = records.map(line => {
    const cols = fields(line);
    const field = (n: string) => cols[names.indexOf(n)] || '';
    const key = field('date');
    if (
      cols.length !== names.length ||
      !z.iso.date().safeParse(key).success ||
      key < range.previousStart ||
      key > range.end ||
      seen.has(key)
    )
      throw fail();
    seen.add(key);
    function value(n: string) {
      if (!/^\d{1,13}$/.test(field(n)) || Number(field(n)) > 1e12) throw fail();
      return Number(field(n));
    }
    return { key, clicks: value('clicks'), impressions: value('impressions') };
  });
  return {
    ...range,
    source: 'CSV upload',
    property: host,
    fetchedAt: new Date().toISOString(),
    days: days.sort((a, b) => a.key.localeCompare(b.key)),
    pages: null,
    previousPages: null,
  };
}
