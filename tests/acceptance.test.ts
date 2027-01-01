import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server.ts';
import { mountSeoAndStatic } from '../server/seo.ts';
import { setFirebaseAdminSyncClientForTest, setTokenVerifierForTest, type VerifiedUser } from '../server/auth.ts';
import { processPaddleWebhook, verifyPaddleSignature } from '../server/billing.ts';
import { openDatabase, runMigrations } from '../server/db.ts';
import { createSafeHttpsAgent, isBlockedIp, probeAllowlistedProvider } from '../server/networkGuard.ts';
import { commitReservation, getEffectiveEntitlements, releaseReservation, reserveQuota } from '../server/quota.ts';
import { generateStackExport } from '../src/lib/exporters.ts';

const USERS: Record<string, VerifiedUser> = {
  'token-user-a': { uid: 'user_a', email: 'usera@example.com', emailVerified: true },
  'token-user-b': { uid: 'user_b', email: 'userb@example.com', emailVerified: true },
  'token-admin': { uid: 'admin_1', email: 'founder@example.com', emailVerified: true }
};

function signPaddlePayload(rawBody: string, secret: string, tsSeconds = Math.floor(Date.now() / 1000)) {
  const h1 = crypto.createHmac('sha256', secret).update(`${tsSeconds}:${rawBody}`).digest('hex');
  return `ts=${tsSeconds};h1=${h1}`;
}

describe('AI Stack Studio — Commercial Acceptance Suite', () => {
  let tmpDir: string;
  let dbPath: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-stack-studio-test-'));
    dbPath = path.join(tmpDir, 'studio-test.db');
    process.env.PADDLE_WEBHOOK_SECRET = 'whsec_test_secret_12345';
    process.env.BOOTSTRAP_ADMIN_EMAIL = 'founder@example.com';

    setTokenVerifierForTest(async (token) => {
      const user = USERS[token];
      if (!user) throw new Error('Unknown test token');
      return user;
    });

    const mockClaims = new Map<string, Record<string, unknown>>();
    const mockFirestoreAdmins = new Map<string, { uid: string; role: string; grantedAt: Date }>();
    setFirebaseAdminSyncClientForTest({
      getCustomUserClaims: async (uid) => ({ ...(mockClaims.get(uid) ?? {}) }),
      setCustomUserClaims: async (uid, claims) => {
        mockClaims.set(uid, { ...claims });
      },
      revokeRefreshTokens: async () => {},
      upsertFirestoreAdminDoc: async (uid, record) => {
        mockFirestoreAdmins.set(uid, record);
      },
      deleteFirestoreAdminDoc: async (uid) => {
        mockFirestoreAdmins.delete(uid);
      },
      getFirestoreAdminDoc: async (uid) => mockFirestoreAdmins.get(uid) ?? null
    });

    const db = openDatabase(dbPath);
    const { app } = createApp({
      db,
      billingEnv: 'sandbox',
      probeRunner: async (providerId) => ({
        providerId,
        providerName: providerId,
        host: 'api.groq.com',
        path: '/openai/v1/models',
        httpStatus: 401,
        latencyMs: 42,
        reachabilityStatus: 'auth_required',
        modelAvailability: 'Gateway alive · Key required',
        errorCode: '',
        checkedAt: new Date().toISOString()
      }),
      geminiSvgGenerator: async () => ({
        svgMarkup: '<svg viewBox="0 0 100 100"><g id="l1"><text>OK</text></g></svg>',
        previewPngDataUrl: null,
        notes: 'ok'
      })
    });

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () =>
      new Promise((resolve) => {
        server.close(() => {
          db.close();
          resolve();
        });
      });
  });

  afterAll(async () => {
    setTokenVerifierForTest(null);
    setFirebaseAdminSyncClientForTest(null);
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('1. SQLite migrations are idempotent and state survives restart', async () => {
    const fileDb = path.join(tmpDir, 'restart.db');
    const db1 = openDatabase(fileDb);
    runMigrations(db1); // second call must be a no-op
    await processPaddleWebhook(
      db1,
      {
        event_id: 'evt_persist_1',
        event_type: 'subscription.activated',
        data: {
          id: 'sub_1',
          customer_id: 'ctm_1',
          custom_data: { uid: 'user_persist', email: 'p@example.com', plan: 'pro', billingCycle: 'monthly' }
        }
      },
      'live'
    );
    db1.close();

    const db2 = openDatabase(fileDb);
    const ent = await getEffectiveEntitlements(db2, 'user_persist', 'production');
    expect(ent.plan).toBe('pro');
    expect(ent.status).toBe('active');
    db2.close();
  });

  it('2. Atomic quota reservation enforces concurrency, releases failures, and blocks exhausted quotas', async () => {
    const memDb = openDatabase(':memory:');
    // Free plan: monthlyDiagrams = 2, maxConcurrentJobs = 1
    const r1 = await reserveQuota(memDb, 'u_quota', 'diagram', 1, 'sandbox');
    expect(r1.ok).toBe(true);

    // Concurrent second request must fail with 429 concurrency limit
    const rConcurrent = await reserveQuota(memDb, 'u_quota', 'diagram', 1, 'sandbox');
    expect(rConcurrent.ok).toBe(false);
    expect(rConcurrent.httpStatus).toBe(429);

    // Release r1 -> zero net usage consumed
    await releaseReservation(memDb, r1.reservationId!);
    expect((await getEffectiveEntitlements(memDb, 'u_quota', 'sandbox')).usage.diagramGenerationsUsed).toBe(0);

    // Commit 2 diagram credits
    const c1 = await reserveQuota(memDb, 'u_quota', 'diagram', 1, 'sandbox');
    await commitReservation(memDb, c1.reservationId!);
    const c2 = await reserveQuota(memDb, 'u_quota', 'diagram', 1, 'sandbox');
    await commitReservation(memDb, c2.reservationId!);

    // Third diagram must return 402 QUOTA_EXCEEDED
    const c3 = await reserveQuota(memDb, 'u_quota', 'diagram', 1, 'sandbox');
    expect(c3.ok).toBe(false);
    expect(c3.httpStatus).toBe(402);
    memDb.close();
  });

  it('3. Paddle webhook verifies HMAC, deduplicates event_id, handles chargebacks, and isolates sandbox mode', async () => {
    const payload = JSON.stringify({
      event_id: 'evt_paddle_001',
      event_type: 'subscription.activated',
      data: {
        id: 'sub_live_a',
        customer_id: 'ctm_live_a',
        status: 'active',
        custom_data: { uid: 'user_a', email: 'usera@example.com', plan: 'pro', billingCycle: 'annual' }
      }
    });

    // Invalid signature -> 401
    const badRes = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': 'ts=123;h1=deadbeef' },
      body: payload
    });
    expect(badRes.status).toBe(401);

    // Valid signature -> 200 & upgrades user_a
    const sig = signPaddlePayload(payload, process.env.PADDLE_WEBHOOK_SECRET!);
    const okRes = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': sig },
      body: payload
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { duplicate: boolean; applied: boolean };
    expect(okBody.duplicate).toBe(false);
    expect(okBody.applied).toBe(true);

    // Replay same event_id -> duplicate: true
    const dupRes = await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': sig },
      body: payload
    });
    const dupBody = (await dupRes.json()) as { duplicate: boolean };
    expect(dupBody.duplicate).toBe(true);

    // Chargeback adjustment revokes paid entitlements immediately
    const chargebackPayload = JSON.stringify({
      event_id: 'evt_paddle_cb_001',
      event_type: 'adjustment.created',
      data: {
        action: 'chargeback',
        subscription_id: 'sub_live_a',
        totals: { total: '12000', currency_code: 'USD' }
      }
    });
    const cbSig = signPaddlePayload(chargebackPayload, process.env.PADDLE_WEBHOOK_SECRET!);
    await fetch(`${baseUrl}/api/webhooks/paddle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': cbSig },
      body: chargebackPayload
    });

    const entRes = await fetch(`${baseUrl}/api/me/entitlements`, {
      headers: { Authorization: 'Bearer token-user-a' }
    });
    const entJson = (await entRes.json()) as { entitlements: { plan: string; status: string } };
    expect(entJson.entitlements.plan).toBe('free');
    expect(entJson.entitlements.status).toBe('revoked');

    // Sandbox isolation check
    const isoDb = openDatabase(':memory:');
    await processPaddleWebhook(
      isoDb,
      {
        event_id: 'evt_sbx_only',
        event_type: 'subscription.activated',
        data: { custom_data: { uid: 'u_sbx', plan: 'team', billingCycle: 'monthly' } }
      },
      'sandbox'
    );
    expect((await getEffectiveEntitlements(isoDb, 'u_sbx', 'production')).plan).toBe('free');
    expect((await getEffectiveEntitlements(isoDb, 'u_sbx', 'sandbox')).plan).toBe('team');
    expect(verifyPaddleSignature(payload, sig, process.env.PADDLE_WEBHOOK_SECRET!)).toBe(true);
    isoDb.close();
  });

  it('4. Admin RBAC enforces role checks, single bootstrap, and writes immutable audit logs', async () => {
    // Non-admin user_b cannot access /api/admin/overview -> 403
    const denied = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer token-user-b' }
    });
    expect(denied.status).toBe(403);

    // Non-matching email cannot bootstrap -> 403
    const wrongBootstrap = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-user-b' }
    });
    expect(wrongBootstrap.status).toBe(403);

    // BOOTSTRAP_ADMIN_EMAIL verified user succeeds -> 201
    const bootOk = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-admin' }
    });
    expect(bootOk.status).toBe(201);

    // Second bootstrap blocked -> 409
    const bootAgain = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-admin' }
    });
    expect(bootAgain.status).toBe(409);

    // Admin override writes audit log
    const overrideRes = await fetch(`${baseUrl}/api/admin/subscriptions/override`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-admin' },
      body: JSON.stringify({ targetUid: 'user_b', plan: 'team' })
    });
    expect(overrideRes.status).toBe(200);

    const overviewRes = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer token-admin' }
    });
    const overview = (await overviewRes.json()) as { auditLogs: Array<{ action: string }> };
    expect(overview.auditLogs.some((l) => l.action === 'admin.subscription.override')).toBe(true);
  });

  it('5. Network guard blocks private/loopback/IMDS IPs including socket-level DNS rebinding and non-allowlisted providers', async () => {
    expect(isBlockedIp('127.0.0.1')).toBe(true);
    expect(isBlockedIp('10.20.30.40')).toBe(true);
    expect(isBlockedIp('172.16.5.4')).toBe(true);
    expect(isBlockedIp('192.168.1.50')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
    expect(isBlockedIp('::1')).toBe(true);
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('8.8.8.8')).toBe(false);

    // Simulate DNS rebinding returning 169.254.169.254 inside https.Agent socket lookup
    const poisonedAgent = createSafeHttpsAgent(((_host: string, _opts: unknown, cb: (err: null, addr: string, fam: number) => void) => {
      cb(null, '169.254.169.254', 4);
    }) as never);

    const probeResult = await probeAllowlistedProvider('groq', poisonedAgent);
    expect(probeResult.reachabilityStatus).toBe('unreachable');
    expect(probeResult.errorCode).toBe('ERR_SSRF_BLOCKED_IP');

    // HTTP route blocks graveyard / arbitrary providers -> 400
    const badProbe = await fetch(`${baseUrl}/api/monitor/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b' },
      body: JSON.stringify({ providerId: 'lepton-graveyard' })
    });
    expect(badProbe.status).toBe(400);
  });

  it('6. Health endpoint, config exporter, GDPR export, and account deletion lifecycle work end-to-end', async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthJson = (await healthRes.json()) as { ok: boolean; storage: { integrityOk: boolean } };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.storage.integrityOk).toBe(true);

    const pyCode = generateStackExport(
      'Test Stack',
      [{ id: '1', role: 'Primary Reasoning', providerId: 'groq', modelId: 'llama-3.3-70b-versatile', priority: 1 }],
      'python-rotator'
    );
    expect(pyCode).toContain('https://api.groq.com/openai/v1');

    // Export user_b data
    const exportRes = await fetch(`${baseUrl}/api/account/export`, {
      headers: { Authorization: 'Bearer token-user-b' }
    });
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { subscription: { plan: string } };
    expect(exported.subscription.plan).toBe('team');

    // Delete account requires confirmation
    const badDel = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b' },
      body: JSON.stringify({ confirm: 'WRONG' })
    });
    expect(badDel.status).toBe(400);

    const okDel = await fetch(`${baseUrl}/api/account`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-user-b' },
      body: JSON.stringify({ confirm: 'DELETE_MY_ACCOUNT' })
    });
    expect(okDel.status).toBe(200);

    // After deletion user_b falls back to free
    const afterRes = await fetch(`${baseUrl}/api/me/entitlements`, {
      headers: { Authorization: 'Bearer token-user-b' }
    });
    const afterJson = (await afterRes.json()) as { entitlements: { plan: string } };
    expect(afterJson.entitlements.plan).toBe('free');
  });

  it('7. Unknown /api/* routes return 404 JSON while unknown page paths return a real 404 and / serves prerendered HTML', async () => {
    const spaDb = openDatabase(':memory:');
    const { app: spaApp } = createApp({ db: spaDb, billingEnv: 'sandbox' });
    // Mount the real production static/SEO handling that startServer() uses
    mountSeoAndStatic(spaApp, path.resolve(process.cwd(), 'dist'));

    const spaServer = spaApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => spaServer.once('listening', () => resolve()));
    const spaAddr = spaServer.address() as AddressInfo;
    const spaBase = `http://127.0.0.1:${spaAddr.port}`;

    try {
      const probe404 = await fetch(`${spaBase}/api/nonexistent-qa-probe`);
      expect(probe404.status).toBe(404);
      expect(probe404.headers.get('content-type')).toContain('application/json');
      const probeBody = (await probe404.json()) as { error: string };
      expect(probeBody.error).toBe('API route not found');

      const status404 = await fetch(`${spaBase}/api/status`);
      expect(status404.status).toBe(404);
      expect(status404.headers.get('content-type')).toContain('application/json');

      // Views are switched in app state on "/", so "/pricing" is not a client route: real 404, not a soft 404.
      const spaPricing = await fetch(`${spaBase}/pricing`);
      expect(spaPricing.status).toBe(404);
      expect(spaPricing.headers.get('content-type')).toContain('text/html');

      const home = await fetch(`${spaBase}/`);
      expect(home.status).toBe(200);
      expect(await home.text()).toContain('data-seo-prerender');
    } finally {
      await new Promise<void>((resolve) => spaServer.close(() => resolve()));
      spaDb.close();
    }
  });
});
