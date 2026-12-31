import { db } from './db';
import { dueSessions, runDaily } from './gsc-daily';
import { configured } from './search-console-google';

try {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !['--status', '--run'].includes(args[0])) throw Error();
  const ids = await dueSessions();
  const results: Record<string, number> = {};
  if (args[0] === '--run') {
    if (!configured() || process.env.AEO_PUBLIC_URL !== 'https://aeo.io') throw Error();
    for (const id of ids) {
      const outcome = await runDaily(id);
      results[outcome] = (results[outcome] || 0) + 1;
      if (outcome === 'quota') break;
    }
  }
  console.log(JSON.stringify({ due: ids.length, results, completedAt: new Date().toISOString() }));
  if (results.quota || results.unavailable || results.reconnect) process.exitCode = 1;
} catch {
  console.error('Search Console daily job failed. Check configuration and database availability.');
  process.exitCode = 1;
} finally {
  await db.end();
}
