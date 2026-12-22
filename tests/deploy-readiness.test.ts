import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { validateCloudRunManifest } from '../scripts/validate-cloud-run-manifest.ts';
import { OPENAI_MODEL_REGISTRY_LAST_REFRESHED } from '../server/providers/openaiModels.ts';
import { createApp } from '../server.ts';
import { setTokenVerifierForTest, type VerifiedUser } from '../server/auth.ts';
import { reconcilePaddleCutoverWindow, type PaddleWebhookEvent } from '../server/billing.ts';
import { openDatabase } from '../server/db.ts';
import { classifyPgConnections, inspectPgConnectionReserve, type PgActivityRow } from '../server/pgReserveMonitor.ts';
import { PostgresStore } from '../server/store.ts';
import {
  assertPoolMatchesBudget,
  createPool,
  isPostgresConfigured,
  validatePoolBudgetConfig
} from '../src/db/index.ts';

const VALID_ENV = {
  NODE_ENV: 'production',
  BILLING_ENV: 'production',
  MAX_CLOUD_RUN_INSTANCES: '8',
  PG_POOL_MAX: '5',
  PG_APP_CONNECTION_BUDGET: '42'
} as unknown as NodeJS.ProcessEnv;

function buildManifestYaml(overrides: {
  serviceAccountName?: string;
  project?: string;
  region?: string;
  minScale?: string;
  maxScale?: string;
  pgPoolMax?: string;
  maxInstances?: string;
  appBudget?: string;
  cloudSqlInstance?: string;
  sqlUser?: string;
  extraEnvYaml?: string;
} = {}): string {
  const sa = overrides.serviceAccountName ?? 'ai-stack-runtime@rajibs-mlb-system-svnio.iam.gserviceaccount.com';
  const proj = overrides.project ?? 'rajibs-mlb-system-svnio';
  const region = overrides.region ?? 'asia-southeast1';
  const minScale = overrides.minScale ?? '0';
  const maxScale = overrides.maxScale ?? '8';
  const pgPoolMax = overrides.pgPoolMax ?? '5';
  const maxInstances = overrides.maxInstances ?? '8';
  const appBudget = overrides.appBudget ?? '42';
  const sqlInstance = overrides.cloudSqlInstance ?? 'rajibs-mlb-system-svnio:asia-southeast1:ai-stack-studio-pg';

  return `
apiVersion: serving.knative.dev/v1
kind: Service
metadata:
  name: ai-stack-studio
  labels:
    cloud.googleapis.com/location: ${region}
    gcp-project: ${proj}
spec:
  template:
    metadata:
      annotations:
        autoscaling.knative.dev/minScale: "${minScale}"
        autoscaling.knative.dev/maxScale: "${maxScale}"
        run.googleapis.com/cloudsql-instances: ${sqlInstance}
    spec:
      serviceAccountName: ${sa}
      containers:
        - name: ai-stack-studio-api
          image: asia-southeast1-docker.pkg.dev/${proj}/ai-stack-studio/app:v1
          env:
            - name: NODE_ENV
              value: production
            - name: BILLING_ENV
              value: production
            - name: PADDLE_ENV
              value: production
            - name: BILLING_MAINTENANCE_MODE\n              value: "true"
            - name: PG_POOL_MAX
              value: "${pgPoolMax}"
            - name: MAX_CLOUD_RUN_INSTANCES
              value: "${maxInstances}"
            - name: PG_APP_CONNECTION_BUDGET
              value: "${appBudget}"
            - name: SQL_HOST
              value: /cloudsql/${sqlInstance}
            - name: SQL_USER
              value: ${overrides.sqlUser ?? 'ai_stack_app'}
${overrides.extraEnvYaml ?? ''}
      volumes:
        - name: cloudsql
          cloudSqlInstance:
            instances:
              - ${sqlInstance}
`;
}

describe('Phase 5 Deployment Readiness — Connection Budget & Manifest Validation', () => {
  it('1. Connection budget: 8x5=40 passes; 9x5=45 and 8x6=48 fail; missing/malformed/reduced budgets fail', () => {
    const ok = validatePoolBudgetConfig(VALID_ENV);
    expect(ok.fleetMaxConnections).toBe(40);
    expect(ok.headroomConnections).toBe(2);

    expect(() =>
      validatePoolBudgetConfig({ ...VALID_ENV, MAX_CLOUD_RUN_INSTANCES: '9', PG_POOL_MAX: '5' })
    ).toThrow('PG_FLEET_POOL_EXCEEDS_CEILING');

    expect(() =>
      validatePoolBudgetConfig({ ...VALID_ENV, MAX_CLOUD_RUN_INSTANCES: '8', PG_POOL_MAX: '6' })
    ).toThrow('PG_FLEET_POOL_EXCEEDS_CEILING');

    expect(() =>
      validatePoolBudgetConfig({ NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv)
    ).toThrow('PG_CONFIG_MISSING');

    for (const badVal of ['', '0', '-1', '5.5', 'abc']) {
      expect(() =>
        validatePoolBudgetConfig({ ...VALID_ENV, PG_POOL_MAX: badVal })
      ).toThrow();
    }

    expect(() =>
      validatePoolBudgetConfig({ ...VALID_ENV, PG_APP_CONNECTION_BUDGET: '30' })
    ).toThrow('PG_APP_CONNECTION_BUDGET_UNAPPROVED');
  });

  it('2. Actual pg.Pool options.max mismatch fails closed without silent defaults', () => {
    const budget = validatePoolBudgetConfig(VALID_ENV);
    const matchingPool = { options: { max: 5 } } as unknown as Pool;
    const mismatchedPool = { options: { max: 8 } } as unknown as Pool;

    expect(() => assertPoolMatchesBudget(matchingPool, budget)).not.toThrow();
    expect(() => assertPoolMatchesBudget(mismatchedPool, budget)).toThrow('PG_POOL_ACTUAL_MAX_MISMATCH');
  });

  it('3. Checked-in manifest passes with the dedicated runtime SA, KMS key and Secret Manager-backed OPENAI_API_KEY', () => {
    const checkedInPath = path.resolve(process.cwd(), 'deploy/cloud-run.service.yaml');
    const raw = fs.readFileSync(checkedInPath, 'utf-8');
    expect(raw).not.toMatch(/PENDING_DEDICATED_CLOUD_RUN_SA/);
    expect(raw).toContain('serviceAccountName: ai-stack-studio-runtime@rajibs-mlb-system-svnio.iam.gserviceaccount.com');
    expect(raw).toContain('projects/rajibs-mlb-system-svnio/locations/asia-southeast1/keyRings/ai-stack-studio/cryptoKeys/byok-credentials-kek');
    expect(raw).toMatch(/name: OPENAI_API_KEY\s+valueFrom:\s+secretKeyRef:\s+name: openai-api-key\s+key: latest/);
    expect(raw).not.toMatch(/sk-[A-Za-z0-9]/);
    const res = validateCloudRunManifest({ manifestPath: checkedInPath, runtimeEnv: VALID_ENV });
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.budget.fleetMaxConnections).toBe(40);
  });

  it('4. Structural YAML validator rejects comment decoys, unused blocks, preview SA, duplicate env vars, wrong project/region, and manifest/env mismatch', () => {
    // Comment decoy cannot satisfy missing active maxScale
    const commentDecoyYaml = buildManifestYaml().replace(
      'autoscaling.knative.dev/maxScale: "8"',
      '# autoscaling.knative.dev/maxScale: "8"\n        autoscaling.knative.dev/maxScale: "12"'
    );
    expect(validateCloudRunManifest({ yamlContent: commentDecoyYaml }).ok).toBe(false);

    // Preview SA rejected
    const previewSaYaml = buildManifestYaml({
      serviceAccountName: 'ais-sandbox@ais-asia-southeast1-9d0c11619a.iam.gserviceaccount.com'
    });
    expect(validateCloudRunManifest({ yamlContent: previewSaYaml }).errors.join(' ')).toContain('FORBIDDEN_PREVIEW_SA');

    // Wrong project or region rejected
    expect(
      validateCloudRunManifest({ yamlContent: buildManifestYaml({ project: 'wrong-project' }) }).errors.join(' ')
    ).toContain('PROJECT_MISMATCH');
    expect(
      validateCloudRunManifest({ yamlContent: buildManifestYaml({ region: 'us-central1' }) }).errors.join(' ')
    ).toContain('REGION_MISMATCH');

    // Duplicate env var rejected
    const dupEnvYaml = buildManifestYaml({
      extraEnvYaml: '            - name: PG_POOL_MAX\n              value: "20"'
    });
    expect(validateCloudRunManifest({ yamlContent: dupEnvYaml }).errors.join(' ')).toContain('DUPLICATE_ENV_VARS');

    // Manifest/runtime mismatch rejected
    const mismatchRes = validateCloudRunManifest({
      yamlContent: buildManifestYaml(),
      runtimeEnv: { ...VALID_ENV, MAX_CLOUD_RUN_INSTANCES: '4' }
    });
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.errors.join(' ')).toContain('RUNTIME_ENV_INSTANCES_MISMATCH');

    // Duplicate .env.example key rejected
    const dupDotenvRes = validateCloudRunManifest({
      yamlContent: buildManifestYaml(),
      envExampleContent: 'PG_POOL_MAX="5"\nPG_POOL_MAX="5"\n'
    });
    expect(dupDotenvRes.ok).toBe(false);
    expect(dupDotenvRes.errors.join(' ')).toContain('DUPLICATE_ENV_EXAMPLE_KEYS');
  });

  it('5. Out-of-band PG reserve monitor ignores background workers, verifies bounded read-only SQL, and alerts above 5 non-app connections', async () => {
    const sampleRows: PgActivityRow[] = [
      { pid: 1, backend_type: 'io worker', usename: '', application_name: '', client_addr: '', state: '', backend_start: '' },
      { pid: 2, backend_type: 'checkpointer', usename: '', application_name: '', client_addr: '', state: '', backend_start: '' },
      { pid: 3, backend_type: 'autovacuum launcher', usename: 'cloudsqladmin', application_name: '', client_addr: '', state: '', backend_start: '' },
      { pid: 10, backend_type: 'client backend', usename: 'cloudsqladmin', application_name: 'cloudsqlagent', client_addr: '127.0.0.1', state: 'idle', backend_start: '' },
      { pid: 11, backend_type: 'client backend', usename: 'cloudsqladmin', application_name: 'cloudsqlagent', client_addr: '127.0.0.1', state: 'idle', backend_start: '' },
      { pid: 12, backend_type: 'client backend', usename: 'ai_studio_admin', application_name: 'AI_STUDIO', client_addr: 'local_socket', state: 'active', backend_start: '' },
      { pid: 20, backend_type: 'client backend', usename: 'ai_studio_app_user', application_name: 'node-pg', client_addr: '10.0.0.1', state: 'idle', backend_start: '' }
    ];

    const healthyReport = classifyPgConnections(sampleRows);
    expect(healthyReport.excludedBackgroundWorkers).toBe(3);
    expect(healthyReport.nonApplicationConnections).toBe(3);
    expect(healthyReport.applicationConnections).toBe(1);
    expect(healthyReport.ok).toBe(true);

    // Exceed maintenance reserve (>5 non-app client backends)
    const exceededRows: PgActivityRow[] = [
      ...sampleRows,
      { pid: 13, backend_type: 'client backend', usename: 'ai_studio_admin', application_name: 'mig', client_addr: '127.0.0.1', state: 'active', backend_start: '' },
      { pid: 14, backend_type: 'client backend', usename: 'ai_studio_admin', application_name: 'ops1', client_addr: '127.0.0.1', state: 'active', backend_start: '' },
      { pid: 15, backend_type: 'client backend', usename: 'ai_studio_admin', application_name: 'ops2', client_addr: '127.0.0.1', state: 'active', backend_start: '' }
    ];
    const alertReport = classifyPgConnections(exceededRows);
    expect(alertReport.nonApplicationConnections).toBe(6);
    expect(alertReport.ok).toBe(false);
    expect(alertReport.alerts[0]).toContain('NON_APP_RESERVE_EXCEEDED');

    // Verify bounded READ ONLY query contract & no pg_stat_activity in HTTP server handlers
    const executedSql: string[] = [];
    let released = false;
    const fakePool = {
      connect: async () => ({
        query: async <T extends Record<string, unknown>>(sql: string) => {
          executedSql.push(sql);
          return { rows: sampleRows as unknown as T[] };
        },
        release: () => {
          released = true;
        }
      })
    };
    const boundedReport = await inspectPgConnectionReserve(fakePool);
    expect(boundedReport.ok).toBe(true);
    expect(released).toBe(true);
    expect(executedSql.some((s) => s.includes('BEGIN READ ONLY'))).toBe(true);
    expect(executedSql.some((s) => s.includes('statement_timeout'))).toBe(true);
    expect(executedSql.some((s) => s.includes('LIMIT $1'))).toBe(true);

    const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf-8');
    expect(serverSource).not.toContain('pg_stat_activity');
    expect(serverSource).not.toContain('inspectPgConnectionReserve');
  });

  it('6. Maintenance mode suspends billing mutations/webhooks (503 Retry-After: 60) while keeping catalog and health available', async () => {
    const db = openDatabase(':memory:');
    const users: Record<string, VerifiedUser> = {
      u1: { uid: 'u1', email: 'u1@example.com', emailVerified: true }
    };
    setTokenVerifierForTest(async (t) => users[t]);
    process.env.BILLING_MAINTENANCE_MODE = 'true';

    const { app } = createApp({ db, billingEnv: 'sandbox' });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${url}/api/health`);
      expect(health.status).toBe(200);

      const catalog = await fetch(`${url}/api/catalog/providers`);
      expect(catalog.status).toBe(200);

      const checkout = await fetch(`${url}/api/billing/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer u1' },
        body: JSON.stringify({ plan: 'pro', billingCycle: 'monthly' })
      });
      expect(checkout.status).toBe(503);
      expect(checkout.headers.get('retry-after')).toBe('60');

      const webhook = await fetch(`${url}/api/webhooks/paddle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      expect(webhook.status).toBe(503);
      expect(webhook.headers.get('retry-after')).toBe('60');
    } finally {
      delete process.env.BILLING_MAINTENANCE_MODE;
      setTokenVerifierForTest(null);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  });
});

const hasPostgres = isPostgresConfigured();

describe.skipIf(!hasPostgres)('Phase 5 Forward-Only Rollback Compatibility & Live Reserve Verification', () => {
  const pool = createPool();
  const store = new PostgresStore();
  const prefix = `rb_compat_${Date.now()}`;

  afterAll(async () => {
    await pool.query('DELETE FROM admin_roles WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM quota_reservations WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM usage_meters WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM billing_ledger WHERE uid LIKE $1 OR reference_id LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM webhook_events WHERE event_id LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM subscriptions WHERE uid LIKE $1', [`${prefix}%`]);
  });

  it('1. Revision N-1 admin_roles queries and billing/usage integrity survive rollback against Revision N PostgreSQL schema without SQLite write-back', async () => {
    const uid = `${prefix}_user`;
    const adminUid = `${prefix}_admin`;
    const nowIso = new Date().toISOString();

    // Simulate Revision N-1 INSERT into admin_roles omitting new revision N columns (role_version, claim_synced_role_version)
    await pool.query(
      `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at, claim_sync_status, claim_sync_attempts, claim_last_error)
       VALUES ($1, 'rbadmin@example.com', 'support_admin', 'rb_test', $2, NULL, 'synced', 1, '')`,
      [adminUid, nowIso]
    );
    const revNRow = await store.getAdminRoleRecord(adminUid);
    expect(revNRow?.role_version).toBe(1);
    expect(revNRow?.claim_synced_role_version).toBe(0);

    // Activate subscription, apply usage, reserve+commit quota, then replay Paddle window
    const evt1: PaddleWebhookEvent = {
      event_id: `${prefix}_evt_1`,
      event_type: 'subscription.activated',
      data: {
        id: `${prefix}_sub_1`,
        customer_id: `${prefix}_ctm_1`,
        status: 'active',
        custom_data: { uid, email: 'rbuser@example.com', plan: 'pro', billingCycle: 'monthly' }
      }
    };
    const replay1 = await reconcilePaddleCutoverWindow(store, {
      mode: 'live',
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ data: [evt1, evt1] })
      })
    });
    expect(replay1.applied).toBe(1);
    expect(replay1.duplicates).toBe(1);

    const r = await store.reserveQuota(uid, 'diagram', 1, 'production', 30_000);
    expect(r.ok).toBe(true);
    const committed = await store.commitReservation(r.reservationId!);
    expect(committed.committed).toBe(true);

    // Verify usage_applied, subscription, usage_meters, and ledger integrity under Revision N-1 style projection
    const subRes = await pool.query<{ plan: string; status: string }>('SELECT plan, status FROM subscriptions WHERE uid = $1', [uid]);
    expect(subRes.rows[0]).toEqual({ plan: 'pro', status: 'active' });

    const meterRes = await pool.query<{ diagram_generations_used: number; active_jobs: number }>(
      'SELECT diagram_generations_used, active_jobs FROM usage_meters WHERE uid = $1',
      [uid]
    );
    expect(meterRes.rows[0]).toEqual({ diagram_generations_used: 1, active_jobs: 0 });

    const qrRes = await pool.query<{ usage_applied: boolean; status: string }>(
      'SELECT usage_applied, status FROM quota_reservations WHERE id = $1',
      [r.reservationId!]
    );
    expect(qrRes.rows[0]).toEqual({ usage_applied: true, status: 'committed' });

    const ledgerRes = await pool.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM billing_ledger WHERE uid = $1', [uid]);
    expect(Number(ledgerRes.rows[0]?.c ?? 0)).toBe(1);
  });

  it('2. Live PostgreSQL out-of-band reserve check confirms client backends stay within 5-connection maintenance reserve', async () => {
    const liveReport = await inspectPgConnectionReserve(pool);
    expect(liveReport.ok).toBe(true);
    expect(liveReport.nonApplicationConnections).toBeLessThanOrEqual(5);
    expect(liveReport.excludedBackgroundWorkers).toBeGreaterThanOrEqual(1);
  });

});

describe('Final Engineering Gate — Manifest Billing Maintenance & Evidence Accuracy', () => {
  it('7. Amendment E & A: Manifest validator preserves BILLING_MAINTENANCE_MODE="true" in preparation, rejects unapproved disable, allows authorized post-cutover, and rejects deprecated/shut-down demo models', () => {
    const prepOk = validateCloudRunManifest({ yamlContent: buildManifestYaml() });
    expect(prepOk.ok).toBe(true);

    const unapprovedDisableYaml = buildManifestYaml().replace(
      'BILLING_MAINTENANCE_MODE\n              value: "true"',
      'BILLING_MAINTENANCE_MODE\n              value: "false"'
    );
    const prepFail = validateCloudRunManifest({ yamlContent: unapprovedDisableYaml });
    expect(prepFail.ok).toBe(false);
    expect(prepFail.errors.join(' ')).toContain('UNAPPROVED_BILLING_MAINTENANCE_DISABLE');

    const cutoverOk = validateCloudRunManifest({
      yamlContent: unapprovedDisableYaml,
      deploymentPhase: 'post_cutover',
      allowBillingCutover: true
    });
    expect(cutoverOk.ok).toBe(true);

    const cutoverStillPaused = validateCloudRunManifest({
      yamlContent: buildManifestYaml(),
      deploymentPhase: 'post_cutover',
      allowBillingCutover: true
    });
    expect(cutoverStillPaused.ok).toBe(false);
    expect(cutoverStillPaused.errors.join(' ')).toContain('POST_CUTOVER_MAINTENANCE_STILL_ENABLED');

    const deprecatedDemoYaml = buildManifestYaml({
      extraEnvYaml: '            - name: OPENAI_DEMO_PRIMARY_MODEL\n              value: "gpt-4.1-mini"'
    });
    const depModelRes = validateCloudRunManifest({ yamlContent: deprecatedDemoYaml });
    expect(depModelRes.ok).toBe(false);
    expect(depModelRes.errors.join(' ')).toContain('INVALID_DEMO_MODEL_OPENAI_DEMO_PRIMARY_MODEL');

    const shutdownDemoYaml = buildManifestYaml({
      extraEnvYaml: '            - name: OPENAI_DEMO_PRIMARY_MODEL\n              value: "gpt-4.1-nano"'
    });
    const shutModelRes = validateCloudRunManifest({ yamlContent: shutdownDemoYaml });
    expect(shutModelRes.ok).toBe(false);
    expect(shutModelRes.errors.join(' ')).toContain('INVALID_DEMO_MODEL_OPENAI_DEMO_PRIMARY_MODEL');

    const shutdownO4MiniYaml = buildManifestYaml({
      extraEnvYaml: '            - name: OPENAI_DEMO_FALLBACK_MODEL\n              value: "o4-mini"'
    });
    const shutO4Res = validateCloudRunManifest({ yamlContent: shutdownO4MiniYaml });
    expect(shutO4Res.ok).toBe(false);
    expect(shutO4Res.errors.join(' ')).toContain('INVALID_DEMO_MODEL_OPENAI_DEMO_FALLBACK_MODEL');

    // Rule 6: TRUST_CLOUDFLARE_PROXY="true" requires CLOUDFLARE_ORIGIN_VERIFY_SECRET via secretKeyRef
    const cfWithoutSecretYaml = buildManifestYaml({
      extraEnvYaml: '            - name: TRUST_CLOUDFLARE_PROXY\n              value: "true"'
    });
    const cfWithoutSecretRes = validateCloudRunManifest({ yamlContent: cfWithoutSecretYaml });
    expect(cfWithoutSecretRes.ok).toBe(false);
    expect(cfWithoutSecretRes.errors.join(' ')).toContain('MISSING_CLOUDFLARE_ORIGIN_VERIFY_SECRET');

    const cfWithPlaintextSecretYaml = buildManifestYaml({
      extraEnvYaml:
        '            - name: TRUST_CLOUDFLARE_PROXY\n              value: "true"\n            - name: CLOUDFLARE_ORIGIN_VERIFY_SECRET\n              value: "not-a-secret-ref"'
    });
    const cfWithPlaintextRes = validateCloudRunManifest({ yamlContent: cfWithPlaintextSecretYaml });
    expect(cfWithPlaintextRes.ok).toBe(false);
    expect(cfWithPlaintextRes.errors.join(' ')).toContain('MISSING_CLOUDFLARE_ORIGIN_VERIFY_SECRET');

    const cfWithSecretRefYaml = buildManifestYaml({
      extraEnvYaml:
        '            - name: TRUST_CLOUDFLARE_PROXY\n              value: "true"\n            - name: CLOUDFLARE_ORIGIN_VERIFY_SECRET\n              valueFrom:\n                secretKeyRef:\n                  name: cloudflare-origin-verify-secret\n                  key: latest'
    });
    const cfWithSecretRefRes = validateCloudRunManifest({ yamlContent: cfWithSecretRefYaml });
    expect(cfWithSecretRefRes.ok).toBe(true);

    const badSqlUserYaml = buildManifestYaml({ sqlUser: 'unrecognized_db_role' });
    const badSqlUserRes = validateCloudRunManifest({ yamlContent: badSqlUserYaml });
    expect(badSqlUserRes.ok).toBe(false);
    expect(badSqlUserRes.errors.join(' ')).toContain('SQL_USER_MONITOR_MISMATCH');

    const repoManifestPath = path.resolve(process.cwd(), 'deploy/cloud-run.service.yaml');
    const repoResult = validateCloudRunManifest({ manifestPath: repoManifestPath });
    expect(repoResult.ok).toBe(true);
  });

  it('8. Final Gate Suite 10: Evidence documents accurately reflect git state, model refresh date, and pending live proof without fabricated IDs', () => {
    const partnerDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs/openai-partner-evidence.md'), 'utf-8');
    const securityDoc = fs.readFileSync(path.resolve(process.cwd(), 'docs/openai-security-model.md'), 'utf-8');

    // Accurate git state & undeployed branch status
    expect(partnerDoc).toContain('957bdb7');
    expect(partnerDoc).toContain('fix/openai-p0-cut');
    expect(partnerDoc).toMatch(/not yet merged or deployed|has NOT been deployed yet/i);

    // Model registry refresh date matches code constant
    expect(partnerDoc).toContain(OPENAI_MODEL_REGISTRY_LAST_REFRESHED);

    // Live demo and BYOK request IDs must be explicitly pending (never fabricated)
    expect(partnerDoc).toMatch(/Live Support Demo Request ID:.*PENDING/i);
    expect(partnerDoc).toMatch(/Live Signed-In BYOK Request ID:.*PENDING/i);
    expect(partnerDoc).not.toMatch(/Live Support Demo Request ID:.*\b(req|resp)_[A-Za-z0-9_-]{6,}\b/);
    expect(partnerDoc).not.toMatch(/Live Signed-In BYOK Request ID:.*\b(req|resp)_[A-Za-z0-9_-]{6,}\b/);

    // Security model accurately documents Cloudflare trust boundary, Turnstile expiry/action, bounded demo timeout, and billing maintenance preservation
    expect(securityDoc).toContain('X-Origin-Verify');
    expect(securityDoc).toContain('challenge_ts');
    expect(securityDoc).toContain('DEMO_RESERVATION_TTL_MS');
    expect(securityDoc).toContain('BILLING_MAINTENANCE_MODE: "true"');
  });
});
