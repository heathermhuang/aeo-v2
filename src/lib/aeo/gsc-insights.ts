import type { Metric, SearchReport, Surface } from './search-console-data';

export type Inspection = {
  checkedAt: string;
  verdict?: string;
  coverageState?: string;
  lastCrawlTime?: string;
  indexingState?: string;
};
export type Archive = {
  surface: Surface;
  daily?: SearchReport;
  history: Metric[];
  inspection?: Inspection;
};
export type Schedule = {
  authorizedAt: string;
  attemptedAt?: string;
  successfulAt?: string;
  status?: string;
};
export function months(days: Metric[]) {
  const table = new Map<
    string,
    { key: string; clicks: number; impressions: number; reported: number; length: number }
  >();
  for (const d of days) {
    const key = d.key.slice(0, 7);
    const row = table.get(key) ?? {
      key,
      clicks: 0,
      impressions: 0,
      reported: 0,
      length: new Date(Date.UTC(+key.slice(0, 4), +key.slice(5), 0)).getUTCDate(),
    };
    row.clicks += d.clicks;
    row.impressions += d.impressions;
    row.reported++;
    table.set(key, row);
  }
  return [...table.values()].sort((a, b) => b.key.localeCompare(a.key));
}
type Action = { title: string; detail: string };
export function advise(report: SearchReport): Action[] {
  const { days, start, end, previousStart, pages, previousPages } = report;
  const current = days.filter(d => d.key >= start),
    prior = days.filter(d => d.key < start);
  const len = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
  const count = len(start, end) + 1;
  if (
    !current.length ||
    current.length !== count ||
    prior.length !== count ||
    len(previousStart, start) !== count
  )
    return [
      {
        title: 'Wait for two complete periods',
        detail:
          'Some days are missing or the periods are unequal. Select an earlier end date or check again after the next refresh.',
      },
    ];
  const sums = (rows: Metric[]) =>
    rows.reduce((s, d) => ({ i: s.i + d.impressions, c: s.c + d.clicks }), { i: 0, c: 0 });
  const now = sums(current),
    before = sums(prior);
  const tips: Action[] = [];
  if (before.i > now.i) {
    const candidates = (previousPages || [])
      .filter(p => p.impressions > 0 && !p.key.includes(' (parameters hidden)'))
      .sort((a, b) => b.impressions - a.impressions);
    const top = candidates[0];
    tips.push({
      title: 'Impressions fell from ' + before.i.toLocaleString() + ' to ' + now.i.toLocaleString(),
      detail:
        (before.i < 100 ? 'Small sample. ' : '') +
        (top ? 'Start with ' + top.key + ' (' + top.impressions + ' prior impressions). ' : '') +
        'Check indexing and the canonical URL in Search Console. Compare the same search type and dates before editing content. A missing top page may still have impressions.',
    });
  }
  const weak = (pages || [])
    .filter(
      p =>
        p.impressions >= 100 &&
        !p.key.includes(' (parameters hidden)') &&
        (p.clicks === 0 || (before.i >= 100 && p.clicks / p.impressions < before.c / before.i / 2)),
    )
    .sort((a, b) => b.impressions - a.impressions)[0];
  if (
    weak ||
    (now.i >= 100 && (now.c === 0 || (before.i >= 100 && now.c / now.i < before.c / before.i / 2)))
  ) {
    const row = weak ?? { clicks: now.c, impressions: now.i };
    tips.push({
      title: 'Review click-through' + (weak ? ' on ' + weak.key : ''),
      detail:
        row.clicks +
        ' clicks from ' +
        row.impressions +
        ' impressions. Compare the page title and opening answer with the visitor’s question. Make one specific change, record the date and compare another ' +
        count +
        ' days. This flag requires 100 impressions and zero clicks or less than half the previous site CTR.',
    });
  }
  if (!tips.length && !now.i)
    tips.push({
      title: 'Check discovery first',
      detail:
        'No impressions were recorded. Inspect a priority page and its sitemap in Search Console before evaluating clicks.',
    });
  if (!tips.length && now.i < 100)
    tips.push({
      title: 'Collect more evidence',
      detail:
        'Fewer than 100 impressions. Keep tracking before drawing conclusions about click-through.',
    });
  return tips;
}
