'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  SearchOverview,
  SearchQuestion,
  SearchReceipt,
  SearchReview,
  SearchRun,
} from '@/lib/aeo/agent-search-contracts';
import {
  compareSearchFacts,
  compareSearchReceipts,
  reviewOutcome,
} from '@/lib/aeo/agent-search-outcomes';
import styles from './AeoApp.module.css';

const receiptLabels: Record<SearchReceipt['state'], string> = {
  pending: 'Waiting to run',
  sending: 'Request in progress',
  retrieved: 'Passages retrieved',
  no_results: 'Search returned no results',
  blocked: 'Search blocked or rate-limited',
  redirect: 'Search redirected',
  timeout: 'Search timed out',
  unsupported: 'Unsupported search response',
  unavailable: 'Search unavailable',
  interrupted: 'Attempt interrupted. The reserved attempt was retired.',
};
const verdicts: Record<SearchReview[number]['verdict'], string> = {
  present: 'Present with all qualifiers',
  missing: 'Missing',
  contradictory: 'Contradictory',
  stale: 'Stale',
  unclear: 'Unclear',
};
const outcomeLabels: Record<ReturnType<typeof reviewOutcome>, string> = {
  unavailable: 'Evidence unavailable',
  unreviewed: 'Awaiting review',
  issue: 'Incorrect or stale evidence',
  inconclusive: 'Evidence inconclusive',
  supported: 'All facts supported',
  gap: 'Evidence gap',
};
const date = (value: string) => new Date(value).toLocaleString();
const lines = (value: string) =>
  value
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
const newQuestion = (): SearchQuestion => ({
  query: '',
  facts: [{ fact: '', qualifier: '' }],
  sources: [{ canonical: '', aliases: [] }],
});

type Api = (path: string, options?: RequestInit) => Promise<any>;
type StartDraft = {
  requestId: string;
  kind: 'baseline' | 'recheck';
  questions?: SearchQuestion[];
  baselineId?: string;
  change?: unknown;
  revised?: { questions: SearchQuestion[]; reason: string };
};

export default function AgentSearchChecks({ siteId, api }: { siteId: string; api: Api }) {
  const endpoint = `sites/${siteId}/agent-search`;
  const [overview, setOverview] = useState<SearchOverview>();
  const [proofValue, setProofValue] = useState('');
  const [run, setRun] = useState<SearchRun>();
  const [baseline, setBaseline] = useState<SearchRun>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<StartDraft>();
  const [view, setView] = useState<'baseline' | 'recheck'>();
  const mounted = useRef(false);
  const busyNow = useRef(false);

  async function refresh() {
    const result: SearchOverview = await api(endpoint);
    if (mounted.current) setOverview(result);
  }
  useEffect(() => {
    mounted.current = true;
    refresh().catch(err => {
      if (mounted.current) setError(err.message);
    });
    return () => {
      mounted.current = false;
    };
  }, [endpoint]);

  const post = (path: string, body?: unknown) =>
    api(`${endpoint}/${path}`, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function perform(work: () => Promise<void>) {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (err) {
      if (mounted.current)
        setError(err instanceof Error ? err.message : 'Unable to finish this request.');
      if (mounted.current) await refresh().catch(() => {});
    } finally {
      busyNow.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function selectRun(selected: SearchRun) {
    if (!mounted.current) return;
    setRun(selected);
    setBaseline(undefined);
    if (selected.baselineId) {
      const prior: SearchRun = await api(`${endpoint}/runs/${selected.baselineId}`);
      if (mounted.current) setBaseline(prior);
    }
  }

  async function continueRun(current: SearchRun) {
    while (mounted.current) {
      const next = current.receipts.find(
        r =>
          ['pending', 'sending'].includes(r.state) || (r.state === 'interrupted' && !r.observedAt),
      );
      if (!next) break;
      current = await post('step', { runId: current.id, position: next.position });
      if (!mounted.current) return;
      setRun(current);
      if (current.receipts[next.position].state === 'sending') {
        setNotice('This request is still running. Reopen or resume the check to see its result.');
        break;
      }
    }
    if (mounted.current) await refresh();
  }

  function launch(payload: StartDraft) {
    setDraft(payload);
    void perform(async () => {
      const started: SearchRun = await post('runs', payload);
      if (!mounted.current) return;
      setDraft(undefined);
      setView(undefined);
      setOverview(current => {
        if (!current || current.runs.some(item => item.id === started.id)) return current;
        const { id, baselineId, createdAt, remaining } = started;
        return { ...current, runs: [{ id, baselineId, createdAt, remaining }, ...current.runs] };
      });
      await selectRun(started);
      await continueRun(started);
    });
  }

  if (!overview?.enrolled && !error) return null;
  const canRun = Boolean(overview?.canManage && overview.canCollect && overview.proof?.verifiedAt);
  const canRecheck =
    run &&
    !run.baselineId &&
    !run.remaining &&
    run.receipts.every(r => !['retrieved', 'no_results'].includes(r.state) || r.review) &&
    run.receipts.some(r => r.review?.some(f => f.verdict !== 'present'));
  const frozen = Boolean(overview?.runs.some(candidate => candidate.baselineId === run?.id));

  return (
    <section
      className={`${styles.setup} ${styles.agentSearch}`}
      aria-labelledby="agent-search-title"
    >
      <div className={styles.sectionHeading}>
        <h3 id="agent-search-title">Agent search checks</h3>
      </div>
      <p>
        Review the first three passages from this website’s search endpoint against your expected
        facts.
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {overview && (
        <p>
          <strong>{overview.hostname}</strong> ·{' '}
          {overview.canCollect
            ? overview.proof?.verifiedAt
              ? 'DNS verified'
              : 'DNS verification required'
            : 'Collection paused'}
        </p>
      )}
      {overview?.canManage && overview.canCollect && (
        <details className={styles.searchGroup} open={!overview.proof?.verifiedAt || undefined}>
          <summary>Hostname verification</summary>
          <p>Keep the TXT record in place. AEO checks it before each search request.</p>
          {proofValue && (
            <dl>
              <dt>TXT name</dt>
              <dd>
                <code>{overview.proof?.name}</code>
              </dd>
              <dt>TXT value</dt>
              <dd>
                <code>{proofValue}</code>
              </dd>
            </dl>
          )}
          <div className={styles.searchActions}>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() =>
                perform(async () => {
                  const record = await post('challenge');
                  if (mounted.current) setProofValue(record.value);
                  await refresh();
                })
              }
            >
              {overview.proof?.verifiedAt ? 'Replace DNS challenge' : 'Create DNS challenge'}
            </button>
            {overview.proof && (
              <button
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    await post('verify');
                    if (mounted.current) setProofValue('');
                    await refresh();
                  })
                }
              >
                Verify TXT record
              </button>
            )}
          </div>
        </details>
      )}

      {overview?.runs.length ? (
        <label>
          Saved checks
          <select
            aria-label="Saved checks"
            value={run?.id ?? ''}
            disabled={busy}
            onChange={event => {
              const id = event.target.value;
              setView(undefined);
              if (!id) {
                setRun(undefined);
                setBaseline(undefined);
                return;
              }
              void perform(async () => selectRun(await api(`${endpoint}/runs/${id}`)));
            }}
          >
            <option value="">Choose a saved check</option>
            {overview.runs.map(item => (
              <option key={item.id} value={item.id}>
                {item.baselineId ? 'Recheck' : 'Baseline'} · {date(item.createdAt)}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {canRun && !draft && (
        <div className={styles.searchActions}>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => setView('baseline')}
          >
            Set up a baseline
          </button>
          {canRecheck && (
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => setView('recheck')}
            >
              Record correction and recheck
            </button>
          )}
          {view && (
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => setView(undefined)}
            >
              Close setup
            </button>
          )}
        </div>
      )}
      {draft && canRun && (
        <div className={styles.searchActions}>
          <button
            type="button"
            className={styles.primary}
            disabled={busy}
            onClick={() => launch(draft)}
          >
            Retry run request
          </button>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => {
              setDraft(undefined);
              setView(undefined);
            }}
          >
            Close request
          </button>
        </div>
      )}
      {canRun && !draft && view === 'baseline' && (
        <BaselineForm key="baseline" busy={busy} launch={launch} />
      )}
      {canRun && !draft && view === 'recheck' && run && (
        <RecheckForm key={run.id} run={run} busy={busy} launch={launch} />
      )}

      {run && (
        <div
          className={styles.searchGroup}
          aria-label={run.baselineId ? 'Recheck report' : 'Baseline report'}
        >
          <h4>
            {run.baselineId ? 'Recheck' : 'Baseline'} · {date(run.createdAt)}
          </h4>
          {run.change && (
            <div className={styles.searchGroup}>
              <strong>Published correction</strong>
              <p>{run.change.page}</p>
              {'quote' in run.change.evidence ? (
                <blockquote>{run.change.evidence.quote}</blockquote>
              ) : (
                <p>The corrected page was absent from the baseline’s top three.</p>
              )}
              <p>{run.change.fix}</p>
              <p>
                Published {date(run.change.publishedAt)}.{' '}
                {run.change.freshness === 'confirmed'
                  ? `Index and cache refresh confirmed by reviewer on ${date(run.change.observedAt!)}.`
                  : 'Index or cache freshness unconfirmed.'}{' '}
                {run.change.freshnessEvidence}
              </p>
              {run.change.revisionReason && (
                <p>Expectations changed. {run.change.revisionReason}</p>
              )}
            </div>
          )}
          {canRun &&
            (run.remaining > 0 ||
              run.receipts.some(r => r.state === 'interrupted' && !r.observedAt)) && (
              <button
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => perform(() => continueRun(run))}
              >
                {busy ? 'Running check…' : 'Resume check'}
              </button>
            )}
          {run.receipts.map(receipt => {
            const question = run.questions[receipt.position];
            const prior = baseline?.receipts[receipt.position];
            return (
              <article key={receipt.position} className={styles.searchGroup}>
                <h4>{question.query}</h4>
                <p>
                  {receiptLabels[receipt.state]}
                  {receipt.status && ` · HTTP ${receipt.status}`}
                  {receipt.observedAt && ` · ${date(receipt.observedAt)}`}
                </p>
                {['retrieved', 'no_results'].includes(receipt.state) && (
                  <strong>{outcomeLabels[reviewOutcome(receipt)]}</strong>
                )}
                {prior && run.change && (
                  <>
                    <p>
                      <strong>{compareSearchReceipts(prior, receipt, run.change)}</strong> · Before{' '}
                      {outcomeLabels[reviewOutcome(prior)].toLowerCase()} · After{' '}
                      {outcomeLabels[reviewOutcome(receipt)].toLowerCase()}
                    </p>
                    {compareSearchFacts(prior, receipt, run.change).length > 1 && (
                      <ul aria-label="Changes by expected fact">
                        {compareSearchFacts(prior, receipt, run.change).map((outcome, index) => (
                          <li key={index}>
                            {question.facts[index].fact} · {outcome}
                          </li>
                        ))}
                      </ul>
                    )}
                    <details>
                      <summary>Baseline evidence</summary>
                      <SearchEvidence
                        receipt={prior}
                        question={baseline!.questions[prior.position]}
                      />
                    </details>
                  </>
                )}
                <SearchEvidence receipt={receipt} question={question} />
                {overview?.canManage &&
                  !frozen &&
                  ['retrieved', 'no_results'].includes(receipt.state) && (
                    <ReviewForm
                      key={`${run.id}/${receipt.position}/${receipt.reviewedAt}`}
                      receipt={receipt}
                      question={question}
                      busy={busy}
                      save={facts =>
                        perform(async () => {
                          const saved = await post('review', {
                            runId: run.id,
                            position: receipt.position,
                            facts,
                          });
                          if (mounted.current) setRun(saved);
                        })
                      }
                    />
                  )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SearchEvidence({
  receipt,
  question,
}: {
  receipt: SearchReceipt;
  question: SearchQuestion;
}) {
  return (
    <>
      <ul>
        {question.facts.map((fact, index) => {
          const review = receipt.review?.[index];
          return (
            <li key={index}>
              {fact.fact}
              {fact.qualifier && <> · {fact.qualifier}</>}
              {review && (
                <>
                  <div>
                    <strong>{verdicts[review.verdict]}</strong> {review.note}
                  </div>
                  {review.evidence.map((e, i) => (
                    <blockquote key={i}>
                      Rank {e.rank} · “{e.quote}”
                    </blockquote>
                  ))}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <details>
        <summary>Approved source mappings</summary>
        <ul>
          {question.sources.map(source => (
            <li key={source.canonical}>
              {source.canonical}
              {source.aliases.map(alias => (
                <div key={alias}>
                  <code>{alias}</code>
                </div>
              ))}
            </li>
          ))}
        </ul>
      </details>
      {receipt.passages.map(p => (
        <details className={styles.searchExcerpt} key={p.rank}>
          <summary>
            Rank {p.rank} · {p.reference}
          </summary>
          <p>
            {p.canonical ? p.canonical : 'Source has no approved mapping'}
            {p.truncated && ' · Excerpt shortened'}
          </p>
          <pre className={styles.answerBody}>{p.excerpt || 'Empty passage'}</pre>
        </details>
      ))}
    </>
  );
}

function BaselineForm({ busy, launch }: { busy: boolean; launch: (input: StartDraft) => void }) {
  const [questions, setQuestions] = useState([newQuestion()]);
  return (
    <form
      className={styles.searchGroup}
      onSubmit={event => {
        event.preventDefault();
        launch({
          kind: 'baseline',
          requestId: crypto.randomUUID(),
          questions: normalizeQuestions(questions),
        });
      }}
    >
      <p>
        Use up to ten approved questions. Only enter questions approved for transmission to this
        public search endpoint.
      </p>
      <QuestionFields questions={questions} onChange={setQuestions} />
      <button className={styles.primary} disabled={busy}>
        Run check
      </button>
    </form>
  );
}

function QuestionFields({
  questions,
  onChange,
  fixed = false,
}: {
  questions: SearchQuestion[];
  onChange: (questions: SearchQuestion[]) => void;
  fixed?: boolean;
}) {
  const update = (index: number, value: SearchQuestion) =>
    onChange(questions.map((question, i) => (i === index ? value : question)));
  return (
    <>
      {questions.map((q, i) => (
        <fieldset className={styles.searchFields} key={i}>
          <legend>Question {i + 1}</legend>
          <label>
            Approved question
            <input
              required
              minLength={5}
              maxLength={500}
              readOnly={fixed}
              value={q.query}
              onChange={e => update(i, { ...q, query: e.target.value })}
            />
          </label>
          {q.facts.map((f, j) => (
            <div className={styles.searchFields} key={j}>
              <label>
                Expected fact
                <input
                  required
                  maxLength={500}
                  value={f.fact}
                  onChange={e =>
                    update(i, {
                      ...q,
                      facts: q.facts.map((other, index) =>
                        index === j ? { ...f, fact: e.target.value } : other,
                      ),
                    })
                  }
                />
              </label>
              <label>
                Required qualifier, if any
                <input
                  maxLength={350}
                  value={f.qualifier ?? ''}
                  onChange={e =>
                    update(i, {
                      ...q,
                      facts: q.facts.map((other, index) =>
                        index === j ? { ...f, qualifier: e.target.value } : other,
                      ),
                    })
                  }
                />
              </label>
              {q.facts.length > 1 && (
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={() =>
                    update(i, { ...q, facts: q.facts.filter((_, index) => index !== j) })
                  }
                >
                  Remove fact
                </button>
              )}
            </div>
          ))}
          {q.facts.length < 6 && (
            <button
              type="button"
              className={styles.secondary}
              onClick={() => update(i, { ...q, facts: [...q.facts, { fact: '' }] })}
            >
              Add expected fact
            </button>
          )}
          {q.sources.map((source, j) => (
            <div className={styles.searchFields} key={j}>
              <label>
                Canonical source URL
                <input
                  type="url"
                  maxLength={1200}
                  required
                  value={source.canonical}
                  onChange={e =>
                    update(i, {
                      ...q,
                      sources: q.sources.map((other, index) =>
                        index === j ? { ...source, canonical: e.target.value } : other,
                      ),
                    })
                  }
                />
              </label>
              <label>
                Approved source aliases, one per line
                <textarea
                  key={`${i}/${j}/${source.canonical}`}
                  rows={2}
                  maxLength={14412}
                  defaultValue={source.aliases.join('\n')}
                  onChange={e =>
                    update(i, {
                      ...q,
                      sources: q.sources.map((other, index) =>
                        index === j ? { ...source, aliases: lines(e.target.value) } : other,
                      ),
                    })
                  }
                />
              </label>
              {q.sources.length > 1 && (
                <button
                  type="button"
                  className={styles.secondary}
                  onClick={() =>
                    update(i, { ...q, sources: q.sources.filter((_, index) => index !== j) })
                  }
                >
                  Remove source
                </button>
              )}
            </div>
          ))}
          {q.sources.length < 6 && (
            <button
              type="button"
              className={styles.secondary}
              onClick={() =>
                update(i, { ...q, sources: [...q.sources, { canonical: '', aliases: [] }] })
              }
            >
              Add source
            </button>
          )}
          {!fixed && questions.length > 1 && (
            <button
              type="button"
              className={styles.secondary}
              onClick={() => onChange(questions.filter((_, index) => index !== i))}
            >
              Remove question
            </button>
          )}
        </fieldset>
      ))}
      {!fixed && questions.length < 10 && (
        <button
          type="button"
          className={styles.secondary}
          onClick={() => onChange([...questions, newQuestion()])}
        >
          Add question
        </button>
      )}
    </>
  );
}

function ReviewForm({
  receipt,
  question,
  busy,
  save,
}: {
  receipt: SearchReceipt;
  question: SearchQuestion;
  busy: boolean;
  save: (facts: SearchReview) => void;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    save(
      question.facts.map((_, i) => ({
        verdict: fields.get(`verdict-${i}`) as SearchReview[number]['verdict'],
        note: String(fields.get(`note-${i}`) || ''),
        evidence: receipt.passages.flatMap(p => {
          const quote = String(fields.get(`quote-${i}-${p.rank}`) || '').trim();
          return quote ? [{ rank: p.rank, quote }] : [];
        }),
      })),
    );
  }
  return (
    <details>
      <summary>{receipt.review ? 'Edit fact review' : 'Review expected facts'}</summary>
      <form className={styles.searchGroup} onSubmit={submit}>
        <p>
          Read the three excerpts together. Mark a fact present only when approved sources support
          the complete claim and its qualifiers. Record contradictions even when another passage
          supports the fact.
        </p>
        {question.facts.map((f, i) => (
          <fieldset className={styles.searchFields} key={i}>
            <legend>
              {f.fact}
              {f.qualifier ? ` · ${f.qualifier}` : ''}
            </legend>
            <label>
              Verdict
              <select
                name={`verdict-${i}`}
                required
                defaultValue={receipt.review?.[i].verdict ?? ''}
              >
                <option value="" disabled>
                  Choose a verdict
                </option>
                {Object.entries(verdicts).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {receipt.passages.map(p => (
              <label key={p.rank}>
                Exact quote from rank {p.rank}
                <textarea
                  name={`quote-${i}-${p.rank}`}
                  rows={2}
                  maxLength={2000}
                  defaultValue={receipt.review?.[i].evidence.find(e => e.rank === p.rank)?.quote}
                />
              </label>
            ))}
            <label>
              Review note
              <textarea
                name={`note-${i}`}
                maxLength={1000}
                rows={2}
                defaultValue={receipt.review?.[i].note}
              />
            </label>
          </fieldset>
        ))}
        <button className={styles.primary} disabled={busy}>
          Save fact review
        </button>
      </form>
    </details>
  );
}

function RecheckForm({
  run,
  busy,
  launch,
}: {
  run: SearchRun;
  busy: boolean;
  launch: (input: StartDraft) => void;
}) {
  const available = run.receipts.filter(r => r.review?.some(f => f.verdict !== 'present'));
  const [position, setPosition] = useState(available[0].position);
  const [page, setPage] = useState('');
  const [freshness, setFreshness] = useState<'confirmed' | 'unconfirmed'>('unconfirmed');
  const [changeExpectations, setChangeExpectations] = useState(false);
  const [questions, setQuestions] = useState(run.questions);
  const question = run.questions[position];
  const receipt = run.receipts[position];
  const canRecordAbsence = page && !receipt.passages.some(p => p.canonical === page);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const observedAt = fields.get('observedAt');
    const rank = Number(fields.get('rank'));
    launch({
      requestId: crypto.randomUUID(),
      kind: 'recheck',
      baselineId: run.id,
      change: {
        page,
        evidence: rank
          ? { position, rank, quote: fields.get('quote') }
          : { position, absence: true },
        fix: fields.get('fix'),
        publishedAt: new Date(String(fields.get('publishedAt'))).toISOString(),
        freshness,
        observedAt: observedAt ? new Date(String(observedAt)).toISOString() : undefined,
        freshnessEvidence: fields.get('freshnessEvidence'),
      },
      revised: changeExpectations
        ? { questions: normalizeQuestions(questions), reason: String(fields.get('revisionReason')) }
        : undefined,
    });
  }
  return (
    <form className={styles.searchGroup} onSubmit={submit}>
      <h4>Record a published correction</h4>
      <label>
        Baseline question
        <select
          value={position}
          onChange={e => {
            setPosition(Number(e.target.value));
            setPage('');
          }}
        >
          {available.map(r => (
            <option key={r.position} value={r.position}>
              {run.questions[r.position].query}
            </option>
          ))}
        </select>
      </label>
      <label>
        Corrected page
        <select required value={page} onChange={e => setPage(e.target.value)}>
          <option value="">Choose an approved source</option>
          {question.sources.map(s => (
            <option key={s.canonical} value={s.canonical}>
              {s.canonical}
            </option>
          ))}
        </select>
      </label>
      <CorrectionEvidence
        key={`${position}/${page}`}
        receipt={receipt}
        canRecordAbsence={Boolean(canRecordAbsence)}
      />
      <label>
        What changed?
        <textarea name="fix" rows={3} required maxLength={2000} />
      </label>
      <label>
        Published at (your local time)
        <input name="publishedAt" type="datetime-local" step={1} required />
      </label>
      <label>
        Index and cache freshness
        <select value={freshness} onChange={e => setFreshness(e.target.value as typeof freshness)}>
          <option value="unconfirmed">Unconfirmed</option>
          <option value="confirmed">Confirmed refresh</option>
        </select>
      </label>
      {freshness === 'confirmed' && (
        <label>
          Observed refresh at (your local time)
          <input name="observedAt" type="datetime-local" step={1} required />
        </label>
      )}
      <label>
        What did you observe about the index or cache?
        <textarea name="freshnessEvidence" rows={3} required maxLength={1000} />
      </label>
      <label className={styles.searchCheckbox}>
        <input
          type="checkbox"
          checked={changeExpectations}
          onChange={e => setChangeExpectations(e.target.checked)}
        />{' '}
        Change expected facts or source mappings
      </label>
      {changeExpectations && (
        <>
          <p>This recheck will be labeled as a change in expectations.</p>
          <label>
            Reason for the change
            <input name="revisionReason" required maxLength={500} />
          </label>
          <QuestionFields questions={questions} onChange={setQuestions} fixed />
        </>
      )}
      <button className={styles.primary} disabled={busy}>
        Run check
      </button>
    </form>
  );
}

function CorrectionEvidence({
  receipt,
  canRecordAbsence,
}: {
  receipt: SearchReceipt;
  canRecordAbsence: boolean;
}) {
  const [rank, setRank] = useState(receipt.passages[0]?.rank ?? 0);
  return (
    <>
      <label>
        Baseline evidence
        <select name="rank" required value={rank} onChange={e => setRank(Number(e.target.value))}>
          {canRecordAbsence && <option value="0">Page absent from the top three</option>}
          {receipt.passages.map(p => (
            <option key={p.rank} value={p.rank}>
              Rank {p.rank} · {p.reference}
            </option>
          ))}
        </select>
      </label>
      {rank > 0 && (
        <label>
          Exact baseline quote
          <textarea
            name="quote"
            rows={3}
            required
            maxLength={2000}
            defaultValue={
              receipt.review?.flatMap(f => f.evidence).find(e => e.rank === rank)?.quote
            }
            key={rank}
          />
        </label>
      )}
    </>
  );
}

function normalizeQuestions(questions: SearchQuestion[]) {
  return questions.map(q => ({
    ...q,
    facts: q.facts.map(f => ({ fact: f.fact, qualifier: f.qualifier?.trim() || undefined })),
  }));
}
