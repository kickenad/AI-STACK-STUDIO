import 'dotenv/config';
import SqliteDatabase from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runSqliteToPostgresMigration } from '../scripts/migrate-sqlite-to-pg.ts';
import { createApp } from '../server.ts';
import {
  setFirebaseAdminSyncClientForTest,
  setTokenVerifierForTest,
  type VerifiedUser
} from '../server/auth.ts';
import {
  processPaddleWebhook,
  reconcilePaddleCutoverWindow,
  verifyPaddleSignature,
  type PaddleWebhookEvent
} from '../server/billing.ts';
import { runMigrations as runSqliteMigrations } from '../server/db.ts';
import {
  commitReservation,
  getEffectiveEntitlements,
  releaseReservation,
  renewReservation,
  reserveQuota
} from '../server/quota.ts';
import { PostgresStore } from '../server/store.ts';
import { createPool, isPostgresConfigured, withTransientPgRetry } from '../src/db/index.ts';

function signPaddlePayload(rawBody: string, secret: string, tsSeconds = Math.floor(Date.now() / 1000)) {
  const h1 = crypto.createHmac('sha256', secret).update(`${tsSeconds}:${rawBody}`).digest('hex');
  return `ts=${tsSeconds};h1=${h1}`;
}

const hasPostgres = isPostgresConfigured();

describe.skipIf(!hasPostgres)('Cloud SQL PostgreSQL Hardening & Concurrency Suite', () => {
  const runTag = `tpg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const prefix = `test_pg_${runTag}`;
  const pool = createPool();
  const store = new PostgresStore();

  let tmpDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  const superAdminUid = `${prefix}_super`;
  const targetAdminUid = `${prefix}_subadmin`;
  const customerUid = `${prefix}_cust`;

  const USERS: Record<string, VerifiedUser> = {
    'pg-token-super': { uid: superAdminUid, email: 'pgfounder@example.com', emailVerified: true },
    'pg-token-subadmin': { uid: targetAdminUid, email: 'pgsubadmin@example.com', emailVerified: true },
    'pg-token-cust': { uid: customerUid, email: 'pgcust@example.com', emailVerified: true }
  };

  async function cleanupTestRows() {
    await pool.query('DELETE FROM quota_reservations WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM usage_meters WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM billing_ledger WHERE uid LIKE $1 OR reference_id LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM webhook_events WHERE event_id LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM subscriptions WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM admin_roles WHERE uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM admin_audit_logs WHERE actor_uid LIKE $1 OR target_uid LIKE $1', [`${prefix}%`]);
    await pool.query('DELETE FROM migration_runs WHERE run_id LIKE $1', [`${prefix}%`]);
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stack-pg-test-'));
    process.env.PADDLE_WEBHOOK_SECRET = 'whsec_pg_test_secret_12345';
    process.env.BOOTSTRAP_ADMIN_EMAIL = 'pgfounder@example.com';

    setTokenVerifierForTest(async (token) => {
      const user = USERS[token];
      if (!user) throw new Error('Invalid test token');
      return user;
    });

    const { app } = createApp({
      store,
      billingEnv: 'sandbox',
      geminiSvgGenerator: async () => ({
        svgMarkup: '<svg viewBox="0 0 100 100"><g id="l1"><text>PG</text></g></svg>',
        previewPngDataUrl: null,
        notes: 'pg'
      })
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      });
  });

  afterAll(async () => {
    delete process.env.BILLING_MAINTENANCE_MODE;
    setTokenVerifierForTest(null);
    setFirebaseAdminSyncClientForTest(null);
    await closeServer();
    await cleanupTestRows();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. Concurrent missing-row usage_meters initialization produces zero 23505 errors and strictly caps concurrency', async () => {
    const uid = `${prefix}_missing_row`;
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () => reserveQuota(store, uid, 'diagram', 1, 'sandbox', 30_000))
    );

    const successes = attempts.filter((a) => a.ok);
    const concurrencyRejects = attempts.filter((a) => !a.ok && a.httpStatus === 429);
    expect(successes).toHaveLength(1);
    expect(concurrencyRejects).toHaveLength(7);

    const ent = await getEffectiveEntitlements(store, uid, 'sandbox');
    expect(ent.usage.activeJobs).toBe(1);
    await releaseReservation(store, successes[0].reservationId!);
  });

  it('2. Simultaneous commit vs expiry & late completion after expiry maintain exactly-once meter accounting', async () => {
    const uid = `${prefix}_race_expiry`;
    const t0 = new Date('2026-12-18T10:00:00.000Z');
    const r1 = await reserveQuota(store, uid, 'diagram', 1, 'sandbox', 5_000, t0);
    expect(r1.ok).toBe(true);

    // After expiry (t1 = t0 + 10s), run reserveQuota (which sweeps r1 -> expired) AND commitReservation(r1) concurrently!
    const t1 = new Date(t0.getTime() + 10_000);
    const [r2, commitOutcome] = await Promise.all([
      reserveQuota(store, uid, 'diagram', 1, 'sandbox', 30_000, t1),
      commitReservation(store, r1.reservationId!, t1)
    ]);

    // r1 was valid work completed after expiry: its meter increment MUST apply once, and NEVER twice on repeat commit!
    expect(commitOutcome.committed).toBe(true);
    const repeatCommit = await commitReservation(store, r1.reservationId!, t1);
    expect(repeatCommit.committed).toBe(false);
    expect(repeatCommit.alreadyApplied).toBe(true);

    if (r2.ok && r2.reservationId) {
      await releaseReservation(store, r2.reservationId, t1);
    }

    const ent = await getEffectiveEntitlements(store, uid, 'sandbox', t1);
    expect(ent.usage.diagramGenerationsUsed).toBe(1);
    expect(ent.usage.activeJobs).toBe(0);
  });

  it('3. Simultaneous commit vs release race guarantees mutually exclusive outcome', async () => {
    const uid = `${prefix}_race_release`;
    const r = await reserveQuota(store, uid, 'probe', 1, 'sandbox', 30_000);
    expect(r.ok).toBe(true);

    const [commitRes, releaseRes] = await Promise.all([
      commitReservation(store, r.reservationId!),
      releaseReservation(store, r.reservationId!)
    ]);

    // Exactly one of commit or release succeeds
    expect(Number(commitRes.committed) + Number(releaseRes.released)).toBe(1);

    const ent = await getEffectiveEntitlements(store, uid, 'sandbox');
    expect(ent.usage.healthProbesToday).toBe(commitRes.committed ? 1 : 0);
    expect(ent.usage.activeJobs).toBe(0);
  });

  it('4. Lease renewal extends long-running reservations past initial 60s window', async () => {
    const uid = `${prefix}_renew`;
    const t0 = new Date('2026-12-18T11:00:00.000Z');
    const r1 = await reserveQuota(store, uid, 'diagram', 1, 'sandbox', 60_000, t0);
    expect(r1.ok).toBe(true);

    // Renew at T0 + 40s for another 60s (expires at T0 + 100s)
    const tRenew = new Date(t0.getTime() + 40_000);
    const renewed = await renewReservation(store, r1.reservationId!, 60_000, tRenew);
    expect(renewed.renewed).toBe(true);

    // At T0 + 75s (past original 60s!), r1 MUST still hold the concurrency slot (blocks r2 with 429)
    const tLateCheck = new Date(t0.getTime() + 75_000);
    const r2 = await reserveQuota(store, uid, 'diagram', 1, 'sandbox', 60_000, tLateCheck);
    expect(r2.ok).toBe(false);
    expect(r2.httpStatus).toBe(429);

    await commitReservation(store, r1.reservationId!, tLateCheck);
    const ent = await getEffectiveEntitlements(store, uid, 'sandbox', tLateCheck);
    expect(ent.usage.diagramGenerationsUsed).toBe(1);
    expect(ent.usage.activeJobs).toBe(0);
  });

  it('5. Paddle maintenance mode returns 503 Retry-After, stale signatures fail, and cutover replay deduplicates', async () => {
    const eventId = `${prefix}_evt_1`;
    const bodyObj: PaddleWebhookEvent = {
      event_id: eventId,
      event_type: 'subscription.activated',
      data: {
        id: `${prefix}_sub_1`,
        customer_id: `${prefix}_ctm_1`,
        status: 'active',
        custom_data: { uid: customerUid, email: 'pgcust@example.com', plan: 'pro', billingCycle: 'monthly' }
      }
    };
    const rawBody = JSON.stringify(bodyObj);

    // Stale ts (> 300s old) rejected
    const staleSig = signPaddlePayload(rawBody, process.env.PADDLE_WEBHOOK_SECRET!, Math.floor(Date.now() / 1000) - 600);
    expect(verifyPaddleSignature(rawBody, staleSig, process.env.PADDLE_WEBHOOK_SECRET!)).toBe(false);

    // Maintenance mode blocks webhook, checkout, cancel, reconcile with 503 + Retry-After: 60
    process.env.BILLING_MAINTENANCE_MODE = 'true';
    const maintWebhook = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Paddle-Signature': signPaddlePayload(rawBody, process.env.PADDLE_WEBHOOK_SECRET!)
      },
      body: rawBody
    });
    expect(maintWebhook.status).toBe(503);
    expect(maintWebhook.headers.get('retry-after')).toBe('60');

    const maintCheckout = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pg-token-cust' },
      body: JSON.stringify({ plan: 'pro', billingCycle: 'monthly' })
    });
    expect(maintCheckout.status).toBe(503);
    expect(maintCheckout.headers.get('retry-after')).toBe('60');
    delete process.env.BILLING_MAINTENANCE_MODE;

    // Normal webhook succeeds
    const okRes = await processPaddleWebhook(store, bodyObj, 'live');
    expect(okRes.applied).toBe(true);

    // Same event_id with divergent payload flags mismatch and is ignored
    const mismatchRes = await processPaddleWebhook(
      store,
      { ...bodyObj, data: { ...bodyObj.data, status: 'canceled' } },
      'live'
    );
    expect(mismatchRes.duplicate).toBe(true);
    expect(mismatchRes.applied).toBe(false);
    expect(mismatchRes.payloadMismatch).toBe(true);

    // Cutover reconciliation replays one existing + one missed event
    const eventId2 = `${prefix}_evt_2`;
    const event2: PaddleWebhookEvent = {
      event_id: eventId2,
      event_type: 'subscription.updated',
      data: {
        id: `${prefix}_sub_1`,
        status: 'active',
        custom_data: { uid: customerUid, email: 'pgcust@example.com', plan: 'team', billingCycle: 'annual' }
      }
    };
    const rec = await reconcilePaddleCutoverWindow(store, {
      mode: 'live',
      fetcher: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: [bodyObj, event2]
        })
      })
    });
    expect(rec.checked).toBe(2);
    expect(rec.duplicates).toBe(1);
    expect(rec.applied).toBe(1);

    const ent = await getEffectiveEntitlements(store, customerUid, 'production');
    expect(ent.plan).toBe('team');
  });

  it('6. Dual Firebase sync failure on admin revocation still immediately enforces PostgreSQL 403 and recovers cleanly', async () => {
    // Ensure clean admin state for test prefix (note: if an existing admin exists from Phase 2 migration? No, migrated DB had 0 admins!
    // Wait: just in case, check if live DB has 0 active admins before bootstrap test)
    const activeAdmins = await store.countActiveAdmins();
    if (activeAdmins === 0) {
      setFirebaseAdminSyncClientForTest({
        setCustomUserClaims: async () => undefined,
        revokeRefreshTokens: async () => undefined,
        upsertFirestoreAdminDoc: async () => undefined,
        deleteFirestoreAdminDoc: async () => undefined
      });
      const bootRes = await fetch(`${baseUrl}/api/admin/bootstrap`, {
        method: 'POST',
        headers: { Authorization: 'Bearer pg-token-super' }
      });
      expect(bootRes.status).toBe(201);
    } else {
      await pool.query(
        `INSERT INTO admin_roles (uid, email, role, granted_by, granted_at, revoked_at, claim_sync_status, claim_sync_attempts, claim_last_error)
         VALUES ($1, 'pgfounder@example.com', 'super_admin', 'test_seed', $2, NULL, 'synced', 1, '')
         ON CONFLICT (uid) DO UPDATE SET revoked_at = NULL`,
        [superAdminUid, new Date().toISOString()]
      );
    }

    // Grant billing_admin to targetAdminUid with healthy Firebase sync
    setFirebaseAdminSyncClientForTest({
      setCustomUserClaims: async () => undefined,
      revokeRefreshTokens: async () => undefined,
      upsertFirestoreAdminDoc: async () => undefined,
      deleteFirestoreAdminDoc: async () => undefined
    });

    const grantRes = await fetch(`${baseUrl}/api/admin/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pg-token-super' },
      body: JSON.stringify({
        targetUid: targetAdminUid,
        targetEmail: 'pgsubadmin@example.com',
        role: 'billing_admin',
        action: 'grant'
      })
    });
    expect(grantRes.status).toBe(200);
    const grantJson = (await grantRes.json()) as { claimSync: { status: string } };
    expect(grantJson.claimSync.status).toBe('synced');

    // Confirm subadmin can perform billing override
    const preRevokeOverride = await fetch(`${baseUrl}/api/admin/subscriptions/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pg-token-subadmin' },
      body: JSON.stringify({ targetUid: customerUid, plan: 'pro' })
    });
    expect(preRevokeOverride.status).toBe(200);

    // Inject DUAL Firebase failure (both Auth claims AND Firestore /admins fail!)
    setFirebaseAdminSyncClientForTest({
      setCustomUserClaims: async () => {
        throw new Error('PERMISSION_DENIED_AUTH');
      },
      revokeRefreshTokens: async () => {
        throw new Error('PERMISSION_DENIED_REVOKE');
      },
      upsertFirestoreAdminDoc: async () => {
        throw new Error('UNAVAILABLE_FIRESTORE');
      },
      deleteFirestoreAdminDoc: async () => {
        throw new Error('UNAVAILABLE_FIRESTORE');
      }
    });

    const revokeRes = await fetch(`${baseUrl}/api/admin/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pg-token-super' },
      body: JSON.stringify({ targetUid: targetAdminUid, action: 'revoke' })
    });
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as {
      roleRecord: { revoked_at: string | null; claim_sync_status: string; claim_last_error: string };
      claimSync: { synced: boolean; status: string };
    };
    expect(revokeJson.roleRecord.revoked_at).not.toBeNull();
    expect(revokeJson.claimSync.synced).toBe(false);
    expect(revokeJson.roleRecord.claim_sync_status).toBe('failed');
    expect(revokeJson.roleRecord.claim_last_error).toContain('PERMISSION_DENIED_AUTH');
    expect(revokeJson.roleRecord.claim_last_error).toContain('UNAVAILABLE_FIRESTORE');

    // Even with BOTH Firebase sync targets failed, canonical PostgreSQL MUST immediately reject targetAdminUid with 403!
    const postRevokeOverride = await fetch(`${baseUrl}/api/admin/subscriptions/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer pg-token-subadmin' },
      body: JSON.stringify({ targetUid: customerUid, plan: 'team' })
    });
    expect(postRevokeOverride.status).toBe(403);

    // Restore Firebase sync & reconcile -> converges to synced!
    let authRevoked = false;
    let fsDeleted = false;
    setFirebaseAdminSyncClientForTest({
      setCustomUserClaims: async (uid, claims) => {
        if (uid === targetAdminUid && !('admin' in claims) && !('adminRole' in claims)) authRevoked = true;
      },
      revokeRefreshTokens: async () => undefined,
      upsertFirestoreAdminDoc: async () => undefined,
      deleteFirestoreAdminDoc: async (uid) => {
        if (uid === targetAdminUid) fsDeleted = true;
      }
    });

    const reconcileRes = await fetch(`${baseUrl}/api/admin/claims/reconcile`, {
      method: 'POST',
      headers: { Authorization: 'Bearer pg-token-super' }
    });
    expect(reconcileRes.status).toBe(200);
    expect(authRevoked).toBe(true);
    expect(fsDeleted).toBe(true);
    const updatedRecord = await store.getAdminRoleRecord(targetAdminUid);
    expect(updatedRecord?.claim_sync_status).toBe('synced');
  });

  it('7. Migration script halts on payload_hash conflict and resumes cleanly after mid-run interruption', async () => {
    const conflictDbPath = path.join(tmpDir, 'conflict-mig.db');
    const cdb = new SqliteDatabase(conflictDbPath);
    runSqliteMigrations(cdb);
    const conflictEvtId = `${prefix}_mig_conflict_evt`;
    cdb
      .prepare(
        "INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at) VALUES ('paddle', ?, 'subscription.activated', 'hash_sqlite', ?)"
      )
      .run(conflictEvtId, new Date().toISOString());
    cdb.close();

    // Seed divergent PG webhook_event
    await pool.query(
      "INSERT INTO webhook_events (provider, event_id, event_type, payload_hash, processed_at) VALUES ('paddle', $1, 'subscription.activated', 'hash_postgres', $2)",
      [conflictEvtId, new Date().toISOString()]
    );

    const conflictReport = await runSqliteToPostgresMigration({
      backupPath: conflictDbPath,
      pool,
      runId: `${prefix}_run_conflict`
    });
    expect(conflictReport.status).toBe('halted_conflict');
    expect(conflictReport.haltedConflicts).toBe(1);

    // Crash & Resume test
    const resumeDbPath = path.join(tmpDir, 'resume-mig.db');
    const rdb = new SqliteDatabase(resumeDbPath);
    runSqliteMigrations(rdb);
    const resumeUid = `${prefix}_resume_u1`;
    rdb
      .prepare(
        `INSERT INTO subscriptions (uid, email, plan, billing_cycle, status, mode, provider, customer_id, subscription_id, updated_at)
         VALUES (?, 'res@example.com', 'pro', 'monthly', 'active', 'sandbox', 'paddle', 'c1', 's1', ?)`
      )
      .run(resumeUid, new Date().toISOString());
    rdb
      .prepare(
        `INSERT INTO usage_meters (uid, period_key, day_key, diagram_generations_used, health_probes_today, failover_tests_today, active_jobs, updated_at)
         VALUES (?, '2026-12', '2026-12-18', 4, 2, 1, 0, ?)`
      )
      .run(resumeUid, new Date().toISOString());
    rdb.close();

    await expect(
      runSqliteToPostgresMigration({
        backupPath: resumeDbPath,
        pool,
        runId: `${prefix}_run_crash_1`,
        failAtPhase: 'after_subscriptions'
      })
    ).rejects.toThrow('SIMULATED_CRASH_AFTER_SUBSCRIPTIONS');

    const resumedReport = await runSqliteToPostgresMigration({
      backupPath: resumeDbPath,
      pool,
      runId: `${prefix}_run_resume_2`
    });
    expect(resumedReport.status).toBe('completed');
    expect(resumedReport.resumedFromRunId).toBe(`${prefix}_run_crash_1`);
    expect(resumedReport.parity.allTablesMatched).toBe(true);
    const migratedSub = await store.getSubscription(resumeUid);
    expect(migratedSub?.plan).toBe('pro');
  });

  it('8. Transient PG errors retry up to 3 bounded attempts while auth/non-transient errors fail fast', async () => {
    let transientCalls = 0;
    const recovered = await withTransientPgRetry(
      async () => {
        transientCalls++;
        if (transientCalls < 3) {
          const err = new Error('Connection terminated unexpectedly') as Error & { code?: string };
          err.code = 'ECONNRESET';
          throw err;
        }
        return 'ok_recovered';
      },
      { maxAttempts: 3, baseDelayMs: 500 }
    );
    expect(recovered).toBe('ok_recovered');
    expect(transientCalls).toBe(3);

    let nonTransientCalls = 0;
    await expect(
      withTransientPgRetry(
        async () => {
          nonTransientCalls++;
          const err = new Error('password authentication failed') as Error & { code?: string };
          err.code = '28P01';
          throw err;
        },
        { maxAttempts: 3, baseDelayMs: 500 }
      )
    ).rejects.toThrow('password authentication failed');
    expect(nonTransientCalls).toBe(1);
  });

  it('9. Admin SQLite snapshot export works on PostgreSQL store and passes integrity check', async () => {
    const resp = await fetch(`${baseUrl}/api/admin/backup`, {
      method: 'POST',
      headers: { Authorization: 'Bearer pg-token-super' }
    });
    expect(resp.status).toBe(200);
    const buf = Buffer.from(await resp.arrayBuffer());
    const exportedPath = path.join(tmpDir, 'pg-exported.db');
    fs.writeFileSync(exportedPath, buf);

    const checkDb = new SqliteDatabase(exportedPath, { readonly: true });
    const integrity = checkDb.pragma('integrity_check', { simple: true });
    const fk = checkDb.pragma('foreign_key_check') as unknown[];
    checkDb.close();
    expect(integrity).toBe('ok');
    expect(fk).toHaveLength(0);
  });

  it('10. PostgreSQL OpenAI usage and project providers endpoints return HTTP 200 with parameterized filters', async () => {
    const usageAllRes = await fetch(`${baseUrl}/api/providers/openai/usage`, {
      headers: { Authorization: 'Bearer pg-token-super' }
    });
    expect(usageAllRes.status).toBe(200);
    const usageAllJson = (await usageAllRes.json()) as { events: unknown[]; summary: unknown };
    expect(Array.isArray(usageAllJson.events)).toBe(true);
    expect(usageAllJson.summary).toBeDefined();

    const usageFilteredRes = await fetch(
      `${baseUrl}/api/providers/openai/usage?projectId=default-project&credentialMode=CUSTOMER_BYOK&limit=10`,
      { headers: { Authorization: 'Bearer pg-token-super' } }
    );
    expect(usageFilteredRes.status).toBe(200);
    const usageFilteredJson = (await usageFilteredRes.json()) as { events: unknown[]; summary: unknown };
    expect(Array.isArray(usageFilteredJson.events)).toBe(true);

    const projectProvidersRes = await fetch(`${baseUrl}/api/projects/default-project/providers`, {
      headers: { Authorization: 'Bearer pg-token-super' }
    });
    expect(projectProvidersRes.status).toBe(200);
    const projectProvidersJson = (await projectProvidersRes.json()) as {
      projectId: string;
      providers: { openai: unknown };
      configurations: unknown[];
    };
    expect(projectProvidersJson.projectId).toBe('default-project');
    expect(projectProvidersJson.providers?.openai).toBeDefined();
    expect(Array.isArray(projectProvidersJson.configurations)).toBe(true);
  });
});
