import type { SearchChange, SearchReceipt } from './agent-search-contracts';

export function reviewOutcome(receipt: SearchReceipt) {
  if (!['retrieved', 'no_results'].includes(receipt.state)) return 'unavailable';
  if (!receipt.review) return 'unreviewed';
  if (receipt.review.some(fact => ['contradictory', 'stale'].includes(fact.verdict)))
    return 'issue';
  if (receipt.review.some(fact => fact.verdict === 'unclear')) return 'inconclusive';
  if (receipt.review.every(fact => fact.verdict === 'present')) return 'supported';
  if (receipt.passages.some(passage => !passage.canonical || passage.truncated))
    return 'inconclusive';
  return 'gap';
}

function unavailableComparison(before: SearchReceipt, after: SearchReceipt, change: SearchChange) {
  if (change.revisionReason) return 'Expectations changed';
  if ([before, after].some(r => !['retrieved', 'no_results'].includes(r.state)))
    return 'Evidence unavailable';
  if (change.freshness !== 'confirmed') return 'Index or cache freshness unconfirmed';
  if (!before.review || !after.review) return 'Review pending';
}

export function compareSearchFacts(
  before: SearchReceipt,
  after: SearchReceipt,
  change: SearchChange,
) {
  if (unavailableComparison(before, after, change) || !before.review || !after.review) return [];
  const weight = (receipt: SearchReceipt, index: number) => {
    const verdict = receipt.review?.[index]?.verdict;
    if (!verdict || verdict === 'unclear') return null;
    if (verdict === 'missing' && receipt.passages.some(p => !p.canonical || p.truncated))
      return null;
    if (verdict === 'present') return 2;
    return verdict === 'missing' ? 1 : 0;
  };
  return before.review.map((_, index) => {
    const first = weight(before, index);
    const second = weight(after, index);
    if (first === null || second === null) return 'Evidence inconclusive';
    if (first === second) return 'No change in outcome';
    return second > first ? 'Improvement' : 'Regression';
  });
}

export function compareSearchReceipts(
  before: SearchReceipt,
  after: SearchReceipt,
  change: SearchChange,
) {
  const unavailable = unavailableComparison(before, after, change);
  if (unavailable) return unavailable;
  const outcomes = compareSearchFacts(before, after, change);
  if (outcomes.includes('Improvement') && outcomes.includes('Regression'))
    return 'Improvements and regressions';
  if (outcomes.includes('Improvement')) return 'Improvement';
  if (outcomes.includes('Regression')) return 'Regression';
  if (outcomes.includes('Evidence inconclusive')) return 'Evidence inconclusive';
  return 'No change in outcome';
}
