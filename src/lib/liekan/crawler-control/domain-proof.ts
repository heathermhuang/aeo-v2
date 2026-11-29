import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { tokenHash } from '../log-ingestion/secrets';

export const crawlerProofName = (host: string) => `_liekan-verify.${host}`;
export const crawlerProofValue = (websiteId: string) =>
  `liekan=${websiteId}:${randomBytes(24).toString('base64url')}`;

export async function hasCrawlerProof(host: string, challengeHash: string) {
  const records = await new Resolver({ timeout: 2000, tries: 1 })
    .resolveTxt(crawlerProofName(host))
    .catch(() => []);
  return records.some(parts => tokenHash(parts.join('')) === challengeHash);
}
