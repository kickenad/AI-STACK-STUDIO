import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_initial_commercial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS subscriptions (
        uid TEXT PRIMARY KEY,
        email TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
        billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'annual')),
        status TEXT NOT NULL DEFAULT 'free' CHECK (status IN ('free', 'trialing', 'active', 'past_due', 'canceled', 'expired', 'revoked')),
        mode TEXT NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox', 'live')),
        provider TEXT NOT NULL DEFAULT 'none',
        customer_id TEXT NOT NULL DEFAULT '',
        subscription_id TEXT NOT NULL DEFAULT '',
        current_period_start TEXT,
        current_period_end TEXT,
        grace_period_ends_at TEXT,
        cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        provider TEXT NOT NULL,
        event_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        processed_at TEXT NOT NULL,
        PRIMARY KEY (provider, event_id)
      );

      CREATE TABLE IF NOT EXISTS billing_ledger (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        event_type TEXT NOT NULL,
        plan TEXT NOT NULL,
        billing_cycle TEXT NOT NULL,
        amount_cents INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'USD',
        mode TEXT NOT NULL DEFAULT 'sandbox',
        reference_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_billing_ledger_uid ON billing_ledger(uid, created_at DESC);

      CREATE TABLE IF NOT EXISTS usage_meters (
        uid TEXT PRIMARY KEY,
        period_key TEXT NOT NULL,
        day_key TEXT NOT NULL,
        diagram_generations_used INTEGER NOT NULL DEFAULT 0,
        health_probes_today INTEGER NOT NULL DEFAULT 0,
        failover_tests_today INTEGER NOT NULL DEFAULT 0,
        active_jobs INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS quota_reservations (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        meter_type TEXT NOT NULL CHECK (meter_type IN ('diagram', 'probe', 'failover')),
        units INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_quota_res_uid ON quota_reservations(uid, status, expires_at);

      CREATE TABLE IF NOT EXISTS admin_roles (
        uid TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('super_admin', 'billing_admin', 'support_admin')),
        granted_by TEXT NOT NULL,
        granted_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id TEXT PRIMARY KEY,
        actor_uid TEXT NOT NULL,
        actor_email TEXT NOT NULL,
        action TEXT NOT NULL,
        target_uid TEXT NOT NULL DEFAULT '',
        before_json TEXT NOT NULL DEFAULT '{}',
        after_json TEXT NOT NULL DEFAULT '{}',
        ip_hash TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS probe_history (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        uid TEXT NOT NULL DEFAULT 'system',
        reachability_status TEXT NOT NULL,
        model_availability TEXT NOT NULL,
        http_status INTEGER,
        latency_ms INTEGER,
        error_code TEXT NOT NULL DEFAULT '',
        checked_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_probe_provider ON probe_history(provider_id, checked_at DESC);

      CREATE TABLE IF NOT EXISTS catalog_verifications (
        provider_id TEXT PRIMARY KEY,
        last_checked_at TEXT NOT NULL,
        http_status INTEGER,
        latency_ms INTEGER,
        reachability_state TEXT NOT NULL,
        verified_by_uid TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS support_tickets (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        email TEXT NOT NULL,
        subject TEXT NOT NULL,
        message TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'priority')),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved')),
        admin_notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_tickets_uid ON support_tickets(uid, created_at DESC);
    `
  }
];

export function openDatabase(dbPath?: string): Database.Database {
  const resolved = dbPath ?? process.env.DATABASE_PATH ?? './data/studio.db';
  if (resolved !== ':memory:') {
    const dir = path.dirname(path.resolve(resolved));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');

  runMigrations(db);
  return db;
}

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    const tx = db.transaction(() => {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString()
      );
    });
    tx();
  }
}

export function getStorageDiagnostics(db: Database.Database) {
  const dbPath = process.env.DATABASE_PATH || './data/studio.db';
  const billingEnv = process.env.BILLING_ENV === 'production' ? 'production' : 'sandbox';
  const allowEphemeral = process.env.ALLOW_EPHEMERAL_SQLITE !== 'false';
  const isDefaultRelativePath = dbPath === './data/studio.db' || dbPath === 'data/studio.db';
  const integrity = db.pragma('integrity_check', { simple: true }) as string;
  const migrationCount = (
    db.prepare('SELECT COUNT(*) as c FROM schema_migrations').get() as { c: number }
  ).c;

  const storageWarning =
    billingEnv === 'production' && isDefaultRelativePath && !allowEphemeral
      ? 'Production billing requires a persistent volume mounted at DATABASE_PATH.'
      : isDefaultRelativePath
        ? 'Running SQLite at default local path; mount a persistent volume at DATABASE_PATH for production durability.'
        : null;

  return {
    dbPath,
    billingEnv,
    integrityOk: integrity === 'ok',
    migrationCount,
    persistenceMode: isDefaultRelativePath ? 'local_or_ephemeral' : 'configured_path',
    storageWarning
  };
}
