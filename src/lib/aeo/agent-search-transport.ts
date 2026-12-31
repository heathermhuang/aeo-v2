import { publicCrawlerProbe, type PublicProbeResult } from '../liekan/crawler-control/public-probe';
import { AeoError } from './contracts';
import type { SearchOutcome, SearchPassage, SearchQuestion } from './agent-search-contracts';

const excerptLimit = 6500;
type Observation = {
  state: SearchOutcome;
  status: number | null;
  passages: SearchPassage[];
};

export function searchObservation(
  response: PublicProbeResult,
  question: SearchQuestion,
): Observation {
  const { status, headers, body } = response;
  const noPassages = (state: SearchOutcome): Observation => ({ state, status, passages: [] });
  if (status >= 300 && status < 400) return noPassages('redirect');
  if ([401, 403, 429].includes(status) || headers['cf-mitigated'] === 'challenge')
    return noPassages('blocked');
  if (status === 408 || status === 504) return noPassages('timeout');
  if (status !== 200) return noPassages('unavailable');
  if (!body || !/^text\/markdown(?:\s*;|$)/i.test(headers['content-type'] || ''))
    return noPassages('unsupported');
  const markdown = body.replace(/\r\n?/g, '\n').trim();
  const header = /^# Search results for:[^\n]*\n(?:[ \t]*\n)*/i.exec(markdown);
  if (!header) return noPassages('unsupported');
  const results = markdown.slice(header[0].length);
  if (/^No (?:relevant )?results found\.?$/i.test(results.trim())) return noPassages('no_results');
  // Cloudflare emits scored headings separated by a thematic break. Keep their
  // positions even when a chunk is empty or its source has no approved mapping.
  const section =
    /(?:^|\n[ \t]*---[ \t]*\n(?:[ \t]*\n)*)## ([^\n]{1,1200}?) \(score: (?:0(?:\.\d+)?|1(?:\.0+)?)\)[ \t]*(?:\n|$)/g;
  const headings = Array.from(results.matchAll(section));
  if (!headings.length || headings[0].index !== 0) return noPassages('unsupported');
  const passages = headings.slice(0, 3).map((match, index) => {
    const reference = match[1].trim();
    const canonical =
      question.sources.find(s => s.canonical === reference || s.aliases.includes(reference))
        ?.canonical ?? null;
    const excerpt = results
      .slice(match.index + match[0].length, headings[index + 1]?.index)
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .trim();
    return {
      rank: index + 1,
      reference,
      canonical,
      excerpt: excerpt.slice(0, excerptLimit),
      truncated: excerpt.length > excerptLimit,
    };
  });
  return { state: 'retrieved', status, passages };
}

export async function collectAgentSearch(
  hostname: string,
  question: SearchQuestion,
  beforeRequest: () => Promise<void>,
  probe = publicCrawlerProbe,
): Promise<Observation> {
  const parameters = new URLSearchParams({ q: question.query });
  try {
    const response = await probe(
      hostname,
      '/.well-known/search?' + parameters,
      'agent-search',
      'markdown',
      beforeRequest,
    );
    return searchObservation(response, question);
  } catch (error) {
    if (error instanceof AeoError) throw error;
    const code = (error as { code?: string })?.code;
    const state =
      code === 'public-probe-timeout'
        ? 'timeout'
        : code === 'public-probe-body-limit'
          ? 'unsupported'
          : 'unavailable';
    return { state, status: null, passages: [] };
  }
}
