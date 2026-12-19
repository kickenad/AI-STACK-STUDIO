import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { inspectPgConnectionReserve } from '../server/pgReserveMonitor.ts';
import { createPool, isPostgresConfigured } from '../src/db/index.ts';

async function main() {
  if (!isPostgresConfigured()) {
    console.error('PG_NOT_CONFIGURED: SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME are required.');
    process.exit(1);
  }
  const pool = createPool();
  try {
    const report = await inspectPgConnectionReserve(pool);
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) {
      process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Reserve check failed:', err);
    process.exit(1);
  });
}
