import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeSyntheticIdentityTarget, runVerifyIamSync } from '../scripts/verify-iam-sync.ts';
import { createApp } from '../server.ts';
import {
  reconcilePendingAdminClaims,
  setFirebaseAdminSyncClientForTest,
  setTokenVerifierForTest,
  syncAdminClaimsForUser,
  type VerifiedUser
} from '../server/auth.ts';
import { openDatabase } from '../server/db.ts';
import { SqliteStore } from '../server/store.ts';

describe('Isolated IAM & Custom Claims Synchronization Suite (test:iam-sync)', () => {
  const db = openDatabase(':memory:');
  const store = new SqliteStore(db);

  // Isolated in-memory mock Firebase Auth + Firestore state
  const mockAuthUsers = new Map<string, { claims: Record<string, unknown>; tokensRevokedAt?: number }>();
  const mockFirestoreAdmins = new Map<string, { uid: string; role: string; grantedAt: Date }>();

  let baseUrl = '';
  let closeServer: () => Promise<void>;
  let authFailInjected = false;
  let firestoreFailInjected = false;
  let artificialLatencyMs = 0;

  const superUid = 'iam_test_super';
  const targetUid = 'iam_test_target_1';
  const targetEmail = 'target-admin@isolated.test';

  const TOKEN_USERS: Record<string, VerifiedUser> = {
    'token-super': { uid: superUid, email: 'super@isolated.test', emailVerified: true },
    'token-target-stale-admin': {
      uid: targetUid,
      email: targetEmail,
      emailVerified: true,
      claims: { admin: true, adminRole: 'billing_admin', exp: Math.floor(Date.now() / 1000) + 3600 }
    }
  };

  function resetMockFirebase(uid: string, initialClaims: Record<string, unknown> = {}) {
    mockAuthUsers.set(uid, { claims: { ...initialClaims } });
    mockFirestoreAdmins.delete(uid);
  }

  beforeAll(async () => {
    process.env.BOOTSTRAP_ADMIN_EMAIL = 'super@isolated.test';
    setTokenVerifierForTest(async (token) => {
      if (token === 'token-target-revoked-refresh') {
        throw new Error('Firebase ID token has been revoked.');
      }
      const user = TOKEN_USERS[token];
      if (!user) throw new Error('Invalid token');
      return user;
    });

    setFirebaseAdminSyncClientForTest({
      getCustomUserClaims: async (uid) => {
        if (artificialLatencyMs > 0) await new Promise((r) => setTimeout(r, artificialLatencyMs));
        return { ...(mockAuthUsers.get(uid)?.claims ?? {}) };
      },
      setCustomUserClaims: async (uid, claims) => {
        if (artificialLatencyMs > 0) await new Promise((r) => setTimeout(r, artificialLatencyMs));
        if (authFailInjected) throw new Error('MOCK_AUTH_PERMISSION_DENIED');
        const prev = mockAuthUsers.get(uid) ?? { claims: {} };
        mockAuthUsers.set(uid, { ...prev, claims: { ...claims } });
      },
      revokeRefreshTokens: async (uid) => {
        if (authFailInjected) throw new Error('MOCK_AUTH_REVOKE_DENIED');
        const prev = mockAuthUsers.get(uid) ?? { claims: {} };
        mockAuthUsers.set(uid, { ...prev, tokensRevokedAt: Date.now() });
      },
      upsertFirestoreAdminDoc: async (uid, record) => {
        if (firestoreFailInjected) throw new Error('MOCK_FIRESTORE_UNAVAILABLE');
        mockFirestoreAdmins.set(uid, record);
      },
      deleteFirestoreAdminDoc: async (uid) => {
        if (firestoreFailInjected) throw new Error('MOCK_FIRESTORE_UNAVAILABLE');
        mockFirestoreAdmins.delete(uid);
      },
      getFirestoreAdminDoc: async (uid) => {
        return mockFirestoreAdmins.get(uid) ?? null;
      }
    });

    const { app } = createApp({ db, store, billingEnv: 'sandbox' });
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise((resolve) => server.close(() => resolve()));

    resetMockFirebase(superUid, { planTag: 'founder' });
    const bootRes = await fetch(`${baseUrl}/api/admin/bootstrap`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-super' }
    });
    expect(bootRes.status).toBe(201);
  });

  afterAll(async () => {
    setTokenVerifierForTest(null);
    setFirebaseAdminSyncClientForTest(null);
    await closeServer();
    db.close();
  });

  it('1. Preserves unrelated custom claims on grant and completely removes admin & adminRole on revoke', async () => {
    resetMockFirebase(targetUid, { orgId: 'org_99', betaCohort: 'alpha', customTier: 3 });

    const grantRow = await store.upsertAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid,
      targetEmail,
      role: 'billing_admin',
      testGenerated: true
    });
    const grantSync = await syncAdminClaimsForUser(store, targetUid, {
      expectedRoleVersion: grantRow.role_version
    });

    expect(grantSync.synced).toBe(true);
    expect(grantSync.roleVersion).toBe(grantRow.role_version);
    expect(mockAuthUsers.get(targetUid)?.claims).toEqual({
      orgId: 'org_99',
      betaCohort: 'alpha',
      customTier: 3,
      admin: true,
      adminRole: 'billing_admin'
    });
    expect(mockFirestoreAdmins.get(targetUid)?.role).toBe('billing_admin');

    const revokeRow = await store.revokeAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid,
      testGenerated: true
    });
    const revokeSync = await syncAdminClaimsForUser(store, targetUid, {
      expectedRoleVersion: revokeRow?.role_version
    });

    expect(revokeSync.synced).toBe(true);
    const claimsAfterRevoke = mockAuthUsers.get(targetUid)?.claims ?? {};
    expect('admin' in claimsAfterRevoke).toBe(false);
    expect('adminRole' in claimsAfterRevoke).toBe(false);
    expect(claimsAfterRevoke).toEqual({
      orgId: 'org_99',
      betaCohort: 'alpha',
      customTier: 3
    });
    expect(mockAuthUsers.get(targetUid)?.tokensRevokedAt).toBeTypeOf('number');
    expect(mockFirestoreAdmins.has(targetUid)).toBe(false);

    // Immutable admin_audit_logs preserve testGenerated events
    const audits = await store.listAuditLogs(20);
    const targetAudits = audits.filter((a) => a.target_uid === targetUid);
    expect(targetAudits.length).toBeGreaterThanOrEqual(2);
    expect(targetAudits.every((a) => a.after_json.includes('"testGenerated":true'))).toBe(true);
  });

  it('2. Serializes per-user read-merge-write cycles and enforces version-aware outbox rejection of older events', async () => {
    const raceUid = 'iam_test_race_user';
    resetMockFirebase(raceUid, { preservedKey: 'stay-intact', workspaceId: 'ws_1' });

    artificialLatencyMs = 20;
    try {
      const v1Grant = await store.upsertAdminRole({
        actorUid: superUid,
        actorEmail: 'super@isolated.test',
        targetUid: raceUid,
        targetEmail: 'race@isolated.test',
        role: 'support_admin',
        testGenerated: true
      });
      const v2Revoke = await store.revokeAdminRole({
        actorUid: superUid,
        actorEmail: 'super@isolated.test',
        targetUid: raceUid,
        testGenerated: true
      });

      expect((v2Revoke?.role_version ?? 0) > (v1Grant.role_version ?? 0)).toBe(true);

      // Fire older v1 grant concurrently with newer v2 revoke — FIFO lock + version guard ensures v2 wins and v1 skips cleanly
      const [staleOutcome, latestOutcome] = await Promise.all([
        syncAdminClaimsForUser(store, raceUid, { expectedRoleVersion: v1Grant.role_version }),
        syncAdminClaimsForUser(store, raceUid, { expectedRoleVersion: v2Revoke?.role_version })
      ]);

      expect(staleOutcome.status).toBe('skipped_stale');
      expect(staleOutcome.synced).toBe(false);
      expect(latestOutcome.status).toBe('synced');
      expect(latestOutcome.synced).toBe(true);

      const finalClaims = mockAuthUsers.get(raceUid)?.claims ?? {};
      expect('admin' in finalClaims).toBe(false);
      expect('adminRole' in finalClaims).toBe(false);
      expect(finalClaims.preservedKey).toBe('stay-intact');
      expect(finalClaims.workspaceId).toBe('ws_1');
      expect(mockFirestoreAdmins.has(raceUid)).toBe(false);

      const row = await store.getAdminRoleRecord(raceUid);
      expect(row?.claim_sync_status).toBe('synced');
      expect(row?.claim_synced_role_version).toBe(v2Revoke?.role_version);
    } finally {
      artificialLatencyMs = 0;
    }
  });

  it('3. Recovers cleanly from partial Auth-only and Firestore-only failures and supports idempotent repeat ops', async () => {
    const partialUid = 'iam_test_partial';
    resetMockFirebase(partialUid, { keepMe: true });

    await store.upsertAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid: partialUid,
      targetEmail: 'partial@isolated.test',
      role: 'support_admin',
      testGenerated: true
    });

    // Auth-only failure
    authFailInjected = true;
    const authFailRes = await syncAdminClaimsForUser(store, partialUid, { maxAttempts: 1, baseDelayMs: 0 });
    authFailInjected = false;
    expect(authFailRes.synced).toBe(false);
    expect(authFailRes.error).toContain('auth:');

    // Firestore-only failure
    firestoreFailInjected = true;
    const fsFailRes = await syncAdminClaimsForUser(store, partialUid, { maxAttempts: 1, baseDelayMs: 0 });
    firestoreFailInjected = false;
    expect(fsFailRes.synced).toBe(false);
    expect(fsFailRes.error).toContain('firestore:');

    // Reconcile recovers & sets synced version
    const reconciled = await reconcilePendingAdminClaims(store, { maxAttempts: 2, baseDelayMs: 0 });
    expect(reconciled.some((r) => r.uid === partialUid && r.synced)).toBe(true);

    // Idempotent repeat grant and revoke
    const g1 = await store.upsertAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid: partialUid,
      targetEmail: 'partial@isolated.test',
      role: 'billing_admin',
      testGenerated: true
    });
    const g1Sync = await syncAdminClaimsForUser(store, partialUid, { expectedRoleVersion: g1.role_version });
    expect(g1Sync.synced).toBe(true);

    const r1 = await store.revokeAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid: partialUid,
      testGenerated: true
    });
    const r1Sync = await syncAdminClaimsForUser(store, partialUid, { expectedRoleVersion: r1?.role_version });
    expect(r1Sync.synced).toBe(true);

    // Second revoke remains idempotent
    const r2 = await store.revokeAdminRole({
      actorUid: superUid,
      actorEmail: 'super@isolated.test',
      targetUid: partialUid,
      testGenerated: true
    });
    const r2Sync = await syncAdminClaimsForUser(store, partialUid, { expectedRoleVersion: r2?.role_version });
    expect(r2Sync.synced).toBe(true);
  });

  it('4. Enforces immediate 403 on unexpired tokens with stale admin claims and 401 on revoked refresh tokens', async () => {
    // Re-grant then revoke targetUid
    await fetch(`${baseUrl}/api/admin/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-super' },
      body: JSON.stringify({ targetUid, targetEmail, role: 'billing_admin', action: 'grant' })
    });

    const allowedWhileActive = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer token-target-stale-admin' }
    });
    expect(allowedWhileActive.status).toBe(200);

    await fetch(`${baseUrl}/api/admin/roles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-super' },
      body: JSON.stringify({ targetUid, action: 'revoke' })
    });

    // Stale unexpired token still carries admin:true in claims, yet backend enforces canonical DB -> immediate 403!
    const deniedStaleToken = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer token-target-stale-admin' }
    });
    expect(deniedStaleToken.status).toBe(403);

    // Revoked token failing verification -> 401
    const rejectedRevoked = await fetch(`${baseUrl}/api/admin/overview`, {
      headers: { Authorization: 'Bearer token-target-revoked-refresh' }
    });
    expect(rejectedRevoked.status).toBe(401);
  });

  it('5. Live IAM verification gates refuse real admins and require explicit confirmation before mutations', async () => {
    await expect(
      assertSafeSyntheticIdentityTarget({
        email: 'natalierajib@gmail.com',
        uid: 'iam-sync-test-1',
        activeAdmins: []
      })
    ).rejects.toThrow('FORBIDDEN_REAL_ADMIN');

    await expect(
      assertSafeSyntheticIdentityTarget({
        email: 'someone@example.com',
        uid: 'not-prefixed',
        activeAdmins: []
      })
    ).rejects.toThrow('INVALID_SYNTHETIC_IDENTITY');

    await expect(
      runVerifyIamSync({
        executeSyntheticWrite: true,
        confirmProject: 'wrong-project'
      })
    ).rejects.toThrow('GATE_REJECTED_PROJECT_CONFIRMATION');

    await expect(
      runVerifyIamSync({
        executeSyntheticWrite: true,
        confirmProject: 'rajibs-mlb-system-svnio'
      })
    ).rejects.toThrow('GATE_REJECTED_MUTATION_APPROVAL');
  });
});
