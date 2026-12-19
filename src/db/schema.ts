import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex
} from 'drizzle-orm/pg-core';

export const schemaMigrations = pgTable('schema_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: text('applied_at').notNull()
});

export const subscriptions = pgTable(
  'subscriptions',
  {
    uid: text('uid').primaryKey(),
    email: text('email').notNull().default(''),
    plan: text('plan').notNull().default('free'),
    billingCycle: text('billing_cycle').notNull().default('monthly'),
    status: text('status').notNull().default('free'),
    mode: text('mode').notNull().default('sandbox'),
    provider: text('provider').notNull().default('none'),
    customerId: text('customer_id').notNull().default(''),
    subscriptionId: text('subscription_id').notNull().default(''),
    currentPeriodStart: text('current_period_start'),
    currentPeriodEnd: text('current_period_end'),
    gracePeriodEndsAt: text('grace_period_ends_at'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    index('idx_subscriptions_sub_id').on(table.subscriptionId),
    index('idx_subscriptions_cust_id').on(table.customerId)
  ]
);

export const webhookEvents = pgTable(
  'webhook_events',
  {
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payloadHash: text('payload_hash').notNull(),
    processedAt: text('processed_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.provider, table.eventId] })]
);

export const billingLedger = pgTable(
  'billing_ledger',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    eventType: text('event_type').notNull(),
    plan: text('plan').notNull(),
    billingCycle: text('billing_cycle').notNull(),
    amountCents: integer('amount_cents').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    mode: text('mode').notNull().default('sandbox'),
    referenceId: text('reference_id').notNull().default(''),
    createdAt: text('created_at').notNull()
  },
  (table) => [
    index('idx_billing_ledger_uid').on(table.uid, table.createdAt),
    uniqueIndex('uq_billing_ledger_ref')
      .on(table.referenceId, table.eventType)
      .where(sql`${table.referenceId} <> ''`)
  ]
);

export const usageMeters = pgTable('usage_meters', {
  uid: text('uid').primaryKey(),
  periodKey: text('period_key').notNull(),
  dayKey: text('day_key').notNull(),
  diagramGenerationsUsed: integer('diagram_generations_used').notNull().default(0),
  healthProbesToday: integer('health_probes_today').notNull().default(0),
  failoverTestsToday: integer('failover_tests_today').notNull().default(0),
  activeJobs: integer('active_jobs').notNull().default(0),
  updatedAt: text('updated_at').notNull()
});

export const quotaReservations = pgTable(
  'quota_reservations',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    meterType: text('meter_type').notNull(),
    units: integer('units').notNull().default(1),
    status: text('status').notNull().default('reserved'),
    usageApplied: boolean('usage_applied').notNull().default(false),
    expiresAt: text('expires_at').notNull(),
    lastRenewedAt: text('last_renewed_at'),
    resolvedAt: text('resolved_at'),
    createdAt: text('created_at').notNull()
  },
  (table) => [index('idx_quota_res_uid').on(table.uid, table.status, table.expiresAt)]
);

export const adminRoles = pgTable(
  'admin_roles',
  {
    uid: text('uid').primaryKey(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    grantedBy: text('granted_by').notNull(),
    grantedAt: text('granted_at').notNull(),
    revokedAt: text('revoked_at'),
    claimSyncStatus: text('claim_sync_status').notNull().default('pending_grant'),
    claimSyncAttempts: integer('claim_sync_attempts').notNull().default(0),
    claimLastError: text('claim_last_error').notNull().default(''),
    claimSyncedAt: text('claim_synced_at'),
    roleVersion: integer('role_version').notNull().default(1),
    claimSyncedRoleVersion: integer('claim_synced_role_version').notNull().default(0)
  },
  (table) => [index('idx_admin_roles_email').on(table.email)]
);

export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: text('id').primaryKey(),
    actorUid: text('actor_uid').notNull(),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    targetUid: text('target_uid').notNull().default(''),
    beforeJson: text('before_json').notNull().default('{}'),
    afterJson: text('after_json').notNull().default('{}'),
    ipHash: text('ip_hash').notNull().default(''),
    createdAt: text('created_at').notNull()
  },
  (table) => [index('idx_audit_created').on(table.createdAt)]
);

export const probeHistory = pgTable(
  'probe_history',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id').notNull(),
    uid: text('uid').notNull().default('system'),
    reachabilityStatus: text('reachability_status').notNull(),
    modelAvailability: text('model_availability').notNull(),
    httpStatus: integer('http_status'),
    latencyMs: integer('latency_ms'),
    errorCode: text('error_code').notNull().default(''),
    checkedAt: text('checked_at').notNull()
  },
  (table) => [index('idx_probe_provider').on(table.providerId, table.checkedAt)]
);

export const catalogVerifications = pgTable('catalog_verifications', {
  providerId: text('provider_id').primaryKey(),
  lastCheckedAt: text('last_checked_at').notNull(),
  httpStatus: integer('http_status'),
  latencyMs: integer('latency_ms'),
  reachabilityState: text('reachability_state').notNull(),
  verifiedByUid: text('verified_by_uid').notNull()
});

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    email: text('email').notNull(),
    subject: text('subject').notNull(),
    message: text('message').notNull(),
    priority: text('priority').notNull().default('normal'),
    status: text('status').notNull().default('open'),
    adminNotes: text('admin_notes').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('idx_tickets_uid').on(table.uid, table.createdAt)]
);

export const migrationRuns = pgTable('migration_runs', {
  runId: text('run_id').primaryKey(),
  backupSha256: text('backup_sha256').notNull(),
  phase: text('phase').notNull(),
  status: text('status').notNull(),
  conflictSummaryJson: text('conflict_summary_json').notNull().default('{}'),
  startedAt: text('started_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  completedAt: text('completed_at')
});

export const providerConnections = pgTable(
  'provider_connections',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    provider: text('provider').notNull(),
    credentialMode: text('credential_mode').notNull(),
    encryptedSecret: text('encrypted_secret').notNull(),
    encryptionKeyVersion: text('encryption_key_version').notNull(),
    keyLast4: text('key_last4').notNull().default(''),
    keyFingerprint: text('key_fingerprint').notNull().default(''),
    connectionStatus: text('connection_status').notNull(),
    lastErrorCode: text('last_error_code').notNull().default(''),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    lastValidatedAt: text('last_validated_at'),
    revokedAt: text('revoked_at')
  },
  (table) => [
    index('idx_provider_conn_tenant').on(table.tenantId, table.projectId),
    index('idx_provider_conn_project').on(table.projectId, table.provider, table.credentialMode)
  ]
);

export const providerUsageEvents = pgTable(
  'provider_usage_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    provider: text('provider').notNull(),
    credentialMode: text('credential_mode').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    totalTokens: integer('total_tokens').notNull().default(0),
    requestStatus: text('request_status').notNull(),
    errorCode: text('error_code').notNull().default(''),
    estimatedCostUsd: doublePrecision('estimated_cost_usd').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    requestId: text('request_id').notNull(),
    fallbackUsed: integer('fallback_used').notNull().default(0),
    createdAt: text('created_at').notNull()
  },
  (table) => [
    index('idx_provider_usage_tenant_mode').on(table.tenantId, table.credentialMode, table.createdAt),
    index('idx_provider_usage_project').on(table.tenantId, table.projectId, table.createdAt)
  ]
);

export const providerConfigurations = pgTable(
  'provider_configurations',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    projectId: text('project_id').notNull(),
    name: text('name').notNull().default('Default OpenAI Stack'),
    credentialMode: text('credential_mode').notNull().default('CUSTOMER_BYOK'),
    primaryProvider: text('primary_provider').notNull().default('openai'),
    primaryModel: text('primary_model').notNull(),
    fallbackProvider: text('fallback_provider').notNull().default('openai'),
    fallbackModel: text('fallback_model').notNull().default(''),
    fallbackEnabled: integer('fallback_enabled').notNull().default(0),
    maxOutputTokens: integer('max_output_tokens').notNull().default(512),
    temperature: doublePrecision('temperature').notNull().default(0.2),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [index('idx_provider_cfg_tenant_proj').on(table.tenantId, table.projectId, table.updatedAt)]
);

export const platformAiReservations = pgTable(
  'platform_ai_reservations',
  {
    id: text('id').primaryKey(),
    uid: text('uid').notNull(),
    dayKey: text('day_key').notNull(),
    periodKey: text('period_key').notNull(),
    status: text('status').notNull().default('reserved'),
    estimatedCostUsd: doublePrecision('estimated_cost_usd').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    createdAt: text('created_at').notNull()
  },
  (table) => [index('idx_platform_ai_res_uid').on(table.uid, table.status, table.dayKey, table.periodKey)]
);
