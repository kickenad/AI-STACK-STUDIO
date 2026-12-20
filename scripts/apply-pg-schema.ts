import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

async function main() {
  const host = process.env['SQL_HOST'];
  const database = process.env['SQL_DB_NAME'];
  const user = process.env['SQL_ADMIN_USER'] || process.env['SQL_USER'];
  const password = process.env['SQL_ADMIN_PASSWORD'] || process.env['SQL_PASSWORD'];

  if (!host || !database || !user || !password) {
    throw new Error('Missing SQL_HOST, SQL_DB_NAME, SQL_USER, or SQL_PASSWORD.');
  }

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
    console.log('[migrate] Step 1/3: Applying 001_base_schema.sql...');
    const baseSql = fs.readFileSync(
      path.resolve(process.cwd(), 'src/db/migrations/001_base_schema.sql'),
      'utf-8'
    );
    await pool.query(baseSql);

    await pool.query(
      `INSERT INTO schema_migrations (version, name, applied_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (version) DO NOTHING`,
      [1, '001_base_schema', new Date().toISOString()]
    );

    console.log('[migrate] Step 2/3: Applying 002_openai_provider_integration.sql...');
    const mig002Sql = fs.readFileSync(
      path.resolve(process.cwd(), 'src/db/migrations/002_openai_provider_integration.sql'),
      'utf-8'
    );
    await pool.query(mig002Sql);

    await pool.query(
      `INSERT INTO schema_migrations (version, name, applied_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (version) DO NOTHING`,
      [2, '002_openai_provider_integration', new Date().toISOString()]
    );

    console.log('[migrate] Step 3/3: Verifying public tables and ownership...');
    const tablesRes = await pool.query<{ tablename: string; tableowner: string }>(
      `SELECT tablename, tableowner
       FROM pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename`
    );
    console.log(`[migrate] Verified ${tablesRes.rows.length} tables in public schema:`);
    for (const row of tablesRes.rows) {
      console.log(`  - ${row.tablename} (owner: ${row.tableowner})`);
    }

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
