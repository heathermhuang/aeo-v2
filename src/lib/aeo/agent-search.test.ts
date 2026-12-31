// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  validateSearchReview,
  type SearchQuestion,
  type SearchReceipt,
} from './agent-search-contracts';
import { compareSearchReceipts, reviewOutcome } from './agent-search-outcomes';
import { collectAgentSearch, searchObservation } from './agent-search-transport';

const page = 'https://docs.owner.com/search';
const q: SearchQuestion = {
  query: 'Which HTTP methods are supported?',
  facts: [{ fact: 'Both GET and QUERY work', qualifier: 'QUERY takes text or JSON' }],
  sources: [{ canonical: page, aliases: ['docs/search/index.query-requests.md'] }],
};
const markdown = (
  body: string,
  status = 200,
  headers: Record<string, string> = { 'content-type': 'text/markdown; charset=utf-8' },
) => ({ path: '/.well-known/search', status, body, headers, redirects: 0 });
const ranked = (chunks: [string, string][]) =>
  '# Search results for: "Which HTTP methods?"\n\n' +
  chunks
    .map(([reference, text]) => `## ${reference} (score: 0.990)\n\n${text}`)
    .join('\n\n---\n\n');
const questions = ranked([
  ['docs/agents/web.md', 'Web search integration.'],
  ['docs/agents/payment.md', 'Payment integration.'],
  ['docs/search/index.query-requests.md', 'QUERY accepts text or JSON.'],
  ['docs/search/index.enable.md', 'Turn it on.'],
  ['docs/search/index.news.md', 'New endpoint.'],
  ['docs/search/index.discovery.md', 'API discovery.'],
  ['docs/search/index.cache.md', 'Cache.'],
  ['docs/search/index.get-requests.md', 'GET works with a query parameter.'],
]);
const receipt = (body: string): SearchReceipt => ({
  ...searchObservation(markdown(body), q),
  position: 0,
  observedAt: null,
  review: null,
  reviewedAt: null,
});

describe('Agent search evidence', () => {
  it('preserves exact top-three order and retains only explicit mappings; rank eight cannot supply a fact', () => {
    const r = receipt(questions);
    expect(r.passages.map(p => [p.rank, p.canonical])).toEqual([
      [1, null],
      [2, null],
      [3, page],
    ]);
    expect(r.passages.some(p => p.excerpt.includes('GET works'))).toBe(false);
    expect(() =>
      validateSearchReview(q, r, [
        { verdict: 'present', evidence: [{ rank: 3, quote: 'GET works' }], note: '' },
      ]),
    ).toThrow('Use exact quotes');
    expect(() =>
      validateSearchReview(q, r, [
        { verdict: 'present', evidence: [{ rank: 1, quote: 'Web search integration.' }], note: '' },
      ]),
    ).toThrow('approved mapping');
  });

  it('treats an unrelated 200 as transport success and allows an evidence gap after review', () => {
    const r = receipt(ranked([[page, 'This content describes training times.']]));
    expect(r.state).toBe('retrieved');
    expect(reviewOutcome(r)).toBe('unreviewed');
    r.review = [{ verdict: 'missing', evidence: [], note: '' }];
    expect(reviewOutcome(r)).toBe('gap');
  });

  it('separates no results, WAF challenges, redirects, timeouts, unknown formats and unavailable responses', () => {
    expect(
      searchObservation(markdown('# Search results for: "question"\n\nNo results found.'), q).state,
    ).toBe('no_results');
    expect(searchObservation(markdown('not found', 302), q).state).toBe('redirect');
    expect(
      searchObservation(markdown('challenge', 200, { 'cf-mitigated': 'challenge' }), q).state,
    ).toBe('blocked');
    expect(searchObservation(markdown('busy', 429), q).state).toBe('blocked');
    expect(searchObservation(markdown('timeout', 504), q).state).toBe('timeout');
    expect(searchObservation(markdown('# Other Markdown'), q).state).toBe('unsupported');
    expect(searchObservation(markdown('HTML', 200, { 'content-type': 'text/html' }), q).state).toBe(
      'unsupported',
    );
    expect(searchObservation(markdown('failure', 503), q).state).toBe('unavailable');
  });

  it('records contradictory qualifiers and distinguishes freshness and expectation changes', () => {
    const first = receipt(
      ranked([
        [page, 'QUERY takes only JSON.'],
        [page, 'Both GET and QUERY work.'],
      ]),
    );
    first.review = [
      {
        verdict: 'contradictory',
        evidence: [{ rank: 1, quote: 'only JSON' }],
        note: 'Plain text is also accepted.',
      },
    ];
    validateSearchReview(q, first, first.review);
    const second = receipt(ranked([[page, 'Both GET and QUERY work. QUERY takes text or JSON.']]));
    second.review = [
      {
        verdict: 'present',
        evidence: [{ rank: 1, quote: 'Both GET and QUERY work. QUERY takes text or JSON.' }],
        note: '',
      },
    ];
    validateSearchReview(q, second, second.review);
    const change = {
      page,
      evidence: { position: 0, rank: 1, quote: 'only JSON' },
      fix: 'Document both formats',
      publishedAt: '2026-11-28T00:00:00.000Z',
      observedAt: '2026-11-28T01:00:00.000Z',
      freshness: 'confirmed' as const,
      freshnessEvidence: 'Checked the refreshed index and cache.',
    };
    expect(compareSearchReceipts(first, second, change)).toBe('Improvement');
    expect(compareSearchReceipts(second, first, change)).toBe('Regression');
    expect(compareSearchReceipts(first, second, { ...change, freshness: 'unconfirmed' })).toBe(
      'Index or cache freshness unconfirmed',
    );
    expect(
      compareSearchReceipts(first, second, { ...change, revisionReason: 'Requirement changed.' }),
    ).toBe('Expectations changed');
    expect(compareSearchReceipts(first, { ...second, state: 'timeout' }, change)).toBe(
      'Evidence unavailable',
    );
  });

  it('keeps excerpts bounded and does not infer mappings for unknown .md references', () => {
    const r = receipt(ranked([['docs/search/index.md', 'x'.repeat(6600)]]));
    expect(r.passages[0]).toMatchObject({ canonical: null, truncated: true });
    expect(r.passages[0].excerpt).toHaveLength(6500);
    r.review = [{ verdict: 'missing', evidence: [], note: '' }];
    expect(reviewOutcome(r)).toBe('inconclusive');
  });

  it('sends the exact approved text in q and avoids logging or using response URLs', async () => {
    const query = 'Does GET accept "&" and +?  ';
    const result = await collectAgentSearch(
      'docs.owner.com',
      { ...q, query },
      async () => {},
      async (host, path, id, mode, before) => {
        expect(host).toBe('docs.owner.com');
        expect(new URL(path, 'https://docs.owner.com').searchParams.get('q')).toBe(query);
        expect(id).toBe('agent-search');
        expect(mode).toBe('markdown');
        await before?.();
        return markdown(questions);
      },
    );
    expect(result.passages).toHaveLength(3);
  });
});
