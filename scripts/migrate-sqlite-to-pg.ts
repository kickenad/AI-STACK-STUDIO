import 'dotenv/config';
import SqliteDatabase from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createPool } from '../src/db/index.ts';

export interface MigrationConflict {
  table: string;
  key: string;
  severity: 'hard_conflict' | 'normalized_info';
  reason: string;
  sqliteValue?: unknown;
  postgresValue?: unknown;
}

export interface TableParityEntry {
  table: string;
  sqliteCount: number;
  postgresCount: number;
  matched: boolean;
}

export interface MigrationReport {
  runId: string;
  backupPath: string;
  backupSha256: string;
  integrityCheck: string;
  foreignKeyViolations: number;
  dryRun: boolean;
  status: 'completed' | 'halted_conflict' | 'dry_run_passed';
  phase: string;
  resumedFromRunId?: string;
  haltedConflicts: number;
  conflicts: MigrationConflict[];
  parity: {
    allTablesMatched: boolean;
    tables: TableParityEntry[];
    billingLedgerSumCentsSqlite: number;
    billingLedgerSumCentsPostgres: number;
    usageTotalsSqlite: { diagrams: number; probes: number; failovers: number };
    usageTotalsPostgres: { diagrams: number; probes: number; failovers: number };
    totalsMatched: boolean;
  };
}

const DOMAIN_TABLES = [
  'schema_migrations',
  'subscriptions',
  'webhook_events',
  'billing_ledger',
  'usage_meters',
  'quota_reservations',
  'admin_roles',
  'admin_audit_logs',
  'probe_history',
  'catalog_verifications',
  'support_tickets'
] as const;

export async function runSqliteToPostgresMigration(options: {
  backupPath: string;
  pool?: Pool;
  runId?: string;
  dryRun?: boolean;
  failAtPhase?: 'after_preflight' | 'after_subscriptions';
}): Promise<MigrationReport> {
  const backupPath = options.backupPath;
  if (!fs.existsSync(backupPath)) {
    throw new Error(`BACKUP_NOT_FOUND: "${backupPath}" does not exist.`);
  }

  const backupBytes = fs.readFileSync(backupPath);
  const backupSha256 = crypto.createHash('sha256').update(backupBytes).digest('hex');

  const sqlite = new SqliteDatabase(backupPath, { readonly: true, fileMustExist: true });
  const pool = options.pool ?? createPool();
  const runId = options.runId ?? `mig_${crypto.randomUUID()}`;
  const dryRun = Boolean(options.dryRun);
  const nowIso = new Date().toISOString();

  try {
    const integrityCheck = sqlite.pragma('integrity_check', { simple: true }) as string;
    const fkViolations = sqlite.pragma('foreign_key_check') as unknown[];
    if (integrityCheck !== 'ok' || fkViolations.length > 0) {
      throw new Error(
        `SQLITE_INTEGRITY_FAILED: integrity_check=${integrityCheck}, foreign_key_violations=${fkViolations.length}`
      );
    }

    // Check for an interrupted prior run with the same backupSha256
    const prevRunRes = await pool.query<{ run_id: string; phase: string; status: string }>(
      "SELECT run_id, phase, status FROM migration_runs WHERE backup_sha256 = $1 AND status = 'running' ORDER BY started_at DESC LIMIT 1",
      [backupSha256]
    );
    const resumedFromRunId = prevRunRes.rows[0]?.run_id;

    await pool.query(
      `INSERT INTO migration_runs (run_id, backup_sha256, phase, status, conflict_summary_json, started_at, updated_at)
       VALUES ($1, $2, 'preflight', 'running', '{}', $3, $3)
       ON CONFLICT (run_id) DO UPDATE SET phase = 'preflight', status = 'running', updated_at = $3`,
      [runId, backupSha256, nowIso]
    );

    // Load source rows (read-only)
    const srcSchemaMigrations = sqlite.prepare('SELECT * FROM schema_migrations').all() as Array<Record<string, unknown>>;
    const srcSubscriptions = sqlite.prepare('SELECT * FROM subscriptions').all() as Array<Record<string, unknown>>;
    const srcWebhookEvents = sqlite.prepare('SELECT * FROM webhook_events').all() as Array<Record<string, unknown>>;
    const srcBillingLedger = sqlite.prepare('SELECT * FROM billing_ledger').all() as Array<Record<string, unknown>>;
    const srcUsageMeters = sqlite.prepare('SELECT * FROM usage_meters').all() as Array<Record<string, unknown>>;
    const srcQuotaReservations = sqlite.prepare('SELECT * FROM quota_reservations').all() as Array<Record<string, unknown>>;
    const srcAdminRoles = sqlite.prepare('SELECT * FROM admin_roles').all() as Array<Record<string, unknown>>;
    const srcAuditLogs = sqlite.prepare('SELECT * FROM admin_audit_logs').all() as Array<Record<string, unknown>>;
    const srcProbeHistory = sqlite.prepare('SELECT * FROM probe_history').all() as Array<Record<string, unknown>>;
    const srcCatalogVerifications = sqlite.prepare('SELECT * FROM catalog_verifications').all() as Array<Record<string, unknown>>;
    const srcSupportTickets = sqlite.prepare('SELECT * FROM support_tickets').all() as Array<Record<string, unknown>>;

    // Preflight Conflict Detection
    const conflicts: MigrationConflict[] = [];

    // 1. Check webhook_events payload_hash mismatches
    for (const evt of srcWebhookEvents) {
      const existing = await pool.query<{ payload_hash: string }>(
        'SELECT payload_hash FROM webhook_events WHERE provider = $1 AND event_id = $2',
        [evt.provider, evt.event_id]
      );
      if (existing.rows[0] && existing.rows[0].payload_hash !== evt.payload_hash) {
        conflicts.push({
          table: 'webhook_events',
          key: `${evt.provider}:${evt.event_id}`,
          severity: 'hard_conflict',
          reason: 'Webhook event_id already exists in PostgreSQL with a different payload_hash.',
          sqliteValue: evt.payload_hash,
          postgresValue: existing.rows[0].payload_hash
        });
      }
    }

    // 2. Check subscription_id mapped to different uid
    for (const sub of srcSubscriptions) {
      if (typeof sub.subscription_id === 'string' && sub.subscription_id !== '') {
        const existing = await pool.query<{ uid: string }>(
          'SELECT uid FROM subscriptions WHERE subscription_id = $1 AND uid <> $2',
          [sub.subscription_id, sub.uid]
        );
        if (existing.rows[0]) {
          conflicts.push({
            table: 'subscriptions',
            key: String(sub.subscription_id),
            severity: 'hard_conflict',
            reason: 'subscription_id maps to different uids between SQLite and PostgreSQL.',
            sqliteValue: sub.uid,
            postgresValue: existing.rows[0].uid
          });
        }
      }
    }

    // 3. Check billing_ledger reference_id divergence
    for (const row of srcBillingLedger) {
      if (typeof row.reference_id === 'string' && row.reference_id !== '') {
        const existing = await pool.query<{ uid: string; amount_cents: number }>(
          'SELECT uid, amount_cents FROM billing_ledger WHERE reference_id = $1 AND event_type = $2',
          [row.reference_id, row.event_type]
        );
        if (
          existing.rows[0] &&
          (existing.rows[0].uid !== row.uid || Number(existing.rows[0].amount_cents) !== Number(row.amount_cents))
        ) {
          conflicts.push({
            table: 'billing_ledger',
            key: `${row.reference_id}:${row.event_type}`,
            severity: 'hard_conflict',
            reason: 'Ledger reference_id+event_type diverges on uid or amount_cents.',
            sqliteValue: { uid: row.uid, amount_cents: row.amount_cents },
            postgresValue: existing.rows[0]
          });
        }
      }
    }

    // 4. Identify stale 'reserved' quota_reservations in SQLite snapshot
    for (const qr of srcQuotaReservations) {
      if (qr.status === 'reserved' && typeof qr.expires_at === 'string' && qr.expires_at <= nowIso) {
        conflicts.push({
          table: 'quota_reservations',
          key: String(qr.id),
          severity: 'normalized_info',
          reason: 'Expired in-flight reservation will be normalized deterministically to status=expired.'
        });
      }
    }

    const haltedConflicts = conflicts.filter((c) => c.severity === 'hard_conflict').length;
    if (haltedConflicts > 0) {
      await pool.query(
        `UPDATE migration_runs
         SET status = 'halted_conflict', conflict_summary_json = $1, updated_at = $2
         WHERE run_id = $3`,
        [JSON.stringify(conflicts), new Date().toISOString(), runId]
      );

      return {
        runId,
        backupPath,
        backupSha256,
        integrityCheck,
        foreignKeyViolations: fkViolations.length,
        dryRun,
        status: 'halted_conflict',
        phase: 'preflight',
        resumedFromRunId,
        haltedConflicts,
        conflicts,
        parity: {
          allTablesMatched: false,
          tables: [],
          billingLedgerSumCentsSqlite: 0,
          billingLedgerSumCentsPostgres: 0,
          usageTotalsSqlite: { diagrams: 0, probes: 0, failovers: 0 },
          usageTotalsPostgres: { diagrams: 0, probes: 0, failovers: 0 },
          totalsMatched: false
        }
      };
    }

    if (options.failAtPhase === 'after_preflight') {
      throw new Error('SIMULATED_CRASH_AFTER_PREFLIGHT');
    }

    if (!dryRun) {
      await pool.query(
        "UPDATE migration_runs SET phase = 'copy_tables', conflict_summary_json = $1, updated_at = $2 WHERE run_id = $3",
        [JSON.stringify(conflicts), new Date().toISOString(), runId]
      );

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        for (const r of srcSchemaMigrations) {
          await client.query(
            'INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3) ON CONFLICT (version) DO NOTHING',
            [r.version, r.name, r.applied_at]
          );
        }

        for (const r of srcSubscriptions) {
          await client.query(
            `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             ON CONFLICT (uid) DO UPDATE SET
               email = COALESCE(NULLIF(EXCLUDED.email, ''), subscriptions.email),
               plan = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.plan ELSE subscriptions.plan END,
               billing_cycle = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.billing_cycle ELSE subscriptions.billing_cycle END,
               status = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.status ELSE subscriptions.status END,
               mode = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.mode ELSE subscriptions.mode END,
               provider = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.provider ELSE subscriptions.provider END,
               customer_id = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.customer_id ELSE subscriptions.customer_id END,
               subscription_id = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.subscription_id ELSE subscriptions.subscription_id END,
               current_period_start = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.current_period_start ELSE subscriptions.current_period_start END,
               current_period_end = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.current_period_end ELSE subscriptions.current_period_end END,
               grace_period_ends_at = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.grace_period_ends_at ELSE subscriptions.grace_period_ends_at END,
               cancel_at_period_end = CASE WHEN EXCLUDED.updated_at >= subscriptions.updated_at THEN EXCLUDED.cancel_at_period_end ELSE subscriptions.cancel_at_period_end END,
               updated_at = GREATEST(subscriptions.updated_at, EXCLUDED.updated_at)`,
            [
              r.uid,
              r.email ?? '',
              r.plan ?? 'free',
              r.billing_cycle ?? 'monthly',
              r.status ?? 'free',
              r.mode ?? 'sandbox',
              r.provider ?? 'none',
              r.customer_id ?? '',
              r.subscription_id ?? '',
              r.current_period_start ?? null,
              r.current_period_end ?? null,
              r.grace_period_ends_at ?? null,
              Boolean(r.cancel_at_period_end),
              r.updated_at
            ]
          );
        }

        if (options.failAtPhase === 'after_subscriptions') {
          await client.query('COMMIT');
          throw new Error('SIMULATED_CRASH_AFTER_SUBSCRIPTIONS');
        }

        for (const r of srcWebhookEvents) {
          await client.query(
            `INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (provider, event_id) DO NOTHING`,
            [r.provider, r.event_id, r.event_type, r.payload_hash, r.processed_at]
          );
        }

        for (const r of srcBillingLedger) {
          await client.query(
            `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO NOTHING`,
            [
              r.id,
              r.uid,
              r.event_type,
              r.plan,
              r.billing_cycle,
              Number(r.amount_cents ?? 0),
              r.currency ?? 'USD',
              r.mode ?? 'sandbox',
              r.reference_id ?? '',
              r.created_at
            ]
          );
        }

        for (const r of srcUsageMeters) {
          await client.query(
            `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (uid) DO UPDATE SET
               period_key = CASE WHEN EXCLUDED.updated_at >= usage_meters.updated_at THEN EXCLUDED.period_key ELSE usage_meters.period_key END,
               day_key = CASE WHEN EXCLUDED.updated_at >= usage_meters.updated_at THEN EXCLUDED.day_key ELSE usage_meters.day_key END,
               diagram_generations_used = GREATEST(usage_meters.diagram_generations_used, EXCLUDED.diagram_generations_used),
               health_probes_today = GREATEST(usage_meters.health_probes_today, EXCLUDED.health_probes_today),
               failover_tests_today = GREATEST(usage_meters.failover_tests_today, EXCLUDED.failover_tests_today),
               active_jobs = CASE WHEN EXCLUDED.updated_at >= usage_meters.updated_at THEN EXCLUDED.active_jobs ELSE usage_meters.active_jobs END,
               updated_at = GREATEST(usage_meters.updated_at, EXCLUDED.updated_at)`,
            [
              r.uid,
              r.period_key,
              r.day_key,
              Number(r.diagram_generations_used ?? 0),
              Number(r.health_probes_today ?? 0),
              Number(r.failover_tests_today ?? 0),
              Number(r.active_jobs ?? 0),
              r.updated_at
            ]
          );
        }

        for (const r of srcQuotaReservations) {
          const isStale = r.status === 'reserved' && typeof r.expires_at === 'string' && r.expires_at <= nowIso;
          const nextStatus = isStale ? 'expired' : String(r.status);
          const usageApplied = nextStatus === 'committed';
          const resolvedAt = nextStatus === 'reserved' ? null : nowIso;
          await client.query(
            `INSERT INTO quota_reservations (id, uid, meter_type, units, status, usage_applied, expires_at, resolved_at, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [r.id, r.uid, r.meter_type, Number(r.units ?? 1), nextStatus, usageApplied, r.expires_at, resolvedAt, r.created_at]
          );
        }

        for (const r of srcAdminRoles) {
          const claimSyncStatus = r.revoked_at ? 'pending_revoke' : 'pending_grant';
          await client.query(
            `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at, claim_sync_status, claim_sync_attempts, claim_last_error)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 0, '')
             ON CONFLICT (uid) DO NOTHING`,
            [r.uid, r.email, r.role, r.granted_by, r.granted_at, r.revoked_at ?? null, claimSyncStatus]
          );
        }

        for (const r of srcAuditLogs) {
          await client.query(
            `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              r.id,
              r.actor_uid,
              r.actor_email,
              r.action,
              r.target_uid ?? '',
              r.before_json ?? '{}',
              r.after_json ?? '{}',
              r.ip_hash ?? '',
              r.created_at
            ]
          );
        }

        for (const r of srcProbeHistory) {
          await client.query(
            `INSERT INTO probe_history (id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             ON CONFLICT (id) DO NOTHING`,
            [
              r.id,
              r.provider_id,
              r.uid ?? 'system',
              r.reachability_status,
              r.model_availability,
              r.http_status ?? null,
              r.latency_ms ?? null,
              r.error_code ?? '',
              r.checked_at
            ]
          );
        }

        for (const r of srcCatalogVerifications) {
          await client.query(
            `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (provider_id) DO UPDATE SET
               last_checked_at = CASE WHEN EXCLUDED.last_checked_at >= catalog_verifications.last_checked_at THEN EXCLUDED.last_checked_at ELSE catalog_verifications.last_checked_at END,
               http_status = CASE WHEN EXCLUDED.last_checked_at >= catalog_verifications.last_checked_at THEN EXCLUDED.http_status ELSE catalog_verifications.http_status END,
               latency_ms = CASE WHEN EXCLUDED.last_checked_at >= catalog_verifications.last_checked_at THEN EXCLUDED.latency_ms ELSE catalog_verifications.latency_ms END,
               reachability_state = CASE WHEN EXCLUDED.last_checked_at >= catalog_verifications.last_checked_at THEN EXCLUDED.reachability_state ELSE catalog_verifications.reachability_state END,
               verified_by_uid = CASE WHEN EXCLUDED.last_checked_at >= catalog_verifications.last_checked_at THEN EXCLUDED.verified_by_uid ELSE catalog_verifications.verified_by_uid END`,
            [r.provider_id, r.last_checked_at, r.http_status ?? null, r.latency_ms ?? null, r.reachability_state, r.verified_by_uid]
          );
        }

        for (const r of srcSupportTickets) {
          await client.query(
            `INSERT INTO support_tickets (id, uid, email, subject, message, priority, status, admin_notes, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (id) DO NOTHING`,
            [r.id, r.uid, r.email, r.subject, r.message, r.priority ?? 'normal', r.status ?? 'open', r.admin_notes ?? '', r.created_at, r.updated_at]
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    // Parity Verification across all 11 tables + totals
    const tables: TableParityEntry[] = [];
    for (const table of DOMAIN_TABLES) {
      const sqliteCount = (sqlite.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c;
      const pgRes = await pool.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM ${table}`);
      const postgresCount = Number(pgRes.rows[0]?.c ?? 0);
      tables.push({
        table,
        sqliteCount,
        postgresCount,
        matched: dryRun ? true : postgresCount >= sqliteCount
      });
    }

    const sqliteLedgerSum = (
      sqlite.prepare('SELECT COALESCE(SUM(amount_cents), 0) as total FROM billing_ledger').get() as { total: number }
    ).total;
    const pgLedgerSumRes = await pool.query<{ total: string }>(
      'SELECT COALESCE(SUM(amount_cents), 0)::text AS total FROM billing_ledger'
    );
    const pgLedgerSum = Number(pgLedgerSumRes.rows[0]?.total ?? 0);

    const sqliteUsage = sqlite
      .prepare(
        'SELECT COALESCE(SUM(diagram_generations_used), 0) AS diagrams, COALESCE(SUM(health_probes_today), 0) AS probes, COALESCE(SUM(failover_tests_today), 0) AS failovers FROM usage_meters'
      )
      .get() as { diagrams: number; probes: number; failovers: number };
    const pgUsageRes = await pool.query<{ diagrams: string; probes: string; failovers: string }>(
      'SELECT COALESCE(SUM(diagram_generations_used), 0)::text AS diagrams, COALESCE(SUM(health_probes_today), 0)::text AS probes, COALESCE(SUM(failover_tests_today), 0)::text AS failovers FROM usage_meters'
    );
    const pgUsage = {
      diagrams: Number(pgUsageRes.rows[0]?.diagrams ?? 0),
      probes: Number(pgUsageRes.rows[0]?.probes ?? 0),
      failovers: Number(pgUsageRes.rows[0]?.failovers ?? 0)
    };

    const allTablesMatched = tables.every((t) => t.matched);
    const totalsMatched =
      dryRun ||
      (pgLedgerSum === sqliteLedgerSum &&
        pgUsage.diagrams === sqliteUsage.diagrams &&
        pgUsage.probes === sqliteUsage.probes &&
        pgUsage.failovers === sqliteUsage.failovers);

    const doneIso = new Date().toISOString();
    await pool.query(
      `UPDATE migration_runs
       SET phase = 'verified',
           status = $1,
           conflict_summary_json = $2,
           updated_at = $3,
           completed_at = $4
       WHERE run_id = $5`,
      [
        dryRun ? 'dry_run_passed' : 'completed',
        JSON.stringify(conflicts),
        doneIso,
        dryRun ? null : doneIso,
        runId
      ]
    );

    if (resumedFromRunId) {
      await pool.query(
        "UPDATE migration_runs SET status = 'superseded_resumed', updated_at = $1 WHERE run_id = $2",
        [doneIso, resumedFromRunId]
      );
    }

    return {
      runId,
      backupPath,
      backupSha256,
      integrityCheck,
      foreignKeyViolations: fkViolations.length,
      dryRun,
      status: dryRun ? 'dry_run_passed' : 'completed',
      phase: 'verified',
      resumedFromRunId,
      haltedConflicts: 0,
      conflicts,
      parity: {
        allTablesMatched,
        tables,
        billingLedgerSumCentsSqlite: sqliteLedgerSum,
        billingLedgerSumCentsPostgres: pgLedgerSum,
        usageTotalsSqlite: sqliteUsage,
        usageTotalsPostgres: pgUsage,
        totalsMatched
      }
    };
  } finally {
    sqlite.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const backupPath = args.find((a) => !a.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  if (!backupPath) {
    console.error('Usage: tsx scripts/migrate-sqlite-to-pg.ts <verified-sqlite-backup-path> [--dry-run]');
    process.exit(1);
  }
  const pool = createPool();
  try {
    const report = await runSqliteToPostgresMigration({ backupPath, pool, dryRun });
    console.log(JSON.stringify(report, null, 2));
    if (report.status === 'halted_conflict' || (!dryRun && (!report.parity.allTablesMatched || !report.parity.totalsMatched))) {
      process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
