import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type TaggedDatabase = Database.Database & { __resolvedDbPath?: string; __fallbackUsed?: boolean };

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
  },
  {
    version: 2,
    name: '002_openai_provider_integration',
    sql: `
      CREATE TABLE IF NOT EXISTS provider_connections (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        credential_mode TEXT NOT NULL CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
        encrypted_secret TEXT NOT NULL,
        encryption_key_version TEXT NOT NULL,
        key_last4 TEXT NOT NULL DEFAULT '',
        key_fingerprint TEXT NOT NULL DEFAULT '',
        connection_status TEXT NOT NULL CHECK (connection_status IN ('connected', 'invalid', 'revoked', 'expired', 'unconfigured')),
        last_error_code TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_validated_at TEXT,
        revoked_at TEXT,
        UNIQUE (tenant_id, project_id, provider, credential_mode)
      );

      CREATE INDEX IF NOT EXISTS idx_provider_conn_tenant ON provider_connections(tenant_id, project_id);
      CREATE INDEX IF NOT EXISTS idx_provider_conn_project ON provider_connections(project_id, provider, credential_mode);

      CREATE TABLE IF NOT EXISTS provider_usage_events (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        credential_mode TEXT NOT NULL CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        request_status TEXT NOT NULL CHECK (request_status IN ('success', 'error', 'rate_limited', 'timeout', 'rejected')),
        error_code TEXT NOT NULL DEFAULT '',
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        request_id TEXT NOT NULL,
        fallback_used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_provider_usage_tenant_mode ON provider_usage_events(tenant_id, credential_mode, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_provider_usage_project ON provider_usage_events(tenant_id, project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS provider_configurations (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT 'Default OpenAI Stack',
        credential_mode TEXT NOT NULL DEFAULT 'CUSTOMER_BYOK' CHECK (credential_mode IN ('PLATFORM_MANAGED', 'CUSTOMER_BYOK')),
        primary_provider TEXT NOT NULL DEFAULT 'openai',
        primary_model TEXT NOT NULL,
        fallback_provider TEXT NOT NULL DEFAULT 'openai',
        fallback_model TEXT NOT NULL DEFAULT '',
        fallback_enabled INTEGER NOT NULL DEFAULT 0,
        max_output_tokens INTEGER NOT NULL DEFAULT 512,
        temperature REAL NOT NULL DEFAULT 0.2,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_provider_cfg_tenant_proj ON provider_configurations(tenant_id, project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS platform_ai_reservations (
        id TEXT PRIMARY KEY,
        uid TEXT NOT NULL,
        day_key TEXT NOT NULL,
        period_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'released')),
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_platform_ai_res_uid ON platform_ai_reservations(uid, status, day_key, period_key);
    `
  }
];

function initSqliteHandle(targetPath: string): TaggedDatabase {
  if (targetPath !== ':memory:') {
    const dir = path.dirname(path.resolve(targetPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db = new Database(targetPath) as TaggedDatabase;
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  db.__resolvedDbPath = targetPath;
  return db;
}

export function openDatabase(dbPath?: string): Database.Database {
  const requested = dbPath ?? process.env.DATABASE_PATH ?? './data/studio.db';
  if (requested === ':memory:') {
    return initSqliteHandle(':memory:');
  }

  try {
    const db = initSqliteHandle(requested);
    db.__fallbackUsed = false;
    return db;
  } catch (err) {
    const fallbackPath = path.join(os.tmpdir(), 'ai-stack-studio.db');
    console.warn(
      `Unable to open SQLite at "${requested}" (${(err as Error).message}); falling back to "${fallbackPath}".`
    );
    const db = initSqliteHandle(fallbackPath);
    db.__fallbackUsed = true;
    return db;
  }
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
  const tagged = db as TaggedDatabase;
  const dbPath = tagged.__resolvedDbPath || process.env.DATABASE_PATH || './data/studio.db';
  const billingEnv = process.env.BILLING_ENV === 'production' ? 'production' : 'sandbox';
  const allowEphemeral = process.env.ALLOW_EPHEMERAL_SQLITE !== 'false';
  const isDefaultRelativePath =
    Boolean(tagged.__fallbackUsed) || dbPath === './data/studio.db' || dbPath === 'data/studio.db';
  const integrity = db.pragma('integrity_check', { simple: true }) as string;
  const migrationCount = (
    db.prepare('SELECT COUNT(*) as c FROM schema_migrations').get() as { c: number }
  ).c;

  const storageWarning = tagged.__fallbackUsed
    ? `Configured DATABASE_PATH was not writable; running SQLite in temporary storage (${dbPath}).`
    : billingEnv === 'production' && isDefaultRelativePath && !allowEphemeral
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
