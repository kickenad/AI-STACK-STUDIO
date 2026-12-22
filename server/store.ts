import type Database from 'better-sqlite3';
import SqliteDatabase from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { getStorageDiagnostics as getSqliteStorageDiagnostics, runMigrations as runSqliteMigrations } from './db.ts';
import { createPool, isPostgresConfigured, withTransientPgRetry } from '../src/db/index.ts';
import type {
  CredentialMode,
  ProviderConfigurationRow,
  ProviderConnectionRow,
  ProviderUsageEventRow
} from './providers/types.ts';
import {
  PLAN_MATRIX,
  type BillingCycle,
  type BillingMode,
  type PlanDefinition,
  type PlanId,
  type SubscriptionStatus
} from '../src/shared/plans.ts';

export type MeterType = 'diagram' | 'probe' | 'failover';

export interface EffectiveEntitlements {
  uid: string;
  plan: PlanId;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  mode: BillingMode;
  limits: PlanDefinition;
  currentPeriodEnd: string | null;
  gracePeriodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
  usage: {
    periodKey: string;
    dayKey: string;
    diagramGenerationsUsed: number;
    healthProbesToday: number;
    failoverTestsToday: number;
    activeJobs: number;
  };
}

export interface ReservationResult {
  ok: boolean;
  reservationId?: string;
  httpStatus?: number;
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
}

export interface EffectivePlanState {
  plan: PlanId;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  mode: BillingMode;
  currentPeriodEnd: string | null;
  gracePeriodEndsAt: string | null;
  cancelAtPeriodEnd: boolean;
}

export interface StorageDiagnostics {
  engine: 'postgresql' | 'sqlite';
  dbPath?: string;
  billingEnv: 'sandbox' | 'production';
  integrityOk: boolean;
  migrationCount: number;
  persistenceMode: string;
  storageWarning: string | null;
}

export interface SubscriptionRow {
  uid: string;
  email: string;
  plan: PlanId;
  billing_cycle: BillingCycle;
  status: SubscriptionStatus;
  mode: BillingMode;
  provider: string;
  customer_id: string;
  subscription_id: string;
  current_period_start: string | null;
  current_period_end: string | null;
  grace_period_ends_at: string | null;
  cancel_at_period_end: boolean | number;
  updated_at: string;
}

export interface BillingLedgerRow {
  id: string;
  uid: string;
  event_type: string;
  plan: string;
  billing_cycle: string;
  amount_cents: number;
  currency: string;
  mode: string;
  reference_id: string;
  created_at: string;
}

export interface UsageMeterRow {
  uid: string;
  period_key: string;
  day_key: string;
  diagram_generations_used: number;
  health_probes_today: number;
  failover_tests_today: number;
  active_jobs: number;
  updated_at: string;
}

export interface AdminRoleRow {
  uid: string;
  email: string;
  role: 'super_admin' | 'billing_admin' | 'support_admin';
  granted_by: string;
  granted_at: string;
  revoked_at: string | null;
  claim_sync_status?: string;
  claim_sync_attempts?: number;
  claim_last_error?: string;
  claim_synced_at?: string | null;
  role_version?: number;
  claim_synced_role_version?: number;
}

export interface AuditLogRow {
  id: string;
  actor_uid: string;
  actor_email: string;
  action: string;
  target_uid: string;
  before_json: string;
  after_json: string;
  ip_hash: string;
  created_at: string;
}

export interface ProbeHistoryRow {
  id: string;
  provider_id: string;
  uid: string;
  reachability_status: string;
  model_availability: string;
  http_status: number | null;
  latency_ms: number | null;
  error_code: string;
  checked_at: string;
}

export interface CatalogVerificationRow {
  provider_id: string;
  last_checked_at: string;
  http_status: number | null;
  latency_ms: number | null;
  reachability_state: string;
  verified_by_uid?: string;
}

export interface SupportTicketRow {
  id: string;
  uid: string;
  email: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  admin_notes: string;
  created_at: string;
  updated_at: string;
}

export interface PaddleWebhookInput {
  event_id: string;
  event_type: string;
  occurred_at?: string;
  data?: {
    id?: string;
    customer_id?: string;
    subscription_id?: string;
    status?: string;
    custom_data?: {
      uid?: string;
      email?: string;
      plan?: PlanId;
      billingCycle?: BillingCycle;
    };
    current_billing_period?: {
      starts_at?: string;
      ends_at?: string;
    };
    scheduled_change?: {
      action?: string;
      effective_at?: string;
    } | null;
    totals?: {
      total?: string;
      currency_code?: string;
    };
    action?: string;
    reason?: string;
  };
}


export interface ProviderUsageBucketSummary {
  requests: number;
  successCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ProviderUsageSummary {
  platformManaged: ProviderUsageBucketSummary;
  customerByok: ProviderUsageBucketSummary;
  platformDailyRequestsUsed: number;
  platformMonthlyCostUsd: number;
}

export interface AppStore {
  readonly engine: 'postgresql' | 'sqlite';
  getStorageDiagnostics(billingEnv: 'sandbox' | 'production'): Promise<StorageDiagnostics>;
  exportBackupSqliteBytes(): Promise<Buffer>;
  getCatalogVerifications(): Promise<CatalogVerificationRow[]>;
  upsertCatalogVerification(row: Required<CatalogVerificationRow>): Promise<void>;
  getLatestProbes(): Promise<ProbeHistoryRow[]>;
  insertProbeHistory(row: ProbeHistoryRow): Promise<void>;
  ensureUserSubscriptionRow(uid: string, email: string, mode: 'sandbox' | 'live', nowIso: string): Promise<void>;
  getSubscription(uid: string): Promise<SubscriptionRow | null>;
  getSubscriptionBySubId(subscriptionId: string): Promise<SubscriptionRow | null>;
  updateSubscriptionStatus(
    uid: string,
    patch: {
      status?: string;
      plan?: PlanId;
      cancelAtPeriodEnd?: boolean;
      currentPeriodEnd?: string | null;
      updatedAt: string;
    }
  ): Promise<void>;
  listSubscriptions(limit?: number): Promise<SubscriptionRow[]>;
  getUserBillingLedger(uid: string, limit?: number): Promise<BillingLedgerRow[]>;
  listBillingLedger(limit?: number): Promise<BillingLedgerRow[]>;
  applyPaddleWebhookTx(
    event: PaddleWebhookInput,
    payloadHash: string,
    mode: 'sandbox' | 'live',
    now: Date
  ): Promise<{ duplicate: boolean; applied: boolean; payloadMismatch?: boolean; message: string }>;
  resolveEffectivePlan(uid: string, billingEnv: 'sandbox' | 'production', now?: Date): Promise<EffectivePlanState>;
  getEffectiveEntitlements(uid: string, billingEnv: 'sandbox' | 'production', now?: Date): Promise<EffectiveEntitlements>;
  reserveQuota(
    uid: string,
    meterType: MeterType,
    units: number,
    billingEnv: 'sandbox' | 'production',
    ttlMs?: number,
    now?: Date
  ): Promise<ReservationResult>;
  renewReservation(
    reservationId: string,
    ttlMs?: number,
    now?: Date
  ): Promise<{ renewed: boolean; expiresAt?: string }>;
  commitReservation(
    reservationId: string,
    now?: Date
  ): Promise<{ committed: boolean; alreadyApplied: boolean; expiredBeforeCommit: boolean }>;
  releaseReservation(reservationId: string, now?: Date): Promise<{ released: boolean }>;
  getAdminRole(uid: string): Promise<string | null>;
  getAdminRoleRecord(uid: string): Promise<AdminRoleRow | null>;
  countActiveAdmins(): Promise<number>;
  listActiveAdminRoles(): Promise<AdminRoleRow[]>;
  listPendingAdminClaimSyncs(): Promise<AdminRoleRow[]>;
  bootstrapSuperAdmin(params: {
    uid: string;
    email: string;
    bootstrapEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<{ ok: boolean; status: number; message?: string; role?: string }>;
  upsertAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    role: 'super_admin' | 'billing_admin' | 'support_admin';
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow>;
  revokeAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow | null>;
  updateAdminClaimSync(
    uid: string,
    update: {
      status: 'pending_grant' | 'synced' | 'pending_revoke' | 'failed';
      incrementAttempts?: boolean;
      lastError?: string;
      syncedAt?: string | null;
      expectedRoleVersion?: number;
      syncedRoleVersion?: number;
    }
  ): Promise<boolean>;
  writeAuditLog(params: {
    actorUid: string;
    actorEmail: string;
    action: string;
    targetUid?: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
    now?: Date;
  }): Promise<void>;
  listAuditLogs(limit?: number): Promise<AuditLogRow[]>;
  adminOverrideSubscription(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    plan: PlanId;
    status: string;
    mode: 'sandbox' | 'live';
    ip?: string;
    now?: Date;
  }): Promise<SubscriptionRow>;
  listUserTickets(uid: string, limit?: number): Promise<SupportTicketRow[]>;
  listAllTickets(limit?: number): Promise<SupportTicketRow[]>;
  createTicket(params: {
    id: string;
    uid: string;
    email: string;
    subject: string;
    message: string;
    priority: 'normal' | 'priority';
    nowIso: string;
  }): Promise<SupportTicketRow>;
  updateTicket(params: {
    ticketId: string;
    status: string;
    adminNotes: string;
    actorUid: string;
    actorEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<SupportTicketRow | null>;
  exportUserAccount(uid: string): Promise<{
    subscription: SubscriptionRow | null;
    usage: UsageMeterRow | null;
    ledger: BillingLedgerRow[];
    tickets: SupportTicketRow[];
    probes: Array<{
      provider_id: string;
      reachability_status: string;
      http_status: number | null;
      latency_ms: number | null;
      checked_at: string;
    }>;
  }>;
  deleteUserAccountData(uid: string, anonymizedUid: string): Promise<void>;
  getProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null>;
  findProviderConnectionByProject(
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null>;
  listProviderConnectionsByTenant(tenantId: string): Promise<ProviderConnectionRow[]>;
  upsertProviderConnection(row: ProviderConnectionRow): Promise<void>;
  deleteProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<boolean>;
  insertProviderUsageEvent(row: ProviderUsageEventRow): Promise<void>;
  listProviderUsageEvents(
    tenantId: string,
    options?: { projectId?: string; credentialMode?: CredentialMode; limit?: number }
  ): Promise<ProviderUsageEventRow[]>;
  getProviderUsageSummary(
    tenantId: string,
    options?: { projectId?: string; now?: Date }
  ): Promise<ProviderUsageSummary>;
  listProviderConfigurations(tenantId: string, projectId?: string): Promise<ProviderConfigurationRow[]>;
  upsertProviderConfiguration(row: ProviderConfigurationRow): Promise<void>;
  deleteProviderConfiguration(tenantId: string, configId: string): Promise<boolean>;
  reservePlatformOpenAIUsage(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    estimatedCostUsd?: number,
    ttlMs?: number,
    now?: Date
  ): Promise<ReservationResult>;
  reserveDemoOpenAIUsage(
    dailyRequestLimit: number,
    dailyUsdLimit: number,
    estimatedMaxCostUsd: number,
    ttlMs?: number,
    now?: Date
  ): Promise<ReservationResult>;
  commitPlatformOpenAIReservation(reservationId: string, actualCostUsd: number): Promise<void>;
  releasePlatformOpenAIReservation(reservationId: string): Promise<void>;
}

function getDateKeys(now = new Date()) {
  const nowIso = now.toISOString();
  return {
    nowIso,
    periodKey: nowIso.slice(0, 7),
    dayKey: nowIso.slice(0, 10)
  };
}

function hashIp(ip?: string): string {
  return ip ? crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16) : '';
}

function evaluatePlanExpiryState(
  row: SubscriptionRow | undefined | null,
  billingEnv: 'sandbox' | 'production',
  now: Date
): { effective: EffectivePlanState; shouldDowngradeToExpired: boolean } {
  if (!row) {
    return {
      effective: {
        plan: 'free',
        billingCycle: 'monthly',
        status: 'free',
        mode: 'sandbox',
        currentPeriodEnd: null,
        gracePeriodEndsAt: null,
        cancelAtPeriodEnd: false
      },
      shouldDowngradeToExpired: false
    };
  }

  if (billingEnv === 'production' && row.mode === 'sandbox') {
    return {
      effective: {
        plan: 'free',
        billingCycle: 'monthly',
        status: 'free',
        mode: 'live',
        currentPeriodEnd: null,
        gracePeriodEndsAt: null,
        cancelAtPeriodEnd: false
      },
      shouldDowngradeToExpired: false
    };
  }

  const nowMs = now.getTime();
  let effectiveStatus = row.status;
  let effectivePlan: PlanId = row.plan;
  let shouldDowngradeToExpired = false;

  if (effectiveStatus === 'revoked' || effectiveStatus === 'expired') {
    effectivePlan = 'free';
  } else if (effectiveStatus === 'past_due') {
    const graceMs = row.grace_period_ends_at ? Date.parse(row.grace_period_ends_at) : 0;
    if (!graceMs || nowMs > graceMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      shouldDowngradeToExpired = true;
    }
  } else if (effectiveStatus === 'canceled') {
    const endMs = row.current_period_end ? Date.parse(row.current_period_end) : 0;
    if (!endMs || nowMs > endMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      shouldDowngradeToExpired = true;
    }
  } else if ((effectiveStatus === 'active' || effectiveStatus === 'trialing') && row.current_period_end) {
    const endMs = Date.parse(row.current_period_end);
    if (Boolean(row.cancel_at_period_end) && endMs && nowMs > endMs) {
      effectiveStatus = 'expired';
      effectivePlan = 'free';
      shouldDowngradeToExpired = true;
    }
  }

  return {
    effective: {
      plan: effectivePlan,
      billingCycle: row.billing_cycle,
      status: effectiveStatus,
      mode: row.mode,
      currentPeriodEnd: row.current_period_end,
      gracePeriodEndsAt: row.grace_period_ends_at,
      cancelAtPeriodEnd: Boolean(row.cancel_at_period_end)
    },
    shouldDowngradeToExpired
  };
}

function getMeterColumn(meterType: MeterType): 'diagram_generations_used' | 'health_probes_today' | 'failover_tests_today' {
  if (meterType === 'diagram') return 'diagram_generations_used';
  if (meterType === 'probe') return 'health_probes_today';
  return 'failover_tests_today';
}

export class PostgresStore implements AppStore {
  readonly engine = 'postgresql' as const;

  private async runQuery<T>(fn: (pool: ReturnType<typeof createPool>) => Promise<T>): Promise<T> {
    const pool = createPool();
    return withTransientPgRetry(() => fn(pool), { maxAttempts: 2 });
  }

  private async runTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const pool = createPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async getStorageDiagnostics(billingEnv: 'sandbox' | 'production'): Promise<StorageDiagnostics> {
    try {
      const pool = createPool();
      const res = await withTransientPgRetry(
        () => pool.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM schema_migrations'),
        { maxAttempts: 2 }
      );
      const migrationCount = Number(res.rows[0]?.c ?? 0);
      return {
        engine: 'postgresql',
        billingEnv,
        integrityOk: true,
        migrationCount,
        persistenceMode: 'cloudsql_postgresql',
        storageWarning: null
      };
    } catch {
      return {
        engine: 'postgresql',
        billingEnv,
        integrityOk: false,
        migrationCount: 0,
        persistenceMode: 'cloudsql_postgresql',
        storageWarning: 'Cloud SQL PostgreSQL connectivity check did not complete cleanly.'
      };
    }
  }

  async exportBackupSqliteBytes(): Promise<Buffer> {
    const pool = createPool();
    const client = await pool.connect();
    const tmpFile = path.join(os.tmpdir(), `ai-stack-studio-pg-export-${Date.now()}.db`);
    let sqliteDb: Database.Database | null = null;

    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const schemaMigrationsRes = await client.query('SELECT * FROM schema_migrations');
      const subscriptionsRes = await client.query('SELECT * FROM subscriptions');
      const webhookEventsRes = await client.query('SELECT * FROM webhook_events');
      const billingLedgerRes = await client.query('SELECT * FROM billing_ledger');
      const usageMetersRes = await client.query('SELECT * FROM usage_meters');
      const quotaReservationsRes = await client.query('SELECT * FROM quota_reservations');
      const adminRolesRes = await client.query('SELECT * FROM admin_roles');
      const adminAuditLogsRes = await client.query('SELECT * FROM admin_audit_logs');
      const probeHistoryRes = await client.query('SELECT * FROM probe_history');
      const catalogVerificationsRes = await client.query('SELECT * FROM catalog_verifications');
      const supportTicketsRes = await client.query('SELECT * FROM support_tickets');
      await client.query('COMMIT');

      sqliteDb = new SqliteDatabase(tmpFile);
      runSqliteMigrations(sqliteDb);

      const writeAll = sqliteDb.transaction(() => {
        sqliteDb!.prepare('DELETE FROM schema_migrations').run();
        for (const r of schemaMigrationsRes.rows) {
          sqliteDb!
            .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
            .run(r.version, r.name, r.applied_at);
        }
        for (const r of subscriptionsRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.uid,
              r.email,
              r.plan,
              r.billing_cycle,
              r.status,
              r.mode,
              r.provider,
              r.customer_id,
              r.subscription_id,
              r.current_period_start,
              r.current_period_end,
              r.grace_period_ends_at,
              r.cancel_at_period_end ? 1 : 0,
              r.updated_at
            );
        }
        for (const r of webhookEventsRes.rows) {
          sqliteDb!
            .prepare(
              'INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run(r.provider, r.event_id, r.event_type, r.payload_hash, r.processed_at);
        }
        for (const r of billingLedgerRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.id,
              r.uid,
              r.event_type,
              r.plan,
              r.billing_cycle,
              r.amount_cents,
              r.currency,
              r.mode,
              r.reference_id,
              r.created_at
            );
        }
        for (const r of usageMetersRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.uid,
              r.period_key,
              r.day_key,
              r.diagram_generations_used,
              r.health_probes_today,
              r.failover_tests_today,
              r.active_jobs,
              r.updated_at
            );
        }
        for (const r of quotaReservationsRes.rows) {
          const sqliteStatus = r.status === 'expired' ? 'released' : r.status;
          sqliteDb!
            .prepare(
              'INSERT INTO quota_reservations (id, uid, meter_type, units, status, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
            )
            .run(r.id, r.uid, r.meter_type, r.units, sqliteStatus, r.expires_at, r.created_at);
        }
        for (const r of adminRolesRes.rows) {
          sqliteDb!
            .prepare(
              'INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(r.uid, r.email, r.role, r.granted_by, r.granted_at, r.revoked_at);
        }
        for (const r of adminAuditLogsRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.id,
              r.actor_uid,
              r.actor_email,
              r.action,
              r.target_uid,
              r.before_json,
              r.after_json,
              r.ip_hash,
              r.created_at
            );
        }
        for (const r of probeHistoryRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO probe_history (id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.id,
              r.provider_id,
              r.uid,
              r.reachability_status,
              r.model_availability,
              r.http_status,
              r.latency_ms,
              r.error_code,
              r.checked_at
            );
        }
        for (const r of catalogVerificationsRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.provider_id,
              r.last_checked_at,
              r.http_status,
              r.latency_ms,
              r.reachability_state,
              r.verified_by_uid
            );
        }
        for (const r of supportTicketsRes.rows) {
          sqliteDb!
            .prepare(
              `INSERT INTO support_tickets (id, uid, email, subject, message, priority, status, admin_notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              r.id,
              r.uid,
              r.email,
              r.subject,
              r.message,
              r.priority,
              r.status,
              r.admin_notes,
              r.created_at,
              r.updated_at
            );
        }
      });

      writeAll();
      sqliteDb.pragma('wal_checkpoint(TRUNCATE)');
      sqliteDb.close();
      sqliteDb = null;

      return fs.readFileSync(tmpFile);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      if (sqliteDb) {
        try {
          sqliteDb.close();
        } catch {
          // ignore close errors during cleanup
        }
      }
      client.release();
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(`${tmpFile}${suffix}`)) {
          fs.unlinkSync(`${tmpFile}${suffix}`);
        }
      }
    }
  }

  async getCatalogVerifications(): Promise<CatalogVerificationRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<CatalogVerificationRow>(
        'SELECT provider_id, last_checked_at, http_status, latency_ms, reachability_state FROM catalog_verifications'
      )
    );
    return res.rows;
  }

  async upsertCatalogVerification(row: Required<CatalogVerificationRow>): Promise<void> {
    const pool = createPool();
    await withTransientPgRetry(() =>
      pool.query(
        `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (provider_id) DO UPDATE SET
           last_checked_at = EXCLUDED.last_checked_at,
           http_status = EXCLUDED.http_status,
           latency_ms = EXCLUDED.latency_ms,
           reachability_state = EXCLUDED.reachability_state,
           verified_by_uid = EXCLUDED.verified_by_uid`,
        [row.provider_id, row.last_checked_at, row.http_status, row.latency_ms, row.reachability_state, row.verified_by_uid]
      )
    );
  }

  async getLatestProbes(): Promise<ProbeHistoryRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<ProbeHistoryRow>(
        `SELECT DISTINCT ON (provider_id) id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at
         FROM probe_history
         ORDER BY provider_id, checked_at DESC`
      )
    );
    return res.rows;
  }

  async insertProbeHistory(row: ProbeHistoryRow): Promise<void> {
    const pool = createPool();
    await withTransientPgRetry(() =>
      pool.query(
        `INSERT INTO probe_history (id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          row.id,
          row.provider_id,
          row.uid,
          row.reachability_status,
          row.model_availability,
          row.http_status,
          row.latency_ms,
          row.error_code,
          row.checked_at
        ]
      )
    );
  }

  async ensureUserSubscriptionRow(uid: string, email: string, mode: 'sandbox' | 'live', nowIso: string): Promise<void> {
    const pool = createPool();
    await withTransientPgRetry(() =>
      pool.query(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, updated_at)
         VALUES ($1, $2, 'free', 'monthly', 'free', $3, 'none', $4)
         ON CONFLICT (uid) DO UPDATE SET
           email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE subscriptions.email END`,
        [uid, email, mode, nowIso]
      )
    );
  }

  async getSubscription(uid: string): Promise<SubscriptionRow | null> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SubscriptionRow>('SELECT * FROM subscriptions WHERE uid = $1', [uid])
    );
    return res.rows[0] ?? null;
  }

  async getSubscriptionBySubId(subscriptionId: string): Promise<SubscriptionRow | null> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SubscriptionRow>('SELECT * FROM subscriptions WHERE subscription_id = $1 LIMIT 1', [subscriptionId])
    );
    return res.rows[0] ?? null;
  }

  async updateSubscriptionStatus(
    uid: string,
    patch: {
      status?: string;
      plan?: PlanId;
      cancelAtPeriodEnd?: boolean;
      currentPeriodEnd?: string | null;
      updatedAt: string;
    }
  ): Promise<void> {
    const pool = createPool();
    await withTransientPgRetry(() =>
      pool.query(
        `UPDATE subscriptions
         SET status = COALESCE($1, status),
             plan = COALESCE($2, plan),
             cancel_at_period_end = COALESCE($3, cancel_at_period_end),
             current_period_end = COALESCE($4, current_period_end),
             updated_at = $5
         WHERE uid = $6`,
        [
          patch.status ?? null,
          patch.plan ?? null,
          patch.cancelAtPeriodEnd ?? null,
          patch.currentPeriodEnd ?? null,
          patch.updatedAt,
          uid
        ]
      )
    );
  }

  async listSubscriptions(limit = 100): Promise<SubscriptionRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SubscriptionRow>('SELECT * FROM subscriptions ORDER BY updated_at DESC LIMIT $1', [limit])
    );
    return res.rows;
  }

  async getUserBillingLedger(uid: string, limit = 20): Promise<BillingLedgerRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<BillingLedgerRow>(
        'SELECT * FROM billing_ledger WHERE uid = $1 ORDER BY created_at DESC LIMIT $2',
        [uid, limit]
      )
    );
    return res.rows;
  }

  async listBillingLedger(limit = 50): Promise<BillingLedgerRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<BillingLedgerRow>('SELECT * FROM billing_ledger ORDER BY created_at DESC LIMIT $1', [limit])
    );
    return res.rows;
  }

  async applyPaddleWebhookTx(
    event: PaddleWebhookInput,
    payloadHash: string,
    mode: 'sandbox' | 'live',
    now: Date
  ): Promise<{ duplicate: boolean; applied: boolean; payloadMismatch?: boolean; message: string }> {
    const nowIso = now.toISOString();
    return withTransientPgRetry(() =>
      this.runTx(async (client) => {
        const insertedEvent = await client.query<{ event_id: string }>(
          `INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at)
           VALUES ('paddle', $1, $2, $3, $4)
           ON CONFLICT (provider, event_id) DO NOTHING
           RETURNING event_id`,
          [event.event_id, event.event_type, payloadHash, nowIso]
        );

        if (insertedEvent.rowCount === 0) {
          const existing = await client.query<{ payload_hash: string }>(
            'SELECT payload_hash FROM webhook_events WHERE provider = $1 AND event_id = $2',
            ['paddle', event.event_id]
          );
          const payloadMismatch = Boolean(existing.rows[0] && existing.rows[0].payload_hash !== payloadHash);
          return {
            duplicate: true,
            applied: false,
            payloadMismatch,
            message: payloadMismatch
              ? 'Duplicate event_id with divergent payload hash ignored.'
              : 'Duplicate event already processed.'
          };
        }

        const data = event.data ?? {};
        let uid = data.custom_data?.uid ?? '';
        const subscriptionId = data.subscription_id || data.id || '';

        if (!uid && subscriptionId) {
          const matched = await client.query<{ uid: string }>(
            'SELECT uid FROM subscriptions WHERE subscription_id = $1 LIMIT 1',
            [subscriptionId]
          );
          if (matched.rows[0]) uid = matched.rows[0].uid;
        }

        if (!uid) {
          return { duplicate: false, applied: false, message: 'No matching user uid for webhook event.' };
        }

        const email = data.custom_data?.email ?? '';
        const plan: PlanId = data.custom_data?.plan === 'team' ? 'team' : data.custom_data?.plan === 'pro' ? 'pro' : 'pro';
        const cycle: BillingCycle = data.custom_data?.billingCycle === 'annual' ? 'annual' : 'monthly';
        const periodStart = data.current_billing_period?.starts_at ?? nowIso;
        const periodEnd =
          data.current_billing_period?.ends_at ??
          new Date(now.getTime() + (cycle === 'annual' ? 365 : 30) * 86_400_000).toISOString();

        switch (event.event_type) {
          case 'subscription.activated':
          case 'subscription.created':
          case 'subscription.updated': {
            const cancelAtEnd = data.scheduled_change?.action === 'cancel';
            const status = data.status === 'trialing' ? 'trialing' : data.status === 'past_due' ? 'past_due' : 'active';
            const graceEnd =
              status === 'past_due' ? new Date(now.getTime() + 3 * 86_400_000).toISOString() : null;

            await client.query(
              `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, 'paddle', $7, $8, $9, $10, $11, $12, $13)
               ON CONFLICT (uid) DO UPDATE SET
                 email = COALESCE(NULLIF(EXCLUDED.email, ''), subscriptions.email),
                 plan = EXCLUDED.plan,
                 billing_cycle = EXCLUDED.billing_cycle,
                 status = EXCLUDED.status,
                 mode = EXCLUDED.mode,
                 provider = 'paddle',
                 customer_id = COALESCE(NULLIF(EXCLUDED.customer_id, ''), subscriptions.customer_id),
                 subscription_id = COALESCE(NULLIF(EXCLUDED.subscription_id, ''), subscriptions.subscription_id),
                 current_period_start = EXCLUDED.current_period_start,
                 current_period_end = EXCLUDED.current_period_end,
                 grace_period_ends_at = EXCLUDED.grace_period_ends_at,
                 cancel_at_period_end = EXCLUDED.cancel_at_period_end,
                 updated_at = EXCLUDED.updated_at`,
              [
                uid,
                email,
                plan,
                cycle,
                status,
                mode,
                data.customer_id ?? '',
                subscriptionId,
                periodStart,
                periodEnd,
                graceEnd,
                cancelAtEnd,
                nowIso
              ]
            );

            const def = PLAN_MATRIX[plan];
            const amountCents = (cycle === 'annual' ? def.annualPriceUsd : def.monthlyPriceUsd) * 100;
            await client.query(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, 'USD', $7, $8, $9)
               ON CONFLICT (reference_id, event_type) WHERE reference_id <> '' DO NOTHING`,
              [crypto.randomUUID(), uid, event.event_type, plan, cycle, amountCents, mode, event.event_id, nowIso]
            );

            return { duplicate: false, applied: true, message: `Updated subscription (${plan}, ${status}).` };
          }

          case 'subscription.past_due': {
            const graceEnd = new Date(now.getTime() + 3 * 86_400_000).toISOString();
            await client.query(
              `UPDATE subscriptions
               SET status = 'past_due', grace_period_ends_at = $1, updated_at = $2
               WHERE uid = $3`,
              [graceEnd, nowIso, uid]
            );
            return { duplicate: false, applied: true, message: 'Marked subscription past_due with 3-day grace window.' };
          }

          case 'subscription.canceled': {
            await client.query(
              `UPDATE subscriptions
               SET status = 'canceled', cancel_at_period_end = true, updated_at = $1
               WHERE uid = $2`,
              [nowIso, uid]
            );
            return { duplicate: false, applied: true, message: 'Subscription canceled at period end.' };
          }

          case 'transaction.refunded': {
            const currentSub = await client.query<{ plan: PlanId; billing_cycle: BillingCycle }>(
              'SELECT plan, billing_cycle FROM subscriptions WHERE uid = $1',
              [uid]
            );
            const refundedCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
            await client.query(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES ($1, $2, 'transaction.refunded', $3, $4, $5, 'USD', $6, $7, $8)
               ON CONFLICT (reference_id, event_type) WHERE reference_id <> '' DO NOTHING`,
              [
                crypto.randomUUID(),
                uid,
                currentSub.rows[0]?.plan ?? 'free',
                currentSub.rows[0]?.billing_cycle ?? 'monthly',
                refundedCents,
                mode,
                event.event_id,
                nowIso
              ]
            );
            await client.query(
              `UPDATE subscriptions
               SET plan = 'free', status = 'canceled', cancel_at_period_end = false, updated_at = $1
               WHERE uid = $2`,
              [nowIso, uid]
            );
            return { duplicate: false, applied: true, message: 'Refund logged and entitlements downgraded to Free.' };
          }

          case 'adjustment.created': {
            const action = data.action ?? 'chargeback';
            const isChargeback = action === 'chargeback' || action === 'reversal';
            const amountCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
            await client.query(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES ($1, $2, $3, 'free', 'monthly', $4, 'USD', $5, $6, $7)
               ON CONFLICT (reference_id, event_type) WHERE reference_id <> '' DO NOTHING`,
              [crypto.randomUUID(), uid, `adjustment.${action}`, amountCents, mode, event.event_id, nowIso]
            );
            if (isChargeback) {
              await client.query(
                `UPDATE subscriptions
                 SET plan = 'free', status = 'revoked', cancel_at_period_end = false, updated_at = $1
                 WHERE uid = $2`,
                [nowIso, uid]
              );
            }
            return { duplicate: false, applied: true, message: `Adjustment (${action}) processed.` };
          }

          default:
            return { duplicate: false, applied: false, message: `Ignored unhandled Paddle event ${event.event_type}.` };
        }
      })
    );
  }

  private async ensureAndLockUsageRow(client: PoolClient, uid: string, now: Date) {
    const { nowIso, periodKey, dayKey } = getDateKeys(now);
    await client.query(
      `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
       VALUES ($1, $2, $3, 0, 0, 0, 0, $4)
       ON CONFLICT (uid) DO NOTHING`,
      [uid, periodKey, dayKey, nowIso]
    );

    const locked = await client.query<UsageMeterRow>(
      'SELECT * FROM usage_meters WHERE uid = $1 FOR UPDATE',
      [uid]
    );
    const row = locked.rows[0];

    let diagrams = row.diagram_generations_used;
    let probes = row.health_probes_today;
    let failovers = row.failover_tests_today;
    let changed = false;

    if (row.period_key !== periodKey) {
      diagrams = 0;
      changed = true;
    }
    if (row.day_key !== dayKey) {
      probes = 0;
      failovers = 0;
      changed = true;
    }

    if (changed) {
      await client.query(
        `UPDATE usage_meters
         SET period_key = $1, day_key = $2, diagram_generations_used = $3, health_probes_today = $4, failover_tests_today = $5, updated_at = $6
         WHERE uid = $7`,
        [periodKey, dayKey, diagrams, probes, failovers, nowIso, uid]
      );
    }

    return {
      periodKey,
      dayKey,
      diagramGenerationsUsed: diagrams,
      healthProbesToday: probes,
      failoverTestsToday: failovers,
      activeJobs: row.active_jobs
    };
  }

  private async resolveEffectivePlanWithClient(
    client: PoolClient,
    uid: string,
    billingEnv: 'sandbox' | 'production',
    now: Date
  ): Promise<EffectivePlanState> {
    const res = await client.query<SubscriptionRow>('SELECT * FROM subscriptions WHERE uid = $1', [uid]);
    const { effective, shouldDowngradeToExpired } = evaluatePlanExpiryState(res.rows[0], billingEnv, now);
    if (shouldDowngradeToExpired) {
      await client.query(
        "UPDATE subscriptions SET status = 'expired', plan = 'free', updated_at = $1 WHERE uid = $2",
        [now.toISOString(), uid]
      );
    }
    return effective;
  }

  async resolveEffectivePlan(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    now = new Date()
  ): Promise<EffectivePlanState> {
    return withTransientPgRetry(() =>
      this.runTx((client) => this.resolveEffectivePlanWithClient(client, uid, billingEnv, now))
    );
  }

  async getEffectiveEntitlements(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    now = new Date()
  ): Promise<EffectiveEntitlements> {
    return withTransientPgRetry(() =>
      this.runTx(async (client) => {
        const sub = await this.resolveEffectivePlanWithClient(client, uid, billingEnv, now);
        const usage = await this.ensureAndLockUsageRow(client, uid, now);
        return {
          uid,
          plan: sub.plan,
          billingCycle: sub.billingCycle,
          status: sub.status,
          mode: sub.mode,
          limits: PLAN_MATRIX[sub.plan],
          currentPeriodEnd: sub.currentPeriodEnd,
          gracePeriodEndsAt: sub.gracePeriodEndsAt,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          usage
        };
      })
    );
  }

  async reserveQuota(
    uid: string,
    meterType: MeterType,
    units: number,
    billingEnv: 'sandbox' | 'production',
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    const reservationId = crypto.randomUUID();
    return withTransientPgRetry(() =>
      this.runTx(async (client) => {
        const { nowIso } = getDateKeys(now);
        const sub = await this.resolveEffectivePlanWithClient(client, uid, billingEnv, now);
        const limits = PLAN_MATRIX[sub.plan];
        const usage = await this.ensureAndLockUsageRow(client, uid, now);

        // Idempotent retry check if a previous attempt already committed this reservationId
        const existingSelf = await client.query<{ id: string }>(
          'SELECT id FROM quota_reservations WHERE id = $1',
          [reservationId]
        );
        if (existingSelf.rowCount && existingSelf.rowCount > 0) {
          return { ok: true, reservationId };
        }

        // Sweep expired reservations cleanly into distinct 'expired' state
        await client.query(
          `UPDATE quota_reservations
           SET status = 'expired', resolved_at = $1
           WHERE uid = $2 AND status = 'reserved' AND expires_at <= $1`,
          [nowIso, uid]
        );

        const activeRes = await client.query<{ active_count: string; reserved_units: string }>(
          `SELECT COUNT(*)::text AS active_count,
                  COALESCE(SUM(CASE WHEN meter_type = $1 THEN units ELSE 0 END), 0)::text AS reserved_units
           FROM quota_reservations
           WHERE uid = $2 AND status = 'reserved'`,
          [meterType, uid]
        );
        const activeCount = Number(activeRes.rows[0]?.active_count ?? 0);
        const reservedUnits = Number(activeRes.rows[0]?.reserved_units ?? 0);

        if (activeCount >= limits.maxConcurrentJobs) {
          return {
            ok: false,
            httpStatus: 429,
            errorCode: 'CONCURRENCY_LIMIT_REACHED',
            message: `Concurrency limit (${limits.maxConcurrentJobs}) reached for ${limits.name} plan.`,
            retryAfterSeconds: 3
          };
        }

        const used =
          meterType === 'diagram'
            ? usage.diagramGenerationsUsed
            : meterType === 'probe'
              ? usage.healthProbesToday
              : usage.failoverTestsToday;

        const maxAllowed =
          meterType === 'diagram'
            ? limits.monthlyDiagrams
            : meterType === 'probe'
              ? limits.dailyProbes
              : limits.dailyFailoverTests;

        if (used + reservedUnits + units > maxAllowed) {
          return {
            ok: false,
            httpStatus: 402,
            errorCode: 'QUOTA_EXCEEDED',
            message: `${limits.name} plan ${meterType} quota (${maxAllowed}) exhausted. Upgrade your plan for higher limits.`
          };
        }

        const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
        await client.query(
          `INSERT INTO quota_reservations (id, uid, meter_type, units, status, usage_applied, expires_at, created_at)
           VALUES ($1, $2, $3, $4, 'reserved', false, $5, $6)`,
          [reservationId, uid, meterType, units, expiresAt, nowIso]
        );

        await client.query('UPDATE usage_meters SET active_jobs = $1, updated_at = $2 WHERE uid = $3', [
          activeCount + 1,
          nowIso,
          uid
        ]);

        return { ok: true, reservationId };
      })
    );
  }

  async renewReservation(
    reservationId: string,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<{ renewed: boolean; expiresAt?: string }> {
    const pool = createPool();
    const { nowIso } = getDateKeys(now);
    const nextExpiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const res = await withTransientPgRetry(() =>
      pool.query<{ id: string }>(
        `UPDATE quota_reservations
         SET expires_at = $1, last_renewed_at = $2
         WHERE id = $3 AND status = 'reserved'
         RETURNING id`,
        [nextExpiresAt, nowIso, reservationId]
      )
    );
    return {
      renewed: (res.rowCount ?? 0) > 0,
      expiresAt: (res.rowCount ?? 0) > 0 ? nextExpiresAt : undefined
    };
  }

  async commitReservation(
    reservationId: string,
    now = new Date()
  ): Promise<{ committed: boolean; alreadyApplied: boolean; expiredBeforeCommit: boolean }> {
    const { nowIso } = getDateKeys(now);
    return withTransientPgRetry(() =>
      this.runTx(async (client) => {
        const lookup = await client.query<{ uid: string; status: string; usage_applied: boolean }>(
          'SELECT uid, status, usage_applied FROM quota_reservations WHERE id = $1',
          [reservationId]
        );
        const initial = lookup.rows[0];
        if (!initial) {
          return { committed: false, alreadyApplied: false, expiredBeforeCommit: false };
        }
        if (initial.usage_applied) {
          return { committed: false, alreadyApplied: true, expiredBeforeCommit: false };
        }

        // Strict lock order: usage_meters(uid) FIRST, then quota_reservations(id)
        await this.ensureAndLockUsageRow(client, initial.uid, now);
        const lockedRes = await client.query<{
          id: string;
          uid: string;
          meter_type: MeterType;
          units: number;
          status: string;
          usage_applied: boolean;
        }>('SELECT id, uid, meter_type, units, status, usage_applied FROM quota_reservations WHERE id = $1 FOR UPDATE', [
          reservationId
        ]);
        const row = lockedRes.rows[0];
        if (!row) {
          return { committed: false, alreadyApplied: false, expiredBeforeCommit: false };
        }
        if (row.usage_applied) {
          return { committed: false, alreadyApplied: true, expiredBeforeCommit: false };
        }
        if (row.status !== 'reserved' && row.status !== 'expired') {
          return { committed: false, alreadyApplied: false, expiredBeforeCommit: false };
        }

        const expiredBeforeCommit = row.status === 'expired';
        const updated = await client.query<{ id: string }>(
          `UPDATE quota_reservations
           SET status = 'committed', usage_applied = true, resolved_at = $1
           WHERE id = $2 AND status IN ('reserved', 'expired') AND usage_applied = false
           RETURNING id`,
          [nowIso, reservationId]
        );
        if ((updated.rowCount ?? 0) === 0) {
          return { committed: false, alreadyApplied: true, expiredBeforeCommit };
        }

        const col = getMeterColumn(row.meter_type);
        const activeRes = await client.query<{ active_count: string }>(
          "SELECT COUNT(*)::text AS active_count FROM quota_reservations WHERE uid = $1 AND status = 'reserved'",
          [row.uid]
        );
        const activeCount = Number(activeRes.rows[0]?.active_count ?? 0);

        await client.query(
          `UPDATE usage_meters
           SET ${col} = ${col} + $1,
               active_jobs = $2,
               updated_at = $3
           WHERE uid = $4`,
          [row.units, activeCount, nowIso, row.uid]
        );

        return { committed: true, alreadyApplied: false, expiredBeforeCommit };
      })
    );
  }

  async releaseReservation(reservationId: string, now = new Date()): Promise<{ released: boolean }> {
    const { nowIso } = getDateKeys(now);
    return withTransientPgRetry(() =>
      this.runTx(async (client) => {
        const lookup = await client.query<{ uid: string }>(
          'SELECT uid FROM quota_reservations WHERE id = $1',
          [reservationId]
        );
        const initial = lookup.rows[0];
        if (!initial) return { released: false };

        await this.ensureAndLockUsageRow(client, initial.uid, now);
        const updated = await client.query<{ id: string }>(
          `UPDATE quota_reservations
           SET status = 'released', resolved_at = $1
           WHERE id = $2 AND status = 'reserved' AND usage_applied = false
           RETURNING id`,
          [nowIso, reservationId]
        );
        if ((updated.rowCount ?? 0) === 0) {
          return { released: false };
        }

        const activeRes = await client.query<{ active_count: string }>(
          "SELECT COUNT(*)::text AS active_count FROM quota_reservations WHERE uid = $1 AND status = 'reserved'",
          [initial.uid]
        );
        const activeCount = Number(activeRes.rows[0]?.active_count ?? 0);
        await client.query('UPDATE usage_meters SET active_jobs = $1, updated_at = $2 WHERE uid = $3', [
          activeCount,
          nowIso,
          initial.uid
        ]);
        return { released: true };
      })
    );
  }

  async getAdminRole(uid: string): Promise<string | null> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<{ role: string }>(
        'SELECT role FROM admin_roles WHERE uid = $1 AND revoked_at IS NULL',
        [uid]
      )
    );
    return res.rows[0]?.role ?? null;
  }

  async getAdminRoleRecord(uid: string): Promise<AdminRoleRow | null> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<AdminRoleRow>('SELECT * FROM admin_roles WHERE uid = $1', [uid])
    );
    return res.rows[0] ?? null;
  }

  async countActiveAdmins(): Promise<number> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM admin_roles WHERE revoked_at IS NULL')
    );
    return Number(res.rows[0]?.c ?? 0);
  }

  async listActiveAdminRoles(): Promise<AdminRoleRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<AdminRoleRow>('SELECT * FROM admin_roles WHERE revoked_at IS NULL ORDER BY granted_at DESC')
    );
    return res.rows;
  }

  async listPendingAdminClaimSyncs(): Promise<AdminRoleRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<AdminRoleRow>(
        "SELECT * FROM admin_roles WHERE claim_sync_status IN ('pending_grant', 'pending_revoke', 'failed') ORDER BY granted_at ASC LIMIT 25"
      )
    );
    return res.rows;
  }

  async bootstrapSuperAdmin(params: {
    uid: string;
    email: string;
    bootstrapEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<{ ok: boolean; status: number; message?: string; role?: string }> {
    const nowIso = (params.now ?? new Date()).toISOString();
    return this.runTx(async (client) => {
      await client.query('LOCK TABLE admin_roles IN SHARE ROW EXCLUSIVE MODE');
      const existingAdmins = await client.query<{ c: string }>(
        'SELECT COUNT(*)::text AS c FROM admin_roles WHERE revoked_at IS NULL'
      );
      if (Number(existingAdmins.rows[0]?.c ?? 0) > 0) {
        return { ok: false, status: 409, message: 'Admin RBAC has already been bootstrapped.' };
      }
      if (params.bootstrapEmail && params.email.toLowerCase() !== params.bootstrapEmail.toLowerCase()) {
        return { ok: false, status: 403, message: 'Verified email does not match BOOTSTRAP_ADMIN_EMAIL.' };
      }

      await client.query(
        `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at, claim_sync_status, claim_sync_attempts, claim_last_error, claim_synced_at, role_version, claim_synced_role_version)
         VALUES ($1, $2, 'super_admin', 'bootstrap', $3, NULL, 'pending_grant', 0, '', NULL, 1, 0)
         ON CONFLICT (uid) DO UPDATE SET
           email = EXCLUDED.email,
           role = 'super_admin',
           granted_by = 'bootstrap',
           granted_at = EXCLUDED.granted_at,
           revoked_at = NULL,
           claim_sync_status = 'pending_grant',
           claim_last_error = '',
           role_version = admin_roles.role_version + 1`,
        [params.uid, params.email, nowIso]
      );

      await client.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, 'admin.bootstrap', $4, '{}', $5, $6, $7)`,
        [
          crypto.randomUUID(),
          params.uid,
          params.email,
          params.uid,
          JSON.stringify({ role: 'super_admin' }),
          hashIp(params.ip),
          nowIso
        ]
      );

      return { ok: true, status: 201, role: 'super_admin' };
    });
  }

  async upsertAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    role: 'super_admin' | 'billing_admin' | 'support_admin';
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow> {
    const nowIso = (params.now ?? new Date()).toISOString();
    return this.runTx(async (client) => {
      const beforeRes = await client.query<AdminRoleRow>('SELECT * FROM admin_roles WHERE uid = $1', [params.targetUid]);
      const before = beforeRes.rows[0] ?? null;

      const res = await client.query<AdminRoleRow>(
        `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at, claim_sync_status, claim_sync_attempts, claim_last_error, claim_synced_at, role_version, claim_synced_role_version)
         VALUES ($1, $2, $3, $4, $5, NULL, 'pending_grant', 0, '', NULL, 1, 0)
         ON CONFLICT (uid) DO UPDATE SET
           email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE admin_roles.email END,
           role = EXCLUDED.role,
           granted_by = EXCLUDED.granted_by,
           granted_at = EXCLUDED.granted_at,
           revoked_at = NULL,
           claim_sync_status = 'pending_grant',
           claim_last_error = '',
           role_version = admin_roles.role_version + 1
         RETURNING *`,
        [params.targetUid, params.targetEmail, params.role, params.actorUid, nowIso]
      );
      const after = res.rows[0];
      const auditAfter = params.testGenerated ? { ...after, testGenerated: true } : after;

      await client.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, 'admin.role.grant', $4, $5, $6, $7, $8)`,
        [
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          params.targetUid,
          JSON.stringify(before ?? {}),
          JSON.stringify(auditAfter),
          hashIp(params.ip),
          nowIso
        ]
      );

      return after;
    });
  }

  async revokeAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow | null> {
    const nowIso = (params.now ?? new Date()).toISOString();
    return this.runTx(async (client) => {
      const beforeRes = await client.query<AdminRoleRow>('SELECT * FROM admin_roles WHERE uid = $1', [params.targetUid]);
      const before = beforeRes.rows[0];
      if (!before) return null;

      const res = await client.query<AdminRoleRow>(
        `UPDATE admin_roles
         SET revoked_at = $1,
             claim_sync_status = 'pending_revoke',
             claim_last_error = '',
             role_version = role_version + 1
         WHERE uid = $2
         RETURNING *`,
        [nowIso, params.targetUid]
      );
      const after = res.rows[0];
      const auditAfter = params.testGenerated ? { ...after, testGenerated: true } : after;

      await client.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, 'admin.role.revoke', $4, $5, $6, $7, $8)`,
        [
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          params.targetUid,
          JSON.stringify(before),
          JSON.stringify(auditAfter),
          hashIp(params.ip),
          nowIso
        ]
      );

      return after;
    });
  }

  async updateAdminClaimSync(
    uid: string,
    update: {
      status: 'pending_grant' | 'synced' | 'pending_revoke' | 'failed';
      incrementAttempts?: boolean;
      lastError?: string;
      syncedAt?: string | null;
      expectedRoleVersion?: number;
      syncedRoleVersion?: number;
    }
  ): Promise<boolean> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query(
        `UPDATE admin_roles
         SET claim_sync_status = $1,
             claim_sync_attempts = CASE WHEN $2 THEN claim_sync_attempts + 1 ELSE claim_sync_attempts END,
             claim_last_error = COALESCE($3, claim_last_error),
             claim_synced_at = COALESCE($4, claim_synced_at),
             claim_synced_role_version = COALESCE($6, claim_synced_role_version)
         WHERE uid = $5
           AND ($7::integer IS NULL OR role_version = $7::integer)`,
        [
          update.status,
          Boolean(update.incrementAttempts),
          update.lastError ?? null,
          update.syncedAt ?? null,
          uid,
          update.syncedRoleVersion ?? null,
          update.expectedRoleVersion ?? null
        ]
      )
    );
    return (res.rowCount ?? 0) > 0;
  }

  async writeAuditLog(params: {
    actorUid: string;
    actorEmail: string;
    action: string;
    targetUid?: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
    now?: Date;
  }): Promise<void> {
    const pool = createPool();
    const id = crypto.randomUUID();
    const nowIso = (params.now ?? new Date()).toISOString();
    await withTransientPgRetry(() =>
      pool.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          params.actorUid,
          params.actorEmail,
          params.action,
          params.targetUid ?? '',
          JSON.stringify(params.before ?? {}),
          JSON.stringify(params.after ?? {}),
          hashIp(params.ip),
          nowIso
        ]
      )
    );
  }

  async listAuditLogs(limit = 50): Promise<AuditLogRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<AuditLogRow>('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT $1', [limit])
    );
    return res.rows;
  }

  async adminOverrideSubscription(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    plan: PlanId;
    status: string;
    mode: 'sandbox' | 'live';
    ip?: string;
    now?: Date;
  }): Promise<SubscriptionRow> {
    const now = params.now ?? new Date();
    const nowIso = now.toISOString();
    const periodEnd = new Date(now.getTime() + 30 * 86_400_000).toISOString();

    return this.runTx(async (client) => {
      const beforeRes = await client.query<SubscriptionRow>('SELECT * FROM subscriptions WHERE uid = $1', [params.targetUid]);
      const before = beforeRes.rows[0] ?? null;

      const afterRes = await client.query<SubscriptionRow>(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, cancel_at_period_end, updated_at)
         VALUES ($1, $2, $3, 'monthly', $4, $5, 'admin_override', '', '', $6, $7, false, $8)
         ON CONFLICT (uid) DO UPDATE SET
           email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE subscriptions.email END,
           plan = EXCLUDED.plan,
           status = EXCLUDED.status,
           mode = EXCLUDED.mode,
           provider = 'admin_override',
           current_period_end = EXCLUDED.current_period_end,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [params.targetUid, params.targetEmail, params.plan, params.status, params.mode, nowIso, periodEnd, nowIso]
      );
      const after = afterRes.rows[0];

      await client.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, 'admin.subscription.override', $4, $5, $6, $7, $8)`,
        [
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          params.targetUid,
          JSON.stringify(before),
          JSON.stringify(after),
          hashIp(params.ip),
          nowIso
        ]
      );

      return after;
    });
  }

  async listUserTickets(uid: string, limit = 50): Promise<SupportTicketRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SupportTicketRow>('SELECT * FROM support_tickets WHERE uid = $1 ORDER BY created_at DESC LIMIT $2', [
        uid,
        limit
      ])
    );
    return res.rows;
  }

  async listAllTickets(limit = 50): Promise<SupportTicketRow[]> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SupportTicketRow>('SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT $1', [limit])
    );
    return res.rows;
  }

  async createTicket(params: {
    id: string;
    uid: string;
    email: string;
    subject: string;
    message: string;
    priority: 'normal' | 'priority';
    nowIso: string;
  }): Promise<SupportTicketRow> {
    const pool = createPool();
    const res = await withTransientPgRetry(() =>
      pool.query<SupportTicketRow>(
        `INSERT INTO support_tickets (id, uid, email, subject, message, priority, status, admin_notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', '', $7, $7)
         ON CONFLICT (id) DO UPDATE SET updated_at = support_tickets.updated_at
         RETURNING *`,
        [params.id, params.uid, params.email, params.subject, params.message, params.priority, params.nowIso]
      )
    );
    return res.rows[0];
  }

  async updateTicket(params: {
    ticketId: string;
    status: string;
    adminNotes: string;
    actorUid: string;
    actorEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<SupportTicketRow | null> {
    const nowIso = (params.now ?? new Date()).toISOString();
    return this.runTx(async (client) => {
      const beforeRes = await client.query<SupportTicketRow>('SELECT * FROM support_tickets WHERE id = $1', [
        params.ticketId
      ]);
      const before = beforeRes.rows[0];
      if (!before) return null;

      const afterRes = await client.query<SupportTicketRow>(
        'UPDATE support_tickets SET status = $1, admin_notes = $2, updated_at = $3 WHERE id = $4 RETURNING *',
        [params.status, params.adminNotes, nowIso, params.ticketId]
      );
      const after = afterRes.rows[0];

      await client.query(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES ($1, $2, $3, 'admin.ticket.update', $4, $5, $6, $7, $8)`,
        [
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          before.uid,
          JSON.stringify(before),
          JSON.stringify(after),
          hashIp(params.ip),
          nowIso
        ]
      );

      return after;
    });
  }

  async exportUserAccount(uid: string) {
    const pool = createPool();
    return withTransientPgRetry(async () => {
      const [subRes, usageRes, ledgerRes, ticketsRes, probesRes] = await Promise.all([
        pool.query<SubscriptionRow>('SELECT * FROM subscriptions WHERE uid = $1', [uid]),
        pool.query<UsageMeterRow>('SELECT * FROM usage_meters WHERE uid = $1', [uid]),
        pool.query<BillingLedgerRow>('SELECT * FROM billing_ledger WHERE uid = $1 ORDER BY created_at DESC', [uid]),
        pool.query<SupportTicketRow>('SELECT * FROM support_tickets WHERE uid = $1 ORDER BY created_at DESC', [uid]),
        pool.query<{
          provider_id: string;
          reachability_status: string;
          http_status: number | null;
          latency_ms: number | null;
          checked_at: string;
        }>(
          'SELECT provider_id, reachability_status, http_status, latency_ms, checked_at FROM probe_history WHERE uid = $1 ORDER BY checked_at DESC LIMIT 200',
          [uid]
        )
      ]);
      return {
        subscription: subRes.rows[0] ?? null,
        usage: usageRes.rows[0] ?? null,
        ledger: ledgerRes.rows,
        tickets: ticketsRes.rows,
        probes: probesRes.rows
      };
    });
  }

  async deleteUserAccountData(uid: string, anonymizedUid: string): Promise<void> {
    await this.runTx(async (client) => {
      await client.query('UPDATE billing_ledger SET uid = $1 WHERE uid = $2', [anonymizedUid, uid]);
      await client.query('DELETE FROM quota_reservations WHERE uid = $1', [uid]);
      await client.query('DELETE FROM usage_meters WHERE uid = $1', [uid]);
      await client.query('DELETE FROM support_tickets WHERE uid = $1', [uid]);
      await client.query('DELETE FROM admin_roles WHERE uid = $1', [uid]);
      await client.query('DELETE FROM subscriptions WHERE uid = $1', [uid]);
      await client.query("UPDATE probe_history SET uid = 'deleted' WHERE uid = $1", [uid]);
      await client.query('DELETE FROM provider_connections WHERE tenant_id = $1 OR user_id = $1', [uid]).catch(() => undefined);
      await client.query('DELETE FROM provider_configurations WHERE tenant_id = $1 OR user_id = $1', [uid]).catch(() => undefined);
      await client.query('DELETE FROM platform_ai_reservations WHERE uid = $1', [uid]).catch(() => undefined);
      await client.query('UPDATE provider_usage_events SET tenant_id = $1, user_id = $1 WHERE tenant_id = $2', [anonymizedUid, uid]).catch(() => undefined);
    });
  }

  async getProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null> {
    return this.runQuery(async (pool) => {
      const res = await pool.query<ProviderConnectionRow>(
        `SELECT * FROM provider_connections
         WHERE tenant_id = $1 AND project_id = $2 AND provider = $3 AND credential_mode = $4
         LIMIT 1`,
        [tenantId, projectId, provider, credentialMode]
      );
      return res.rows[0] ?? null;
    });
  }

  async findProviderConnectionByProject(
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null> {
    return this.runQuery(async (pool) => {
      const res = await pool.query<ProviderConnectionRow>(
        `SELECT * FROM provider_connections
         WHERE project_id = $1 AND provider = $2 AND credential_mode = $3
         LIMIT 1`,
        [projectId, provider, credentialMode]
      );
      return res.rows[0] ?? null;
    });
  }

  async listProviderConnectionsByTenant(tenantId: string): Promise<ProviderConnectionRow[]> {
    return this.runQuery(async (pool) => {
      const res = await pool.query<ProviderConnectionRow>(
        'SELECT * FROM provider_connections WHERE tenant_id = $1 ORDER BY updated_at DESC',
        [tenantId]
      );
      return res.rows;
    });
  }

  async upsertProviderConnection(row: ProviderConnectionRow): Promise<void> {
    await this.runQuery(async (pool) => {
      await pool.query(
        `INSERT INTO provider_connections (
          id, tenant_id, user_id, project_id, provider, credential_mode,
          encrypted_secret, encryption_key_version, key_last4, key_fingerprint,
          connection_status, last_error_code, created_at, updated_at, last_validated_at, revoked_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (tenant_id, project_id, provider, credential_mode) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          encrypted_secret = EXCLUDED.encrypted_secret,
          encryption_key_version = EXCLUDED.encryption_key_version,
          key_last4 = EXCLUDED.key_last4,
          key_fingerprint = EXCLUDED.key_fingerprint,
          connection_status = EXCLUDED.connection_status,
          last_error_code = EXCLUDED.last_error_code,
          updated_at = EXCLUDED.updated_at,
          last_validated_at = EXCLUDED.last_validated_at,
          revoked_at = EXCLUDED.revoked_at`,
        [
          row.id,
          row.tenant_id,
          row.user_id,
          row.project_id,
          row.provider,
          row.credential_mode,
          row.encrypted_secret,
          row.encryption_key_version,
          row.key_last4,
          row.key_fingerprint,
          row.connection_status,
          row.last_error_code,
          row.created_at,
          row.updated_at,
          row.last_validated_at,
          row.revoked_at
        ]
      );
    });
  }

  async deleteProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<boolean> {
    return this.runQuery(async (pool) => {
      const res = await pool.query(
        `DELETE FROM provider_connections
         WHERE tenant_id = $1 AND project_id = $2 AND provider = $3 AND credential_mode = $4`,
        [tenantId, projectId, provider, credentialMode]
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async insertProviderUsageEvent(row: ProviderUsageEventRow): Promise<void> {
    await this.runQuery(async (pool) => {
      await pool.query(
        `INSERT INTO provider_usage_events (
          id, tenant_id, user_id, project_id, provider, credential_mode, model,
          input_tokens, output_tokens, total_tokens, request_status, error_code,
          estimated_cost_usd, latency_ms, request_id, fallback_used, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [
          row.id,
          row.tenant_id,
          row.user_id,
          row.project_id,
          row.provider,
          row.credential_mode,
          row.model,
          row.input_tokens,
          row.output_tokens,
          row.total_tokens,
          row.request_status,
          row.error_code,
          row.estimated_cost_usd,
          row.latency_ms,
          row.request_id,
          row.fallback_used,
          row.created_at
        ]
      );
    });
  }

  async listProviderUsageEvents(
    tenantId: string,
    options: { projectId?: string; credentialMode?: CredentialMode; limit?: number } = {}
  ): Promise<ProviderUsageEventRow[]> {
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    return this.runQuery(async (pool) => {
      const clauses = ['tenant_id = $1'];
      const params: unknown[] = [tenantId];
      if (options.projectId) {
        params.push(options.projectId);
        clauses.push(`project_id = $${params.length}`);
      }
      if (options.credentialMode) {
        params.push(options.credentialMode);
        clauses.push(`credential_mode = $${params.length}`);
      }
      params.push(limit);
      const res = await pool.query<ProviderUsageEventRow>(
        `SELECT * FROM provider_usage_events WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
        params
      );
      return res.rows;
    });
  }

  async getProviderUsageSummary(
    tenantId: string,
    options: { projectId?: string; now?: Date } = {}
  ): Promise<ProviderUsageSummary> {
    const { dayKey, periodKey } = getDateKeys(options.now ?? new Date());
    const events = await this.listProviderUsageEvents(tenantId, {
      projectId: options.projectId,
      limit: 200
    });
    return aggregateUsageSummary(events, dayKey, periodKey);
  }

  async listProviderConfigurations(tenantId: string, projectId?: string): Promise<ProviderConfigurationRow[]> {
    return this.runQuery(async (pool) => {
      if (projectId) {
        const res = await pool.query<ProviderConfigurationRow>(
          'SELECT * FROM provider_configurations WHERE tenant_id = $1 AND project_id = $2 ORDER BY updated_at DESC',
          [tenantId, projectId]
        );
        return res.rows;
      }
      const res = await pool.query<ProviderConfigurationRow>(
        'SELECT * FROM provider_configurations WHERE tenant_id = $1 ORDER BY updated_at DESC',
        [tenantId]
      );
      return res.rows;
    });
  }

  async upsertProviderConfiguration(row: ProviderConfigurationRow): Promise<void> {
    await this.runQuery(async (pool) => {
      await pool.query(
        `INSERT INTO provider_configurations (
          id, tenant_id, user_id, project_id, name, credential_mode,
          primary_provider, primary_model, fallback_provider, fallback_model,
          fallback_enabled, max_output_tokens, temperature, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          credential_mode = EXCLUDED.credential_mode,
          primary_provider = EXCLUDED.primary_provider,
          primary_model = EXCLUDED.primary_model,
          fallback_provider = EXCLUDED.fallback_provider,
          fallback_model = EXCLUDED.fallback_model,
          fallback_enabled = EXCLUDED.fallback_enabled,
          max_output_tokens = EXCLUDED.max_output_tokens,
          temperature = EXCLUDED.temperature,
          updated_at = EXCLUDED.updated_at`,
        [
          row.id,
          row.tenant_id,
          row.user_id,
          row.project_id,
          row.name,
          row.credential_mode,
          row.primary_provider,
          row.primary_model,
          row.fallback_provider,
          row.fallback_model,
          row.fallback_enabled,
          row.max_output_tokens,
          row.temperature,
          row.created_at,
          row.updated_at
        ]
      );
    });
  }

  async deleteProviderConfiguration(tenantId: string, configId: string): Promise<boolean> {
    return this.runQuery(async (pool) => {
      const res = await pool.query(
        'DELETE FROM provider_configurations WHERE tenant_id = $1 AND id = $2',
        [tenantId, configId]
      );
      return (res.rowCount ?? 0) > 0;
    });
  }

  async reservePlatformOpenAIUsage(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    estimatedCostUsd = 0.002,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    return this.runTx(async (client) => {
      const { dayKey, periodKey, nowIso } = getDateKeys(now);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`platform_ai:${uid}`]);
      const sub = await this.resolveEffectivePlanWithClient(client, uid, billingEnv, now);
      const limits = PLAN_MATRIX[sub.plan];

      await client.query(
        "UPDATE platform_ai_reservations SET status = 'released' WHERE uid = $1 AND status = 'reserved' AND expires_at <= $2",
        [uid, nowIso]
      );

      const activeRes = await client.query<{ active_count: string; daily_count: string; monthly_cost: string }>(
        `SELECT
          COUNT(*) FILTER (WHERE status = 'reserved')::text as active_count,
          COUNT(*) FILTER (WHERE day_key = $2 AND status IN ('reserved', 'committed'))::text as daily_count,
          COALESCE(SUM(estimated_cost_usd) FILTER (WHERE period_key = $3 AND status IN ('reserved', 'committed')), 0)::text as monthly_cost
         FROM platform_ai_reservations WHERE uid = $1`,
        [uid, dayKey, periodKey]
      );

      const activeCount = Number(activeRes.rows[0]?.active_count ?? 0);
      const dailyCount = Number(activeRes.rows[0]?.daily_count ?? 0);
      const monthlyCost = Number(activeRes.rows[0]?.monthly_cost ?? 0);

      if (activeCount >= limits.maxConcurrentJobs) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'CONCURRENCY_LIMIT_REACHED',
          message: `Concurrency limit (${limits.maxConcurrentJobs}) reached for ${limits.name} plan.`,
          retryAfterSeconds: 3
        };
      }

      if (dailyCount + 1 > limits.platformOpenAIDailyRequests) {
        return {
          ok: false,
          httpStatus: 402,
          errorCode: 'QUOTA_EXCEEDED',
          message: `${limits.name} plan daily platform-funded OpenAI quota (${limits.platformOpenAIDailyRequests}) exhausted. Connect your own OpenAI BYOK key or upgrade.`
        };
      }

      if (monthlyCost + estimatedCostUsd > limits.platformOpenAIMonthlyBudgetUsd) {
        return {
          ok: false,
          httpStatus: 402,
          errorCode: 'QUOTA_EXCEEDED',
          message: `${limits.name} plan monthly platform-funded OpenAI budget (${limits.platformOpenAIMonthlyBudgetUsd.toFixed(2)}) reached. Connect your own OpenAI BYOK key or upgrade.`
        };
      }

      const reservationId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      await client.query(
        `INSERT INTO platform_ai_reservations (id, uid, day_key, period_key, status, estimated_cost_usd, expires_at, created_at)
         VALUES ($1, $2, $3, $4, 'reserved', $5, $6, $7)`,
        [reservationId, uid, dayKey, periodKey, estimatedCostUsd, expiresAt, nowIso]
      );

      return { ok: true, reservationId };
    });
  }

  async reserveDemoOpenAIUsage(
    dailyRequestLimit: number,
    dailyUsdLimit: number,
    estimatedMaxCostUsd: number,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    const scopeUid = '__platform_support_demo__';
    const costToReserve = Math.max(0.0001, Number(estimatedMaxCostUsd.toFixed(8)));
    return this.runTx(async (client) => {
      const { dayKey, periodKey, nowIso } = getDateKeys(now);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ['platform_demo_budget']);

      await client.query(
        "UPDATE platform_ai_reservations SET status = 'released' WHERE uid = $1 AND status = 'reserved' AND expires_at <= $2",
        [scopeUid, nowIso]
      );

      const res = await client.query<{ daily_count: string; daily_cost: string }>(
        `SELECT
          COUNT(*) FILTER (WHERE day_key = $2 AND status IN ('reserved', 'committed'))::text as daily_count,
          COALESCE(SUM(estimated_cost_usd) FILTER (WHERE day_key = $2 AND status IN ('reserved', 'committed')), 0)::text as daily_cost
         FROM platform_ai_reservations WHERE uid = $1`,
        [scopeUid, dayKey]
      );

      const dailyCount = Number(res.rows[0]?.daily_count ?? 0);
      const dailyCost = Number(res.rows[0]?.daily_cost ?? 0);

      if (dailyCount + 1 > dailyRequestLimit) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'DEMO_BUDGET_EXCEEDED',
          message: `Global daily support demonstration request limit (${dailyRequestLimit}/day UTC) reached. Please retry after 00:00 UTC or connect your own OpenAI BYOK key.`
        };
      }

      if (dailyCost + costToReserve > dailyUsdLimit + 1e-9) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'DEMO_BUDGET_EXCEEDED',
          message: `Global daily support demonstration USD budget (${dailyUsdLimit.toFixed(2)}/day UTC) reached. Please retry after 00:00 UTC or connect your own OpenAI BYOK key.`
        };
      }

      const reservationId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      await client.query(
        `INSERT INTO platform_ai_reservations (id, uid, day_key, period_key, status, estimated_cost_usd, expires_at, created_at)
         VALUES ($1, $2, $3, $4, 'reserved', $5, $6, $7)`,
        [reservationId, scopeUid, dayKey, periodKey, costToReserve, expiresAt, nowIso]
      );

      return { ok: true, reservationId };
    });
  }

  async commitPlatformOpenAIReservation(reservationId: string, actualCostUsd: number): Promise<void> {
    await this.runQuery(async (pool) => {
      await pool.query(
        "UPDATE platform_ai_reservations SET status = 'committed', estimated_cost_usd = $1 WHERE id = $2 AND status = 'reserved'",
        [Math.max(0, actualCostUsd), reservationId]
      );
    });
  }

  async releasePlatformOpenAIReservation(reservationId: string): Promise<void> {
    await this.runQuery(async (pool) => {
      await pool.query(
        "UPDATE platform_ai_reservations SET status = 'released' WHERE id = $1 AND status = 'reserved'",
        [reservationId]
      );
    });
  }
}

export class SqliteStore implements AppStore {
  readonly engine = 'sqlite' as const;
  private readonly db: Database.Database;
  private readonly sqliteAdminClaimState = new Map<
    string,
    {
      status: string;
      attempts: number;
      lastError: string;
      syncedAt: string | null;
      roleVersion: number;
      syncedRoleVersion: number;
    }
  >();

  constructor(db: Database.Database) {
    this.db = db;
  }

  getSqliteDb(): Database.Database {
    return this.db;
  }

  async getStorageDiagnostics(): Promise<StorageDiagnostics> {
    const diag = getSqliteStorageDiagnostics(this.db);
    return {
      engine: 'sqlite',
      ...diag,
      billingEnv: diag.billingEnv === 'production' ? 'production' : 'sandbox'
    };
  }

  async exportBackupSqliteBytes(): Promise<Buffer> {
    const tmpDir = os.tmpdir();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(tmpDir, `ai-stack-studio-${stamp}.db`);
    try {
      await this.db.backup(backupFile);
      return fs.readFileSync(backupFile);
    } finally {
      if (fs.existsSync(backupFile)) {
        fs.unlinkSync(backupFile);
      }
    }
  }

  async getCatalogVerifications(): Promise<CatalogVerificationRow[]> {
    return this.db
      .prepare('SELECT provider_id, last_checked_at, http_status, latency_ms, reachability_state FROM catalog_verifications')
      .all() as CatalogVerificationRow[];
  }

  async upsertCatalogVerification(row: Required<CatalogVerificationRow>): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO catalog_verifications (provider_id, last_checked_at, http_status, latency_ms, reachability_state, verified_by_uid)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           last_checked_at = excluded.last_checked_at,
           http_status = excluded.http_status,
           latency_ms = excluded.latency_ms,
           reachability_state = excluded.reachability_state,
           verified_by_uid = excluded.verified_by_uid`
      )
      .run(
        row.provider_id,
        row.last_checked_at,
        row.http_status,
        row.latency_ms,
        row.reachability_state,
        row.verified_by_uid
      );
  }

  async getLatestProbes(): Promise<ProbeHistoryRow[]> {
    return this.db
      .prepare(
        `SELECT ph.* FROM probe_history ph
         INNER JOIN (
           SELECT provider_id, MAX(checked_at) AS max_checked
           FROM probe_history
           GROUP BY provider_id
         ) latest ON ph.provider_id = latest.provider_id AND ph.checked_at = latest.max_checked`
      )
      .all() as ProbeHistoryRow[];
  }

  async insertProbeHistory(row: ProbeHistoryRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO probe_history (id, provider_id, uid, reachability_status, model_availability, http_status, latency_ms, error_code, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.provider_id,
        row.uid,
        row.reachability_status,
        row.model_availability,
        row.http_status,
        row.latency_ms,
        row.error_code,
        row.checked_at
      );
  }

  async ensureUserSubscriptionRow(uid: string, email: string, mode: 'sandbox' | 'live', nowIso: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, updated_at)
         VALUES (?, ?, 'free', 'monthly', 'free', ?, 'none', ?)
         ON CONFLICT(uid) DO UPDATE SET
           email = CASE WHEN excluded.email != '' THEN excluded.email ELSE subscriptions.email END`
      )
      .run(uid, email, mode, nowIso);
  }

  async getSubscription(uid: string): Promise<SubscriptionRow | null> {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(uid) as SubscriptionRow | undefined;
    return row ?? null;
  }

  async getSubscriptionBySubId(subscriptionId: string): Promise<SubscriptionRow | null> {
    const row = this.db
      .prepare('SELECT * FROM subscriptions WHERE subscription_id = ?')
      .get(subscriptionId) as SubscriptionRow | undefined;
    return row ?? null;
  }

  async updateSubscriptionStatus(
    uid: string,
    patch: {
      status?: string;
      plan?: PlanId;
      cancelAtPeriodEnd?: boolean;
      currentPeriodEnd?: string | null;
      updatedAt: string;
    }
  ): Promise<void> {
    this.db
      .prepare(
        `UPDATE subscriptions
         SET status = COALESCE(?, status),
             plan = COALESCE(?, plan),
             cancel_at_period_end = COALESCE(?, cancel_at_period_end),
             current_period_end = COALESCE(?, current_period_end),
             updated_at = ?
         WHERE uid = ?`
      )
      .run(
        patch.status ?? null,
        patch.plan ?? null,
        patch.cancelAtPeriodEnd === undefined ? null : patch.cancelAtPeriodEnd ? 1 : 0,
        patch.currentPeriodEnd ?? null,
        patch.updatedAt,
        uid
      );
  }

  async listSubscriptions(limit = 100): Promise<SubscriptionRow[]> {
    return this.db.prepare('SELECT * FROM subscriptions ORDER BY updated_at DESC LIMIT ?').all(limit) as SubscriptionRow[];
  }

  async getUserBillingLedger(uid: string, limit = 20): Promise<BillingLedgerRow[]> {
    return this.db
      .prepare('SELECT * FROM billing_ledger WHERE uid = ? ORDER BY created_at DESC LIMIT ?')
      .all(uid, limit) as BillingLedgerRow[];
  }

  async listBillingLedger(limit = 50): Promise<BillingLedgerRow[]> {
    return this.db
      .prepare('SELECT * FROM billing_ledger ORDER BY created_at DESC LIMIT ?')
      .all(limit) as BillingLedgerRow[];
  }

  async applyPaddleWebhookTx(
    event: PaddleWebhookInput,
    payloadHash: string,
    mode: 'sandbox' | 'live',
    now: Date
  ): Promise<{ duplicate: boolean; applied: boolean; payloadMismatch?: boolean; message: string }> {
    const nowIso = now.toISOString();
    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT event_id, payload_hash FROM webhook_events WHERE provider = ? AND event_id = ?')
        .get('paddle', event.event_id) as { event_id: string; payload_hash: string } | undefined;

      if (existing) {
        const payloadMismatch = existing.payload_hash !== payloadHash;
        return {
          duplicate: true,
          applied: false,
          payloadMismatch,
          message: payloadMismatch
            ? 'Duplicate event_id with divergent payload hash ignored.'
            : 'Duplicate event already processed.'
        };
      }

      this.db
        .prepare(
          'INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run('paddle', event.event_id, event.event_type, payloadHash, nowIso);

      const data = event.data ?? {};
      let uid = data.custom_data?.uid ?? '';
      const subscriptionId = data.subscription_id || data.id || '';

      if (!uid && subscriptionId) {
        const matched = this.db
          .prepare('SELECT uid FROM subscriptions WHERE subscription_id = ?')
          .get(subscriptionId) as { uid: string } | undefined;
        if (matched) uid = matched.uid;
      }

      if (!uid) {
        return { duplicate: false, applied: false, message: 'No matching user uid for webhook event.' };
      }

      const email = data.custom_data?.email ?? '';
      const plan: PlanId = data.custom_data?.plan === 'team' ? 'team' : data.custom_data?.plan === 'pro' ? 'pro' : 'pro';
      const cycle: BillingCycle = data.custom_data?.billingCycle === 'annual' ? 'annual' : 'monthly';
      const periodStart = data.current_billing_period?.starts_at ?? nowIso;
      const periodEnd =
        data.current_billing_period?.ends_at ??
        new Date(now.getTime() + (cycle === 'annual' ? 365 : 30) * 86_400_000).toISOString();

      switch (event.event_type) {
        case 'subscription.activated':
        case 'subscription.created':
        case 'subscription.updated': {
          const cancelAtEnd = data.scheduled_change?.action === 'cancel' ? 1 : 0;
          const status = data.status === 'trialing' ? 'trialing' : data.status === 'past_due' ? 'past_due' : 'active';
          const graceEnd =
            status === 'past_due' ? new Date(now.getTime() + 3 * 86_400_000).toISOString() : null;

          this.db
            .prepare(
              `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, grace_period_ends_at, cancel_at_period_end, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 'paddle', ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(uid) DO UPDATE SET
                 email = COALESCE(NULLIF(excluded.email, ''), subscriptions.email),
                 plan = excluded.plan,
                 billing_cycle = excluded.billing_cycle,
                 status = excluded.status,
                 mode = excluded.mode,
                 provider = 'paddle',
                 customer_id = COALESCE(NULLIF(excluded.customer_id, ''), subscriptions.customer_id),
                 subscription_id = COALESCE(NULLIF(excluded.subscription_id, ''), subscriptions.subscription_id),
                 current_period_start = excluded.current_period_start,
                 current_period_end = excluded.current_period_end,
                 grace_period_ends_at = excluded.grace_period_ends_at,
                 cancel_at_period_end = excluded.cancel_at_period_end,
                 updated_at = excluded.updated_at`
            )
            .run(
              uid,
              email,
              plan,
              cycle,
              status,
              mode,
              data.customer_id ?? '',
              subscriptionId,
              periodStart,
              periodEnd,
              graceEnd,
              cancelAtEnd,
              nowIso
            );

          const def = PLAN_MATRIX[plan];
          const amountCents = (cycle === 'annual' ? def.annualPriceUsd : def.monthlyPriceUsd) * 100;
          this.db
            .prepare(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?)`
            )
            .run(crypto.randomUUID(), uid, event.event_type, plan, cycle, amountCents, mode, event.event_id, nowIso);

          return { duplicate: false, applied: true, message: `Updated subscription (${plan}, ${status}).` };
        }

        case 'subscription.past_due': {
          const graceEnd = new Date(now.getTime() + 3 * 86_400_000).toISOString();
          this.db
            .prepare('UPDATE subscriptions SET status = ?, grace_period_ends_at = ?, updated_at = ? WHERE uid = ?')
            .run('past_due', graceEnd, nowIso, uid);
          return { duplicate: false, applied: true, message: 'Marked subscription past_due with 3-day grace window.' };
        }

        case 'subscription.canceled': {
          this.db
            .prepare("UPDATE subscriptions SET status = 'canceled', cancel_at_period_end = 1, updated_at = ? WHERE uid = ?")
            .run(nowIso, uid);
          return { duplicate: false, applied: true, message: 'Subscription canceled at period end.' };
        }

        case 'transaction.refunded': {
          const currentSub = this.db
            .prepare('SELECT plan, billing_cycle FROM subscriptions WHERE uid = ?')
            .get(uid) as { plan: PlanId; billing_cycle: BillingCycle } | undefined;
          const refundedCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
          this.db
            .prepare(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES (?, ?, 'transaction.refunded', ?, ?, ?, 'USD', ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              uid,
              currentSub?.plan ?? 'free',
              currentSub?.billing_cycle ?? 'monthly',
              refundedCents,
              mode,
              event.event_id,
              nowIso
            );
          this.db
            .prepare(
              "UPDATE subscriptions SET plan = 'free', status = 'canceled', cancel_at_period_end = 0, updated_at = ? WHERE uid = ?"
            )
            .run(nowIso, uid);
          return { duplicate: false, applied: true, message: 'Refund logged and entitlements downgraded to Free.' };
        }

        case 'adjustment.created': {
          const action = data.action ?? 'chargeback';
          const isChargeback = action === 'chargeback' || action === 'reversal';
          const amountCents = -Math.abs(Number(data.totals?.total ?? 0) || 1200);
          this.db
            .prepare(
              `INSERT INTO billing_ledger (id, uid, event_type, plan, billing_cycle, amount_cents, currency, mode, reference_id, created_at)
               VALUES (?, ?, ?, 'free', 'monthly', ?, 'USD', ?, ?, ?)`
            )
            .run(crypto.randomUUID(), uid, `adjustment.${action}`, amountCents, mode, event.event_id, nowIso);

          if (isChargeback) {
            this.db
              .prepare(
                "UPDATE subscriptions SET plan = 'free', status = 'revoked', cancel_at_period_end = 0, updated_at = ? WHERE uid = ?"
              )
              .run(nowIso, uid);
          }
          return { duplicate: false, applied: true, message: `Adjustment (${action}) processed.` };
        }

        default:
          return { duplicate: false, applied: false, message: `Ignored unhandled Paddle event ${event.event_type}.` };
      }
    });

    return tx.immediate();
  }

  private resolveEffectivePlanSync(uid: string, billingEnv: 'sandbox' | 'production', now = new Date()): EffectivePlanState {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(uid) as SubscriptionRow | undefined;
    const { effective, shouldDowngradeToExpired } = evaluatePlanExpiryState(row, billingEnv, now);
    if (shouldDowngradeToExpired) {
      this.db
        .prepare("UPDATE subscriptions SET status = 'expired', plan = 'free', updated_at = ? WHERE uid = ?")
        .run(now.toISOString(), uid);
    }
    return effective;
  }

  private ensureAndRollUsageRowSync(uid: string, now = new Date()) {
    const { nowIso, periodKey, dayKey } = getDateKeys(now);
    const existing = this.db.prepare('SELECT * FROM usage_meters WHERE uid = ?').get(uid) as UsageMeterRow | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
           VALUES (?, ?, ?, 0, 0, 0, 0, ?)`
        )
        .run(uid, periodKey, dayKey, nowIso);
      return {
        periodKey,
        dayKey,
        diagramGenerationsUsed: 0,
        healthProbesToday: 0,
        failoverTestsToday: 0,
        activeJobs: 0
      };
    }

    let diagrams = existing.diagram_generations_used;
    let probes = existing.health_probes_today;
    let failovers = existing.failover_tests_today;
    let changed = false;

    if (existing.period_key !== periodKey) {
      diagrams = 0;
      changed = true;
    }
    if (existing.day_key !== dayKey) {
      probes = 0;
      failovers = 0;
      changed = true;
    }

    if (changed) {
      this.db
        .prepare(
          `UPDATE usage_meters
           SET period_key = ?, day_key = ?, diagram_generations_used = ?, health_probes_today = ?, failover_tests_today = ?, updated_at = ?
           WHERE uid = ?`
        )
        .run(periodKey, dayKey, diagrams, probes, failovers, nowIso, uid);
    }

    return {
      periodKey,
      dayKey,
      diagramGenerationsUsed: diagrams,
      healthProbesToday: probes,
      failoverTestsToday: failovers,
      activeJobs: existing.active_jobs
    };
  }

  async resolveEffectivePlan(uid: string, billingEnv: 'sandbox' | 'production', now = new Date()): Promise<EffectivePlanState> {
    return this.resolveEffectivePlanSync(uid, billingEnv, now);
  }

  async getEffectiveEntitlements(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    now = new Date()
  ): Promise<EffectiveEntitlements> {
    const sub = this.resolveEffectivePlanSync(uid, billingEnv, now);
    const usage = this.ensureAndRollUsageRowSync(uid, now);
    return {
      uid,
      plan: sub.plan,
      billingCycle: sub.billingCycle,
      status: sub.status,
      mode: sub.mode,
      limits: PLAN_MATRIX[sub.plan],
      currentPeriodEnd: sub.currentPeriodEnd,
      gracePeriodEndsAt: sub.gracePeriodEndsAt,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      usage
    };
  }

  async reserveQuota(
    uid: string,
    meterType: MeterType,
    units: number,
    billingEnv: 'sandbox' | 'production',
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    const runTx = this.db.transaction((): ReservationResult => {
      const { nowIso } = getDateKeys(now);
      const sub = this.resolveEffectivePlanSync(uid, billingEnv, now);
      const limits = PLAN_MATRIX[sub.plan];
      const usage = this.ensureAndRollUsageRowSync(uid, now);

      const expired = this.db
        .prepare("SELECT COUNT(*) as c FROM quota_reservations WHERE uid = ? AND status = 'reserved' AND expires_at <= ?")
        .get(uid, nowIso) as { c: number };
      if (expired.c > 0) {
        this.db
          .prepare("UPDATE quota_reservations SET status = 'released' WHERE uid = ? AND status = 'reserved' AND expires_at <= ?")
          .run(uid, nowIso);
      }

      const activeResRow = this.db
        .prepare(
          "SELECT COUNT(*) as activeCount, COALESCE(SUM(CASE WHEN meter_type = ? THEN units ELSE 0 END), 0) as reservedUnits FROM quota_reservations WHERE uid = ? AND status = 'reserved'"
        )
        .get(meterType, uid) as { activeCount: number; reservedUnits: number };

      if (activeResRow.activeCount >= limits.maxConcurrentJobs) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'CONCURRENCY_LIMIT_REACHED',
          message: `Concurrency limit (${limits.maxConcurrentJobs}) reached for ${limits.name} plan.`,
          retryAfterSeconds: 3
        };
      }

      const used =
        meterType === 'diagram'
          ? usage.diagramGenerationsUsed
          : meterType === 'probe'
            ? usage.healthProbesToday
            : usage.failoverTestsToday;

      const maxAllowed =
        meterType === 'diagram'
          ? limits.monthlyDiagrams
          : meterType === 'probe'
            ? limits.dailyProbes
            : limits.dailyFailoverTests;

      if (used + activeResRow.reservedUnits + units > maxAllowed) {
        return {
          ok: false,
          httpStatus: 402,
          errorCode: 'QUOTA_EXCEEDED',
          message: `${limits.name} plan ${meterType} quota (${maxAllowed}) exhausted. Upgrade your plan for higher limits.`
        };
      }

      const reservationId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();

      this.db
        .prepare(
          `INSERT INTO quota_reservations (id, uid, meter_type, units, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'reserved', ?, ?)`
        )
        .run(reservationId, uid, meterType, units, expiresAt, nowIso);

      this.db
        .prepare('UPDATE usage_meters SET active_jobs = ?, updated_at = ? WHERE uid = ?')
        .run(activeResRow.activeCount + 1, nowIso, uid);

      return { ok: true, reservationId };
    });

    return runTx.immediate();
  }

  async renewReservation(
    reservationId: string,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<{ renewed: boolean; expiresAt?: string }> {
    const nextExpiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const res = this.db
      .prepare("UPDATE quota_reservations SET expires_at = ? WHERE id = ? AND status = 'reserved'")
      .run(nextExpiresAt, reservationId);
    return {
      renewed: res.changes > 0,
      expiresAt: res.changes > 0 ? nextExpiresAt : undefined
    };
  }

  async commitReservation(
    reservationId: string,
    now = new Date()
  ): Promise<{ committed: boolean; alreadyApplied: boolean; expiredBeforeCommit: boolean }> {
    const tx = this.db.transaction(() => {
      const row = this.db.prepare('SELECT * FROM quota_reservations WHERE id = ?').get(reservationId) as
        | { id: string; uid: string; meter_type: MeterType; units: number; status: string }
        | undefined;
      if (!row) return { committed: false, alreadyApplied: false, expiredBeforeCommit: false };
      if (row.status === 'committed') return { committed: false, alreadyApplied: true, expiredBeforeCommit: false };
      if (row.status !== 'reserved') return { committed: false, alreadyApplied: false, expiredBeforeCommit: false };

      const { nowIso } = getDateKeys(now);
      this.db.prepare("UPDATE quota_reservations SET status = 'committed' WHERE id = ?").run(reservationId);
      const col = getMeterColumn(row.meter_type);
      this.db
        .prepare(
          `UPDATE usage_meters
           SET ${col} = ${col} + ?,
               active_jobs = MAX(0, active_jobs - 1),
               updated_at = ?
           WHERE uid = ?`
        )
        .run(row.units, nowIso, row.uid);

      return { committed: true, alreadyApplied: false, expiredBeforeCommit: false };
    });
    return tx.immediate();
  }

  async releaseReservation(reservationId: string, now = new Date()): Promise<{ released: boolean }> {
    const tx = this.db.transaction(() => {
      const row = this.db.prepare('SELECT * FROM quota_reservations WHERE id = ?').get(reservationId) as
        | { id: string; uid: string; status: string }
        | undefined;
      if (!row || row.status !== 'reserved') return { released: false };

      const { nowIso } = getDateKeys(now);
      this.db.prepare("UPDATE quota_reservations SET status = 'released' WHERE id = ?").run(reservationId);
      this.db
        .prepare('UPDATE usage_meters SET active_jobs = MAX(0, active_jobs - 1), updated_at = ? WHERE uid = ?')
        .run(nowIso, row.uid);
      return { released: true };
    });
    return tx.immediate();
  }

  async getAdminRole(uid: string): Promise<string | null> {
    const row = this.db
      .prepare('SELECT role FROM admin_roles WHERE uid = ? AND revoked_at IS NULL')
      .get(uid) as { role: string } | undefined;
    return row?.role ?? null;
  }

  async getAdminRoleRecord(uid: string): Promise<AdminRoleRow | null> {
    const row = this.db.prepare('SELECT * FROM admin_roles WHERE uid = ?').get(uid) as AdminRoleRow | undefined;
    if (!row) return null;
    const sync = this.sqliteAdminClaimState.get(uid);
    return {
      ...row,
      claim_sync_status: sync?.status ?? 'synced',
      claim_sync_attempts: sync?.attempts ?? 0,
      claim_last_error: sync?.lastError ?? '',
      claim_synced_at: sync?.syncedAt ?? null,
      role_version: sync?.roleVersion ?? 1,
      claim_synced_role_version: sync?.syncedRoleVersion ?? 0
    };
  }

  async countActiveAdmins(): Promise<number> {
    const row = this.db.prepare('SELECT COUNT(*) as c FROM admin_roles WHERE revoked_at IS NULL').get() as { c: number };
    return row.c;
  }

  async listActiveAdminRoles(): Promise<AdminRoleRow[]> {
    return this.db
      .prepare('SELECT * FROM admin_roles WHERE revoked_at IS NULL ORDER BY granted_at DESC')
      .all() as AdminRoleRow[];
  }

  async listPendingAdminClaimSyncs(): Promise<AdminRoleRow[]> {
    const rows = this.db.prepare('SELECT * FROM admin_roles').all() as AdminRoleRow[];
    const pending: AdminRoleRow[] = [];
    for (const r of rows) {
      const sync = this.sqliteAdminClaimState.get(r.uid);
      if (sync && ['pending_grant', 'pending_revoke', 'failed'].includes(sync.status)) {
        pending.push({
          ...r,
          claim_sync_status: sync.status,
          claim_sync_attempts: sync.attempts,
          claim_last_error: sync.lastError,
          claim_synced_at: sync.syncedAt,
          role_version: sync.roleVersion,
          claim_synced_role_version: sync.syncedRoleVersion
        });
      }
    }
    return pending;
  }

  async bootstrapSuperAdmin(params: {
    uid: string;
    email: string;
    bootstrapEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<{ ok: boolean; status: number; message?: string; role?: string }> {
    const now = params.now ?? new Date();
    const tx = this.db.transaction(() => {
      const existingAdmins = this.db
        .prepare('SELECT COUNT(*) as c FROM admin_roles WHERE revoked_at IS NULL')
        .get() as { c: number };
      if (existingAdmins.c > 0) {
        return { ok: false, status: 409, message: 'Admin RBAC has already been bootstrapped.' };
      }
      if (params.bootstrapEmail && params.email.toLowerCase() !== params.bootstrapEmail.toLowerCase()) {
        return { ok: false, status: 403, message: 'Verified email does not match BOOTSTRAP_ADMIN_EMAIL.' };
      }

      const nowIso = now.toISOString();
      this.db
        .prepare(
          `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at)
           VALUES (?, ?, 'super_admin', 'bootstrap', ?, NULL)
           ON CONFLICT(uid) DO UPDATE SET
             email = excluded.email,
             role = 'super_admin',
             granted_by = 'bootstrap',
             granted_at = excluded.granted_at,
             revoked_at = NULL`
        )
        .run(params.uid, params.email, nowIso);

      const prevSync = this.sqliteAdminClaimState.get(params.uid);
      this.sqliteAdminClaimState.set(params.uid, {
        status: 'pending_grant',
        attempts: prevSync?.attempts ?? 0,
        lastError: '',
        syncedAt: null,
        roleVersion: (prevSync?.roleVersion ?? 0) + 1,
        syncedRoleVersion: prevSync?.syncedRoleVersion ?? 0
      });

      this.db
        .prepare(
          `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
           VALUES (?, ?, ?, 'admin.bootstrap', ?, '{}', ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          params.uid,
          params.email,
          params.uid,
          JSON.stringify({ role: 'super_admin' }),
          hashIp(params.ip),
          nowIso
        );
      return { ok: true, status: 201, role: 'super_admin' };
    });

    return tx.immediate();
  }

  async upsertAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    role: 'super_admin' | 'billing_admin' | 'support_admin';
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow> {
    const nowIso = (params.now ?? new Date()).toISOString();
    const tx = this.db.transaction(() => {
      const before = this.db.prepare('SELECT * FROM admin_roles WHERE uid = ?').get(params.targetUid) ?? null;
      this.db
        .prepare(
          `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at)
           VALUES (?, ?, ?, ?, ?, NULL)
           ON CONFLICT(uid) DO UPDATE SET
             email = CASE WHEN excluded.email != '' THEN excluded.email ELSE admin_roles.email END,
             role = excluded.role,
             granted_by = excluded.granted_by,
             granted_at = excluded.granted_at,
             revoked_at = NULL`
        )
        .run(params.targetUid, params.targetEmail, params.role, params.actorUid, nowIso);

      const prevSync = this.sqliteAdminClaimState.get(params.targetUid);
      const nextVersion = (prevSync?.roleVersion ?? 0) + 1;
      this.sqliteAdminClaimState.set(params.targetUid, {
        status: 'pending_grant',
        attempts: prevSync?.attempts ?? 0,
        lastError: '',
        syncedAt: null,
        roleVersion: nextVersion,
        syncedRoleVersion: prevSync?.syncedRoleVersion ?? 0
      });

      const after = this.db.prepare('SELECT * FROM admin_roles WHERE uid = ?').get(params.targetUid) as AdminRoleRow;
      const enrichedAfter: AdminRoleRow = {
        ...after,
        claim_sync_status: 'pending_grant',
        claim_sync_attempts: prevSync?.attempts ?? 0,
        claim_last_error: '',
        claim_synced_at: null,
        role_version: nextVersion,
        claim_synced_role_version: prevSync?.syncedRoleVersion ?? 0
      };
      const auditAfter = params.testGenerated ? { ...enrichedAfter, testGenerated: true } : enrichedAfter;

      this.db
        .prepare(
          `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
           VALUES (?, ?, ?, 'admin.role.grant', ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          params.targetUid,
          JSON.stringify(before ?? {}),
          JSON.stringify(auditAfter),
          hashIp(params.ip),
          nowIso
        );
      return enrichedAfter;
    });
    return tx.immediate();
  }

  async revokeAdminRole(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    ip?: string;
    now?: Date;
    testGenerated?: boolean;
  }): Promise<AdminRoleRow | null> {
    const nowIso = (params.now ?? new Date()).toISOString();
    const tx = this.db.transaction(() => {
      const before = this.db.prepare('SELECT * FROM admin_roles WHERE uid = ?').get(params.targetUid) as
        | AdminRoleRow
        | undefined;
      if (!before) return null;

      this.db.prepare('UPDATE admin_roles SET revoked_at = ? WHERE uid = ?').run(nowIso, params.targetUid);
      const prevSync = this.sqliteAdminClaimState.get(params.targetUid);
      const nextVersion = (prevSync?.roleVersion ?? 1) + 1;
      this.sqliteAdminClaimState.set(params.targetUid, {
        status: 'pending_revoke',
        attempts: prevSync?.attempts ?? 0,
        lastError: '',
        syncedAt: null,
        roleVersion: nextVersion,
        syncedRoleVersion: prevSync?.syncedRoleVersion ?? 0
      });

      const after = this.db.prepare('SELECT * FROM admin_roles WHERE uid = ?').get(params.targetUid) as AdminRoleRow;
      const enrichedAfter: AdminRoleRow = {
        ...after,
        claim_sync_status: 'pending_revoke',
        claim_sync_attempts: prevSync?.attempts ?? 0,
        claim_last_error: '',
        claim_synced_at: null,
        role_version: nextVersion,
        claim_synced_role_version: prevSync?.syncedRoleVersion ?? 0
      };
      const auditAfter = params.testGenerated ? { ...enrichedAfter, testGenerated: true } : enrichedAfter;

      this.db
        .prepare(
          `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
           VALUES (?, ?, ?, 'admin.role.revoke', ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          params.actorUid,
          params.actorEmail,
          params.targetUid,
          JSON.stringify(before),
          JSON.stringify(auditAfter),
          hashIp(params.ip),
          nowIso
        );
      return enrichedAfter;
    });
    return tx.immediate();
  }

  async updateAdminClaimSync(
    uid: string,
    update: {
      status: 'pending_grant' | 'synced' | 'pending_revoke' | 'failed';
      incrementAttempts?: boolean;
      lastError?: string;
      syncedAt?: string | null;
      expectedRoleVersion?: number;
      syncedRoleVersion?: number;
    }
  ): Promise<boolean> {
    const cur = this.sqliteAdminClaimState.get(uid) ?? {
      status: 'pending_grant',
      attempts: 0,
      lastError: '',
      syncedAt: null,
      roleVersion: 1,
      syncedRoleVersion: 0
    };
    if (update.expectedRoleVersion !== undefined && update.expectedRoleVersion !== cur.roleVersion) {
      return false;
    }
    this.sqliteAdminClaimState.set(uid, {
      status: update.status,
      attempts: update.incrementAttempts ? cur.attempts + 1 : cur.attempts,
      lastError: update.lastError !== undefined ? update.lastError : cur.lastError,
      syncedAt: update.syncedAt !== undefined ? update.syncedAt : cur.syncedAt,
      roleVersion: cur.roleVersion,
      syncedRoleVersion:
        update.syncedRoleVersion !== undefined ? update.syncedRoleVersion : cur.syncedRoleVersion
    });
    return true;
  }

  async writeAuditLog(params: {
    actorUid: string;
    actorEmail: string;
    action: string;
    targetUid?: string;
    before?: unknown;
    after?: unknown;
    ip?: string;
    now?: Date;
  }): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO admin_audit_logs (id, actor_uid, actor_email, action, target_uid, before_json, after_json, ip_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        crypto.randomUUID(),
        params.actorUid,
        params.actorEmail,
        params.action,
        params.targetUid ?? '',
        JSON.stringify(params.before ?? {}),
        JSON.stringify(params.after ?? {}),
        hashIp(params.ip),
        (params.now ?? new Date()).toISOString()
      );
  }

  async listAuditLogs(limit = 50): Promise<AuditLogRow[]> {
    return this.db
      .prepare('SELECT * FROM admin_audit_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as AuditLogRow[];
  }

  async adminOverrideSubscription(params: {
    actorUid: string;
    actorEmail: string;
    targetUid: string;
    targetEmail: string;
    plan: PlanId;
    status: string;
    mode: 'sandbox' | 'live';
    ip?: string;
    now?: Date;
  }): Promise<SubscriptionRow> {
    const now = params.now ?? new Date();
    const nowIso = now.toISOString();
    const periodEnd = new Date(now.getTime() + 30 * 86_400_000).toISOString();

    const before = this.db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(params.targetUid) ?? null;
    this.db
      .prepare(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, current_period_start, current_period_end, cancel_at_period_end, updated_at)
         VALUES (?, ?, ?, 'monthly', ?, ?, 'admin_override', '', '', ?, ?, 0, ?)
         ON CONFLICT(uid) DO UPDATE SET
           plan = excluded.plan,
           status = excluded.status,
           mode = excluded.mode,
           provider = 'admin_override',
           current_period_end = excluded.current_period_end,
           updated_at = excluded.updated_at`
      )
      .run(params.targetUid, params.targetEmail, params.plan, params.status, params.mode, nowIso, periodEnd, nowIso);

    const after = this.db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(params.targetUid) as SubscriptionRow;
    await this.writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'admin.subscription.override',
      targetUid: params.targetUid,
      before,
      after,
      ip: params.ip,
      now
    });
    return after;
  }

  async listUserTickets(uid: string, limit = 50): Promise<SupportTicketRow[]> {
    return this.db
      .prepare('SELECT * FROM support_tickets WHERE uid = ? ORDER BY created_at DESC LIMIT ?')
      .all(uid, limit) as SupportTicketRow[];
  }

  async listAllTickets(limit = 50): Promise<SupportTicketRow[]> {
    return this.db
      .prepare('SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT ?')
      .all(limit) as SupportTicketRow[];
  }

  async createTicket(params: {
    id: string;
    uid: string;
    email: string;
    subject: string;
    message: string;
    priority: 'normal' | 'priority';
    nowIso: string;
  }): Promise<SupportTicketRow> {
    this.db
      .prepare(
        `INSERT INTO support_tickets (id, uid, email, subject, message, priority, status, admin_notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', '', ?, ?)`
      )
      .run(params.id, params.uid, params.email, params.subject, params.message, params.priority, params.nowIso, params.nowIso);

    return this.db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(params.id) as SupportTicketRow;
  }

  async updateTicket(params: {
    ticketId: string;
    status: string;
    adminNotes: string;
    actorUid: string;
    actorEmail: string;
    ip?: string;
    now?: Date;
  }): Promise<SupportTicketRow | null> {
    const before = this.db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(params.ticketId) as
      | SupportTicketRow
      | undefined;
    if (!before) return null;

    const now = params.now ?? new Date();
    this.db
      .prepare('UPDATE support_tickets SET status = ?, admin_notes = ?, updated_at = ? WHERE id = ?')
      .run(params.status, params.adminNotes, now.toISOString(), params.ticketId);

    const after = this.db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(params.ticketId) as SupportTicketRow;
    await this.writeAuditLog({
      actorUid: params.actorUid,
      actorEmail: params.actorEmail,
      action: 'admin.ticket.update',
      targetUid: before.uid,
      before,
      after,
      ip: params.ip,
      now
    });
    return after;
  }

  async exportUserAccount(uid: string) {
    const subscription = (this.db.prepare('SELECT * FROM subscriptions WHERE uid = ?').get(uid) as SubscriptionRow | undefined) ?? null;
    const usage = (this.db.prepare('SELECT * FROM usage_meters WHERE uid = ?').get(uid) as UsageMeterRow | undefined) ?? null;
    const ledger = this.db
      .prepare('SELECT * FROM billing_ledger WHERE uid = ? ORDER BY created_at DESC')
      .all(uid) as BillingLedgerRow[];
    const tickets = this.db
      .prepare('SELECT * FROM support_tickets WHERE uid = ? ORDER BY created_at DESC')
      .all(uid) as SupportTicketRow[];
    const probes = this.db
      .prepare(
        'SELECT provider_id, reachability_status, http_status, latency_ms, checked_at FROM probe_history WHERE uid = ? ORDER BY checked_at DESC LIMIT 200'
      )
      .all(uid) as Array<{
      provider_id: string;
      reachability_status: string;
      http_status: number | null;
      latency_ms: number | null;
      checked_at: string;
    }>;

    return { subscription, usage, ledger, tickets, probes };
  }

  async deleteUserAccountData(uid: string, anonymizedUid: string): Promise<void> {
    const tx = this.db.transaction(() => {
      this.db.prepare('UPDATE billing_ledger SET uid = ? WHERE uid = ?').run(anonymizedUid, uid);
      this.db.prepare('DELETE FROM quota_reservations WHERE uid = ?').run(uid);
      this.db.prepare('DELETE FROM usage_meters WHERE uid = ?').run(uid);
      this.db.prepare('DELETE FROM support_tickets WHERE uid = ?').run(uid);
      this.db.prepare('DELETE FROM admin_roles WHERE uid = ?').run(uid);
      this.db.prepare('DELETE FROM subscriptions WHERE uid = ?').run(uid);
      this.db.prepare("UPDATE probe_history SET uid = 'deleted' WHERE uid = ?").run(uid);
      this.db.prepare('DELETE FROM provider_connections WHERE tenant_id = ? OR user_id = ?').run(uid, uid);
      this.db.prepare('DELETE FROM provider_configurations WHERE tenant_id = ? OR user_id = ?').run(uid, uid);
      this.db.prepare('DELETE FROM platform_ai_reservations WHERE uid = ?').run(uid);
      this.db.prepare('UPDATE provider_usage_events SET tenant_id = ?, user_id = ? WHERE tenant_id = ?').run(anonymizedUid, anonymizedUid, uid);
    });
    tx.immediate();
  }

  async getProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM provider_connections
         WHERE tenant_id = ? AND project_id = ? AND provider = ? AND credential_mode = ?
         LIMIT 1`
      )
      .get(tenantId, projectId, provider, credentialMode) as ProviderConnectionRow | undefined;
    return row ?? null;
  }

  async findProviderConnectionByProject(
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<ProviderConnectionRow | null> {
    const row = this.db
      .prepare(
        `SELECT * FROM provider_connections
         WHERE project_id = ? AND provider = ? AND credential_mode = ?
         LIMIT 1`
      )
      .get(projectId, provider, credentialMode) as ProviderConnectionRow | undefined;
    return row ?? null;
  }

  async listProviderConnectionsByTenant(tenantId: string): Promise<ProviderConnectionRow[]> {
    return this.db
      .prepare('SELECT * FROM provider_connections WHERE tenant_id = ? ORDER BY updated_at DESC')
      .all(tenantId) as ProviderConnectionRow[];
  }

  async upsertProviderConnection(row: ProviderConnectionRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO provider_connections (
          id, tenant_id, user_id, project_id, provider, credential_mode,
          encrypted_secret, encryption_key_version, key_last4, key_fingerprint,
          connection_status, last_error_code, created_at, updated_at, last_validated_at, revoked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tenant_id, project_id, provider, credential_mode) DO UPDATE SET
          user_id = excluded.user_id,
          encrypted_secret = excluded.encrypted_secret,
          encryption_key_version = excluded.encryption_key_version,
          key_last4 = excluded.key_last4,
          key_fingerprint = excluded.key_fingerprint,
          connection_status = excluded.connection_status,
          last_error_code = excluded.last_error_code,
          updated_at = excluded.updated_at,
          last_validated_at = excluded.last_validated_at,
          revoked_at = excluded.revoked_at`
      )
      .run(
        row.id,
        row.tenant_id,
        row.user_id,
        row.project_id,
        row.provider,
        row.credential_mode,
        row.encrypted_secret,
        row.encryption_key_version,
        row.key_last4,
        row.key_fingerprint,
        row.connection_status,
        row.last_error_code,
        row.created_at,
        row.updated_at,
        row.last_validated_at,
        row.revoked_at
      );
  }

  async deleteProviderConnection(
    tenantId: string,
    projectId: string,
    provider: string,
    credentialMode: CredentialMode
  ): Promise<boolean> {
    const res = this.db
      .prepare(
        `DELETE FROM provider_connections
         WHERE tenant_id = ? AND project_id = ? AND provider = ? AND credential_mode = ?`
      )
      .run(tenantId, projectId, provider, credentialMode);
    return res.changes > 0;
  }

  async insertProviderUsageEvent(row: ProviderUsageEventRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO provider_usage_events (
          id, tenant_id, user_id, project_id, provider, credential_mode, model,
          input_tokens, output_tokens, total_tokens, request_status, error_code,
          estimated_cost_usd, latency_ms, request_id, fallback_used, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        row.tenant_id,
        row.user_id,
        row.project_id,
        row.provider,
        row.credential_mode,
        row.model,
        row.input_tokens,
        row.output_tokens,
        row.total_tokens,
        row.request_status,
        row.error_code,
        row.estimated_cost_usd,
        row.latency_ms,
        row.request_id,
        row.fallback_used,
        row.created_at
      );
  }

  async listProviderUsageEvents(
    tenantId: string,
    options: { projectId?: string; credentialMode?: CredentialMode; limit?: number } = {}
  ): Promise<ProviderUsageEventRow[]> {
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    const clauses = ['tenant_id = ?'];
    const params: unknown[] = [tenantId];
    if (options.projectId) {
      clauses.push('project_id = ?');
      params.push(options.projectId);
    }
    if (options.credentialMode) {
      clauses.push('credential_mode = ?');
      params.push(options.credentialMode);
    }
    params.push(limit);
    return this.db
      .prepare(`SELECT * FROM provider_usage_events WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as ProviderUsageEventRow[];
  }

  async getProviderUsageSummary(
    tenantId: string,
    options: { projectId?: string; now?: Date } = {}
  ): Promise<ProviderUsageSummary> {
    const { dayKey, periodKey } = getDateKeys(options.now ?? new Date());
    const events = await this.listProviderUsageEvents(tenantId, {
      projectId: options.projectId,
      limit: 200
    });
    return aggregateUsageSummary(events, dayKey, periodKey);
  }

  async listProviderConfigurations(tenantId: string, projectId?: string): Promise<ProviderConfigurationRow[]> {
    if (projectId) {
      return this.db
        .prepare('SELECT * FROM provider_configurations WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC')
        .all(tenantId, projectId) as ProviderConfigurationRow[];
    }
    return this.db
      .prepare('SELECT * FROM provider_configurations WHERE tenant_id = ? ORDER BY updated_at DESC')
      .all(tenantId) as ProviderConfigurationRow[];
  }

  async upsertProviderConfiguration(row: ProviderConfigurationRow): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO provider_configurations (
          id, tenant_id, user_id, project_id, name, credential_mode,
          primary_provider, primary_model, fallback_provider, fallback_model,
          fallback_enabled, max_output_tokens, temperature, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          credential_mode = excluded.credential_mode,
          primary_provider = excluded.primary_provider,
          primary_model = excluded.primary_model,
          fallback_provider = excluded.fallback_provider,
          fallback_model = excluded.fallback_model,
          fallback_enabled = excluded.fallback_enabled,
          max_output_tokens = excluded.max_output_tokens,
          temperature = excluded.temperature,
          updated_at = excluded.updated_at`
      )
      .run(
        row.id,
        row.tenant_id,
        row.user_id,
        row.project_id,
        row.name,
        row.credential_mode,
        row.primary_provider,
        row.primary_model,
        row.fallback_provider,
        row.fallback_model,
        row.fallback_enabled,
        row.max_output_tokens,
        row.temperature,
        row.created_at,
        row.updated_at
      );
  }

  async deleteProviderConfiguration(tenantId: string, configId: string): Promise<boolean> {
    const res = this.db
      .prepare('DELETE FROM provider_configurations WHERE tenant_id = ? AND id = ?')
      .run(tenantId, configId);
    return res.changes > 0;
  }

  async reservePlatformOpenAIUsage(
    uid: string,
    billingEnv: 'sandbox' | 'production',
    estimatedCostUsd = 0.002,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    const runTx = this.db.transaction((): ReservationResult => {
      const { dayKey, periodKey, nowIso } = getDateKeys(now);
      const sub = this.resolveEffectivePlanSync(uid, billingEnv, now);
      const limits = PLAN_MATRIX[sub.plan];

      this.db
        .prepare("UPDATE platform_ai_reservations SET status = 'released' WHERE uid = ? AND status = 'reserved' AND expires_at <= ?")
        .run(uid, nowIso);

      const counts = this.db
        .prepare(
          `SELECT
            SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) as activeCount,
            SUM(CASE WHEN day_key = ? AND status IN ('reserved', 'committed') THEN 1 ELSE 0 END) as dailyCount,
            COALESCE(SUM(CASE WHEN period_key = ? AND status IN ('reserved', 'committed') THEN estimated_cost_usd ELSE 0 END), 0) as monthlyCost
           FROM platform_ai_reservations WHERE uid = ?`
        )
        .get(dayKey, periodKey, uid) as {
        activeCount: number | null;
        dailyCount: number | null;
        monthlyCost: number | null;
      };

      const activeCount = Number(counts?.activeCount ?? 0);
      const dailyCount = Number(counts?.dailyCount ?? 0);
      const monthlyCost = Number(counts?.monthlyCost ?? 0);

      if (activeCount >= limits.maxConcurrentJobs) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'CONCURRENCY_LIMIT_REACHED',
          message: `Concurrency limit (${limits.maxConcurrentJobs}) reached for ${limits.name} plan.`,
          retryAfterSeconds: 3
        };
      }

      if (dailyCount + 1 > limits.platformOpenAIDailyRequests) {
        return {
          ok: false,
          httpStatus: 402,
          errorCode: 'QUOTA_EXCEEDED',
          message: `${limits.name} plan daily platform-funded OpenAI quota (${limits.platformOpenAIDailyRequests}) exhausted. Connect your own OpenAI BYOK key or upgrade.`
        };
      }

      if (monthlyCost + estimatedCostUsd > limits.platformOpenAIMonthlyBudgetUsd) {
        return {
          ok: false,
          httpStatus: 402,
          errorCode: 'QUOTA_EXCEEDED',
          message: `${limits.name} plan monthly platform-funded OpenAI budget (${limits.platformOpenAIMonthlyBudgetUsd.toFixed(2)}) reached. Connect your own OpenAI BYOK key or upgrade.`
        };
      }

      const reservationId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      this.db
        .prepare(
          `INSERT INTO platform_ai_reservations (id, uid, day_key, period_key, status, estimated_cost_usd, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?)`
        )
        .run(reservationId, uid, dayKey, periodKey, estimatedCostUsd, expiresAt, nowIso);

      return { ok: true, reservationId };
    });

    return runTx.immediate();
  }

  async reserveDemoOpenAIUsage(
    dailyRequestLimit: number,
    dailyUsdLimit: number,
    estimatedMaxCostUsd: number,
    ttlMs = 60_000,
    now = new Date()
  ): Promise<ReservationResult> {
    const scopeUid = '__platform_support_demo__';
    const costToReserve = Math.max(0.0001, Number(estimatedMaxCostUsd.toFixed(8)));
    const runTx = this.db.transaction((): ReservationResult => {
      const { dayKey, periodKey, nowIso } = getDateKeys(now);
      this.db
        .prepare("UPDATE platform_ai_reservations SET status = 'released' WHERE uid = ? AND status = 'reserved' AND expires_at <= ?")
        .run(scopeUid, nowIso);

      const row = this.db
        .prepare(
          `SELECT
            SUM(CASE WHEN day_key = ? AND status IN ('reserved', 'committed') THEN 1 ELSE 0 END) as daily_count,
            COALESCE(SUM(CASE WHEN day_key = ? AND status IN ('reserved', 'committed') THEN estimated_cost_usd ELSE 0 END), 0) as daily_cost
           FROM platform_ai_reservations WHERE uid = ?`
        )
        .get(dayKey, dayKey, scopeUid) as { daily_count: number | null; daily_cost: number | null };

      const dailyCount = Number(row?.daily_count ?? 0);
      const dailyCost = Number(row?.daily_cost ?? 0);

      if (dailyCount + 1 > dailyRequestLimit) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'DEMO_BUDGET_EXCEEDED',
          message: `Global daily support demonstration request limit (${dailyRequestLimit}/day UTC) reached. Please retry after 00:00 UTC or connect your own OpenAI BYOK key.`
        };
      }

      if (dailyCost + costToReserve > dailyUsdLimit + 1e-9) {
        return {
          ok: false,
          httpStatus: 429,
          errorCode: 'DEMO_BUDGET_EXCEEDED',
          message: `Global daily support demonstration USD budget (${dailyUsdLimit.toFixed(2)}/day UTC) reached. Please retry after 00:00 UTC or connect your own OpenAI BYOK key.`
        };
      }

      const reservationId = crypto.randomUUID();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      this.db
        .prepare(
          `INSERT INTO platform_ai_reservations (id, uid, day_key, period_key, status, estimated_cost_usd, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?)`
        )
        .run(reservationId, scopeUid, dayKey, periodKey, costToReserve, expiresAt, nowIso);

      return { ok: true, reservationId };
    });

    return runTx.immediate();
  }

  async commitPlatformOpenAIReservation(reservationId: string, actualCostUsd: number): Promise<void> {
    this.db
      .prepare("UPDATE platform_ai_reservations SET status = 'committed', estimated_cost_usd = ? WHERE id = ? AND status = 'reserved'")
      .run(Math.max(0, actualCostUsd), reservationId);
  }

  async releasePlatformOpenAIReservation(reservationId: string): Promise<void> {
    this.db
      .prepare("UPDATE platform_ai_reservations SET status = 'released' WHERE id = ? AND status = 'reserved'")
      .run(reservationId);
  }
}

function emptyUsageBucket(): ProviderUsageBucketSummary {
  return {
    requests: 0,
    successCount: 0,
    errorCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: 0
  };
}

function aggregateUsageSummary(
  events: ProviderUsageEventRow[],
  dayKey: string,
  periodKey: string
): ProviderUsageSummary {
  const platformManaged = emptyUsageBucket();
  const customerByok = emptyUsageBucket();
  let platformDailyRequestsUsed = 0;
  let platformMonthlyCostUsd = 0;

  for (const ev of events) {
    const bucket = ev.credential_mode === 'PLATFORM_MANAGED' ? platformManaged : customerByok;
    bucket.requests += 1;
    if (ev.request_status === 'success') {
      bucket.successCount += 1;
    } else {
      bucket.errorCount += 1;
    }
    bucket.inputTokens += Number(ev.input_tokens || 0);
    bucket.outputTokens += Number(ev.output_tokens || 0);
    bucket.totalTokens += Number(ev.total_tokens || 0);
    bucket.estimatedCostUsd = Number((bucket.estimatedCostUsd + Number(ev.estimated_cost_usd || 0)).toFixed(8));

    if (ev.credential_mode === 'PLATFORM_MANAGED' && ev.request_status === 'success') {
      if (ev.created_at.startsWith(dayKey)) {
        platformDailyRequestsUsed += 1;
      }
      if (ev.created_at.startsWith(periodKey)) {
        platformMonthlyCostUsd = Number((platformMonthlyCostUsd + Number(ev.estimated_cost_usd || 0)).toFixed(8));
      }
    }
  }

  return {
    platformManaged,
    customerByok,
    platformDailyRequestsUsed,
    platformMonthlyCostUsd
  };
}

export function createStoreFromEnv(sqliteDb?: Database.Database): AppStore {
  if (sqliteDb) {
    return new SqliteStore(sqliteDb);
  }
  if (isPostgresConfigured()) {
    return new PostgresStore();
  }
  throw new Error('STORE_NOT_CONFIGURED: Either PostgreSQL SQL_* env vars or an explicit SQLite handle is required.');
}
