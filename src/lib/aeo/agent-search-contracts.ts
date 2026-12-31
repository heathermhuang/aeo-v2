import { z } from 'zod';
import { AeoError } from './contracts';

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]+$/);
const source = z
  .url({ protocol: /^https$/ })
  .max(1200)
  .refine(value => {
    const url = new URL(value);
    return !url.username && !url.password;
  });
const fact = z.strictObject({ fact: line(500), qualifier: line(350).optional() });
const question = z.strictObject({
  query: z
    .string()
    .min(5)
    .max(500)
    .regex(/^[^\u0000-\u001f\u007f]+$/)
    .refine(q => q.trim().length >= 5),
  facts: z.array(fact).min(1).max(6),
  sources: z
    .array(z.strictObject({ canonical: source, aliases: z.array(line(1200)).max(12) }))
    .min(1)
    .max(6),
});
const questions = z
  .array(question)
  .min(1)
  .max(10)
  .superRefine((set, ctx) => {
    if (new Set(set.map(q => q.query)).size !== set.length)
      ctx.addIssue({ code: 'custom', message: 'Each question must be unique.' });
    for (const q of set) {
      const refs = q.sources.flatMap(s => [s.canonical, ...s.aliases]);
      if (new Set(refs).size !== refs.length)
        ctx.addIssue({ code: 'custom', message: 'Each source reference must map to one page.' });
    }
  });
const change = z
  .strictObject({
    page: source,
    evidence: z.union([
      z.strictObject({
        position: z.number().int().min(0).max(9),
        rank: z.number().int().min(1).max(3),
        quote: z.string().trim().min(1).max(2000),
      }),
      z.strictObject({ position: z.number().int().min(0).max(9), absence: z.literal(true) }),
    ]),
    fix: z.string().trim().min(1).max(2000),
    publishedAt: z.iso.datetime(),
    freshness: z.enum(['confirmed', 'unconfirmed']),
    observedAt: z.iso.datetime().optional(),
    freshnessEvidence: z.string().trim().min(1).max(1000),
  })
  .superRefine((value, ctx) => {
    if (
      +new Date(value.publishedAt) > Date.now() ||
      (value.observedAt &&
        (+new Date(value.observedAt) < +new Date(value.publishedAt) ||
          +new Date(value.observedAt) > Date.now())) ||
      (value.freshness === 'confirmed' && !value.observedAt)
    )
      ctx.addIssue({ code: 'custom', message: 'Freshness must be observed after publication.' });
  });
export const startSearchInput = z.discriminatedUnion('kind', [
  z.strictObject({ requestId: z.uuid(), kind: z.literal('baseline'), questions }),
  z.strictObject({
    requestId: z.uuid(),
    kind: z.literal('recheck'),
    baselineId: z.uuid(),
    change,
    revised: z.strictObject({ questions, reason: line(500) }).optional(),
  }),
]);
export const stepSearchInput = z.strictObject({
  runId: z.uuid(),
  position: z.number().int().min(0).max(9),
});
const evidence = z.strictObject({
  rank: z.number().int().min(1).max(3),
  quote: z.string().trim().min(1).max(2000),
});
export const searchReviewInput = stepSearchInput.extend({
  facts: z
    .array(
      z.strictObject({
        verdict: z.enum(['present', 'missing', 'contradictory', 'stale', 'unclear']),
        evidence: z.array(evidence).max(6),
        note: z.string().trim().max(1000),
      }),
    )
    .min(1)
    .max(6),
});
export type SearchQuestion = z.infer<typeof question>;
export type SearchChange = z.infer<typeof change> & { revisionReason?: string };
export type SearchReview = z.infer<typeof searchReviewInput>['facts'];
export type SearchOutcome =
  | 'retrieved'
  | 'no_results'
  | 'blocked'
  | 'redirect'
  | 'timeout'
  | 'unsupported'
  | 'unavailable'
  | 'interrupted';
export type SearchPassage = {
  rank: number;
  reference: string;
  canonical: string | null;
  excerpt: string;
  truncated: boolean;
};
export type SearchReceipt = {
  position: number;
  state: SearchOutcome | 'pending' | 'sending';
  status: number | null;
  observedAt: string | null;
  passages: SearchPassage[];
  review: SearchReview | null;
  reviewedAt: string | null;
};
export type SearchRunSummary = {
  id: string;
  createdAt: string;
  baselineId: string | null;
  remaining: number;
};
export type SearchRun = SearchRunSummary & {
  hostname: string;
  questions: SearchQuestion[];
  change: SearchChange | null;
  receipts: SearchReceipt[];
};
export type SearchOverview = {
  hostname: string;
  enrolled: boolean;
  canApply?: boolean;
  applicant?: boolean;
  pending?: boolean;
  canCollect: boolean;
  canManage: boolean;
  remainingRuns: number | null;
  proof: { name: string; expiresAt: string; verifiedAt: string | null } | null;
  runs: SearchRunSummary[];
};

export function validateSearchReview(
  question: SearchQuestion,
  receipt: SearchReceipt,
  review: SearchReview,
) {
  if (
    !['retrieved', 'no_results'].includes(receipt.state) ||
    question.facts.length !== review.length
  )
    throw new AeoError(409, 'Review each expected fact after retrieval finishes.');
  for (const fact of review) {
    if (['present', 'contradictory', 'stale'].includes(fact.verdict) && !fact.evidence.length)
      throw new AeoError(400, 'Quote the evidence for each present, contradictory, or stale fact.');
    if (['contradictory', 'stale', 'unclear'].includes(fact.verdict) && !fact.note)
      throw new AeoError(400, 'Explain unclear, stale, or contradictory evidence.');
    for (const citation of fact.evidence) {
      const passage = receipt.passages.find(p => p.rank === citation.rank);
      if (
        !passage?.excerpt.includes(citation.quote) ||
        (fact.verdict === 'present' && !passage.canonical)
      )
        throw new AeoError(
          400,
          'Use exact quotes from the saved top three passages. Confirm supporting sources with an approved mapping.',
        );
    }
  }
}
