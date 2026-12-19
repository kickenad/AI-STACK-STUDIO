import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Pool } from 'pg';

async function main() {
  const host = process.env['SQL_HOST'];
  const database = process.env['SQL_DB_NAME'];
  const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
  const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];

  if (!host || !database || !user || !password) {
    throw new Error('Missing SQL_HOST, SQL_DB_NAME, SQL_USER, or SQL_PASSWORD.');
  }

  console.log('[migrate] Step 1/3: Pushing Drizzle PostgreSQL schema (src/db/schema.ts)...');
  execFileSync(
    path.resolve(process.cwd(), 'node_modules/.bin/drizzle-kit'),
    ['push', '--config=src/db/drizzle.config.ts', '--force'],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        SQL_HOST: host,
        SQL_DB_NAME: database,
        SQL_ADMIN_USER: user,
        SQL_ADMIN_PASSWORD: password
      }
    }
  );

  const pool = new Pool({
    host,
    database,
    user,
    password,
    ssl: false,
    max: 2,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000
  });

  try {
    console.log('[migrate] Step 2/3: Applying 002_openai_provider_integration.sql...');
    const migPath = path.resolve(process.cwd(), 'src/db/migrations/002_openai_provider_integration.sql');
    const migSql = fs.readFileSync(migPath, 'utf-8');
    await pool.query(migSql);

    await pool.query(
      `INSERT INTO schema_migrations (version, name, applied_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (version) DO NOTHING`,
      [2, '002_openai_provider_integration', new Date().toISOString()]
    );

    console.log('[migrate] Step 3/3: Verifying public tables...');
    const tablesRes = await pool.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name`
    );
    const tables = tablesRes.rows.map((r) => r.table_name);
    console.log(`[migrate] Verified ${tables.length} tables in public schema:`, tables.join(', '));

    const migRes = await pool.query<{ version: number; name: string; applied_at: string }>(
      'SELECT version, name, applied_at FROM schema_migrations ORDER BY version'
    );
    console.log('[migrate] schema_migrations:', JSON.stringify(migRes.rows));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('[migrate] FAILED:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
